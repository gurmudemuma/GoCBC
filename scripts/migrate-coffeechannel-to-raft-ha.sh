#!/usr/bin/env bash
set -euo pipefail
umask 077
export MSYS_NO_PATHCONV=1
export MSYS2_ARG_CONV_EXCL='*'

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if command -v cygpath >/dev/null 2>&1; then
  ROOT_NATIVE="$(cygpath -m "$ROOT")"
  COMPOSE_FILE_NATIVE="$(cygpath -m "$ROOT/docker-compose-fabric-ha.yml")"
else
  ROOT_NATIVE="$ROOT"
  COMPOSE_FILE_NATIVE="$ROOT/docker-compose-fabric-ha.yml"
fi
BLOCKCHAIN_DIR="$ROOT/blockchain"
ORG_DIR="$BLOCKCHAIN_DIR/organizations/ordererOrganizations/cecbs.et"
MAIN_HA_DIR="$BLOCKCHAIN_DIR/ha-local/main"
CRYPTO_DIR="$MAIN_HA_DIR/crypto"
COMPOSE_FILE="$ROOT/docker-compose-fabric-ha.yml"
CHANNEL_ID="coffeechannel"
PEER="peer0.ecta.cecbs.et"
PEER_TLS_CA="/etc/hyperledger/fabric/tls/ca.crt"
ORDERER_TLS_CA="/var/hyperledger/orderer-tls/tlsca.cecbs.et-cert.pem"
ORDERER_TLS_CA_HOST="$ORG_DIR/tlsca/tlsca.cecbs.et-cert.pem"
ADMIN_MSP="$ORG_DIR/users/Admin@cecbs.et/msp"
ADMIN_TLS_CERT="$ORG_DIR/users/Admin@cecbs.et/tls/client.crt"
ADMIN_TLS_KEY="$ORG_DIR/users/Admin@cecbs.et/tls/client.key"
TLS_CA_CERT="$ORG_DIR/tlsca/tlsca.cecbs.et-cert.pem"
SIGN_CA_CERT="$ORG_DIR/ca/ca.cecbs.et-cert.pem"
SIGN_CA_KEY="$ORG_DIR/ca/priv_sk"
TLS_CA_KEY="$ORG_DIR/tlsca/priv_sk"
MODE="dry-run"

fail() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
info() { printf '\n== %s ==\n' "$*"; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --apply) MODE="apply"; shift ;;
    --dry-run) MODE="dry-run"; shift ;;
    -h|--help)
      cat <<'EOF'
Usage: scripts/migrate-coffeechannel-to-raft-ha.sh [--dry-run|--apply]

Default is --dry-run. Both modes verify the new orderers and prepare the next
signed config update when needed. --apply adds one consenter per update,
joining and verifying the first orderer before adding the second.
The existing orderer and all ledger volumes are retained.
EOF
      exit 0
      ;;
    *) fail "Unknown option: $1" ;;
  esac
done

for tool in docker sha256sum; do
  command -v "$tool" >/dev/null 2>&1 || fail "Required tool is missing: $tool"
done
docker compose version >/dev/null 2>&1 || fail 'Docker Compose v2 is required.'
docker network inspect cecbs-network >/dev/null 2>&1 || fail 'The cecbs-network is not running.'

for container in orderer.cecbs.et peer0.ecta.cecbs.et peer0.ecx.cecbs.et \
  peer0.banks.cecbs.et peer0.nbe.cecbs.et peer0.customs.cecbs.et peer0.shipping.cecbs.et; do
  docker inspect "$container" >/dev/null 2>&1 || fail "Required container is unavailable: $container"
done

for file in "$SIGN_CA_CERT" "$SIGN_CA_KEY" "$TLS_CA_CERT" "$TLS_CA_KEY" \
  "$ORG_DIR/msp/config.yaml" "$ORG_DIR/msp/cacerts/ca.cecbs.et-cert.pem" \
  "$ORG_DIR/msp/tlscacerts/tlsca.cecbs.et-cert.pem" "$ADMIN_MSP/signcerts/Admin@cecbs.et-cert.pem" \
  "$ADMIN_MSP/keystore/priv_sk" "$ADMIN_TLS_CERT" "$ADMIN_TLS_KEY"; do
  [[ -s "$file" ]] || fail "Required existing OrdererMSP material is missing: $file"
done

fabric_tools() {
  docker run --rm --user "$(id -u):$(id -g)" --network cecbs-network \
    -v "$ROOT_NATIVE:/work" -w /work hyperledger/fabric-tools:2.5 "$@"
}

openssl_tool() {
  local -a args=()
  local arg
  for arg in "$@"; do
    if [[ "$arg" == "$ROOT/"* ]]; then arg="/work/${arg#"$ROOT"/}"; fi
    args+=("$arg")
  done
  fabric_tools openssl "${args[@]}"
}

jq_tool() {
  local -a args=()
  local arg
  for arg in "$@"; do
    if [[ "$arg" == "$ROOT/"* ]]; then arg="/work/${arg#"$ROOT"/}"; fi
    args+=("$arg")
  done
  fabric_tools jq "${args[@]}"
}

peer_exec() {
  docker exec -e CORE_PEER_LOCALMSPID=ECTAMSP \
    -e CORE_PEER_MSPCONFIGPATH='/etc/hyperledger/fabric/users/Admin@ecta.cecbs.et/msp' \
    -e CORE_PEER_ADDRESS='peer0.ecta.cecbs.et:7051' \
    -e CORE_PEER_TLS_ENABLED=true -e CORE_PEER_TLS_ROOTCERT_FILE="$PEER_TLS_CA" \
    "$PEER" "$@"
}

channel_height() {
  docker exec "$1" peer channel getinfo -c "$CHANNEL_ID" 2>/dev/null \
    | sed -nE 's/.*"height"[[:space:]]*:[[:space:]]*([0-9]+).*/\1/p' | head -n 1
}

fetch_config_block() {
  local host_path="$1"
  peer_exec peer channel fetch config /tmp/coffeechannel-main-ha-config.block \
    -c "$CHANNEL_ID" -o orderer.cecbs.et:7050 --tls --cafile "$ORDERER_TLS_CA" >/dev/null
  if command -v cygpath >/dev/null 2>&1; then host_path="$(cygpath -m "$host_path")"; fi
  docker cp "$PEER:/tmp/coffeechannel-main-ha-config.block" "$host_path" >/dev/null
}

verify_peer_heights() {
  local expected="" height container
  for container in peer0.ecta.cecbs.et peer0.ecx.cecbs.et peer0.banks.cecbs.et \
    peer0.nbe.cecbs.et peer0.customs.cecbs.et peer0.shipping.cecbs.et; do
    height="$(channel_height "$container")"
    [[ "$height" =~ ^[0-9]+$ ]] || fail "Could not read $CHANNEL_ID height from $container."
    if [[ -z "$expected" ]]; then
      expected="$height"
    elif [[ "$height" != "$expected" ]]; then
      fail "Peer ledgers are not aligned: $container is at $height, expected $expected."
    fi
  done
  printf '%s\n' "$expected"
}

generate_identities() {
  local complete=true node name node_dir
  if [[ -e "$CRYPTO_DIR" ]] && [[ -n "$(find "$CRYPTO_DIR" -type f -print -quit)" ]]; then
    for node in 1 2; do
      node_dir="$CRYPTO_DIR/orderer-main-ha-$node"
      for file in "$node_dir/msp/signcerts/orderer.pem" "$node_dir/msp/keystore/priv_sk" \
        "$node_dir/msp/config.yaml" "$node_dir/msp/cacerts/ca.cecbs.et-cert.pem" \
        "$node_dir/msp/tlscacerts/tlsca.cecbs.et-cert.pem" "$node_dir/tls/server.crt" \
        "$node_dir/tls/server.key" "$node_dir/tls/ca.crt"; do
        [[ -s "$file" ]] || complete=false
      done
    done
    [[ "$complete" == true ]] || fail "Partial main-channel identities exist at $CRYPTO_DIR; refusing to replace them."
  else
    mkdir -p "$CRYPTO_DIR"
    for node in 1 2; do
      name="orderer-main-ha-$node.cecbs.et"
      node_dir="$CRYPTO_DIR/orderer-main-ha-$node"
      mkdir -p "$node_dir/msp/cacerts" "$node_dir/msp/tlscacerts" \
        "$node_dir/msp/signcerts" "$node_dir/msp/keystore" "$node_dir/tls"
      cp "$ORG_DIR/msp/cacerts/ca.cecbs.et-cert.pem" "$node_dir/msp/cacerts/"
      cp "$ORG_DIR/msp/tlscacerts/tlsca.cecbs.et-cert.pem" "$node_dir/msp/tlscacerts/"
      cp "$ORG_DIR/msp/config.yaml" "$node_dir/msp/config.yaml"

      openssl_tool genpkey -algorithm EC -pkeyopt ec_paramgen_curve:prime256v1 \
        -out "$node_dir/msp/keystore/priv_sk" >/dev/null 2>&1
      openssl_tool req -new -key "$node_dir/msp/keystore/priv_sk" -out "$node_dir/msp/orderer.csr" \
        -subj "/C=ET/O=CECBS/OU=orderer/CN=$name" >/dev/null 2>&1
      cat > "$node_dir/msp/orderer.ext" <<'EOF'
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature
subjectKeyIdentifier=hash
authorityKeyIdentifier=keyid,issuer
EOF
      openssl_tool x509 -req -in "$node_dir/msp/orderer.csr" -CA "$SIGN_CA_CERT" -CAkey "$SIGN_CA_KEY" \
        -set_serial "0x$(openssl_tool rand -hex 16)" -out "$node_dir/msp/signcerts/orderer.pem" \
        -days 3650 -sha256 -extfile "$node_dir/msp/orderer.ext" >/dev/null 2>&1

      openssl_tool genpkey -algorithm EC -pkeyopt ec_paramgen_curve:prime256v1 \
        -out "$node_dir/tls/server.key" >/dev/null 2>&1
      openssl_tool req -new -key "$node_dir/tls/server.key" -out "$node_dir/tls/server.csr" \
        -subj "/C=ET/O=CECBS/OU=orderer/CN=$name" >/dev/null 2>&1
      cat > "$node_dir/tls/server.ext" <<EOF
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth,clientAuth
subjectAltName=DNS:$name,DNS:orderer-main-ha-$node,DNS:localhost,IP:127.0.0.1
subjectKeyIdentifier=hash
authorityKeyIdentifier=keyid,issuer
EOF
      openssl_tool x509 -req -in "$node_dir/tls/server.csr" -CA "$TLS_CA_CERT" -CAkey "$TLS_CA_KEY" \
        -set_serial "0x$(openssl_tool rand -hex 16)" -out "$node_dir/tls/server.crt" \
        -days 3650 -sha256 -extfile "$node_dir/tls/server.ext" >/dev/null 2>&1
      cp "$TLS_CA_CERT" "$node_dir/tls/ca.crt"
      if ! command -v cygpath >/dev/null 2>&1; then
        chmod 600 "$node_dir/msp/keystore/priv_sk" "$node_dir/tls/server.key"
      fi
    done
  fi

  for node in 1 2; do
    openssl_tool verify -CAfile "$SIGN_CA_CERT" "$CRYPTO_DIR/orderer-main-ha-$node/msp/signcerts/orderer.pem" \
      >/dev/null || fail "Orderer $node MSP certificate is not trusted by the existing OrdererMSP."
    openssl_tool verify -CAfile "$TLS_CA_CERT" "$CRYPTO_DIR/orderer-main-ha-$node/tls/server.crt" \
      >/dev/null || fail "Orderer $node TLS certificate is not trusted by the existing OrdererMSP TLS CA."
  done
}

orderer_status() {
  local endpoint="$1"
  fabric_tools curl --fail --silent --show-error \
    --cacert "/work/blockchain/organizations/ordererOrganizations/cecbs.et/tlsca/tlsca.cecbs.et-cert.pem" \
    --cert "/work/blockchain/organizations/ordererOrganizations/cecbs.et/users/Admin@cecbs.et/tls/client.crt" \
    --key "/work/blockchain/organizations/ordererOrganizations/cecbs.et/users/Admin@cecbs.et/tls/client.key" \
    "https://$endpoint:7053/participation/v1/channels/$CHANNEL_ID"
}

orderer_admin_ready() {
  local endpoint="$1"
  fabric_tools osnadmin channel list -o "$endpoint:7053" \
    --ca-file /work/blockchain/organizations/ordererOrganizations/cecbs.et/tlsca/tlsca.cecbs.et-cert.pem \
    --client-cert /work/blockchain/organizations/ordererOrganizations/cecbs.et/users/Admin@cecbs.et/tls/client.crt \
    --client-key /work/blockchain/organizations/ordererOrganizations/cecbs.et/users/Admin@cecbs.et/tls/client.key \
    >/dev/null
}

info "Checking all peer ledgers"
INITIAL_HEIGHT="$(verify_peer_heights)"
[[ "$INITIAL_HEIGHT" -ge 1 ]] || fail "$CHANNEL_ID has no committed blocks."
peer_exec peer channel list | grep -Fxq "$CHANNEL_ID" || fail "$PEER has not joined $CHANNEL_ID."
info "All six peers agree at height $INITIAL_HEIGHT"

BACKUP_DIR="$MAIN_HA_DIR/backups"
TMP_DIR="$MAIN_HA_DIR/tmp"
mkdir -p "$BACKUP_DIR" "$TMP_DIR"
BACKUP_FILE="$BACKUP_DIR/coffeechannel-config-before-raft-$(date -u +%Y%m%dT%H%M%SZ)-$$.block"
fetch_config_block "$BACKUP_FILE"
info "Saved current channel config block: $BACKUP_FILE ($(sha256sum "$BACKUP_FILE" | cut -d' ' -f1))"
EXISTING_ORDERER_STATUS="$(orderer_status orderer.cecbs.et)"
[[ "$(jq_tool -nr --argjson response "$EXISTING_ORDERER_STATUS" '$response.status')" == "active" ]] \
  || fail "The existing orderer is not active; refusing to change channel configuration."
EXISTING_ORDERER_HEIGHT="$(jq_tool -nr --argjson response "$EXISTING_ORDERER_STATUS" '$response.height')"
[[ "$EXISTING_ORDERER_HEIGHT" == "$INITIAL_HEIGHT" ]] \
  || fail "The existing orderer is at height $EXISTING_ORDERER_HEIGHT, but peers are at $INITIAL_HEIGHT."

info "Preparing two orderers under the existing OrdererMSP"
generate_identities

info "Starting the additional orderers without joining or changing the channel"
docker compose -p cecbs-main-ha -f "$COMPOSE_FILE_NATIVE" --profile main-ha up -d

for node in 1 2; do
  endpoint="orderer-main-ha-$node.cecbs.et"
  ready=false
  for attempt in $(seq 1 60); do
    if orderer_admin_ready "$endpoint" >/dev/null 2>&1; then
      ready=true
      break
    fi
    sleep 1
  done
  [[ "$ready" == true ]] || fail "$endpoint admin endpoint did not become ready; the current coffeechannel was not changed."
  info "$endpoint admin endpoint is TLS-ready"
done

decode_config_block() {
  local host_path="$1" output_path="$2"
  fabric_tools configtxlator proto_decode --type common.Block \
    --input "/work/${host_path#"$ROOT"/}" \
    --output "/work/${output_path#"$ROOT"/}"
}

config_consenter_count() {
  jq_tool -r '.data.data[0].payload.data.config.channel_group.groups.Orderer.values.ConsensusType.value.metadata.consenters | length' "$1"
}

config_consenter_hosts() {
  jq_tool -r '[.data.data[0].payload.data.config.channel_group.groups.Orderer.values.ConsensusType.value.metadata.consenters[].host] | sort | join(",")' "$1"
}

make_signed_update() {
  local current_block="$1" target_profile="$2" suffix="$3"
  local stage_dir="$TMP_DIR/$suffix"
  local desired_block="$MAIN_HA_DIR/$suffix-desired.block"
  local skeleton_tx="$MAIN_HA_DIR/$suffix-skeleton.tx"
  local update_envelope="$MAIN_HA_DIR/$suffix-update.tx"
  mkdir -p "$stage_dir"

  fabric_tools configtxgen -configPath /work/blockchain -profile "$target_profile" \
    -channelID "$CHANNEL_ID" -outputBlock "/work/blockchain/ha-local/main/$suffix-desired.block"
  fabric_tools configtxgen -configPath /work/blockchain -profile CoffeeChannel \
    -channelID "$CHANNEL_ID" -outputAnchorPeersUpdate "/work/blockchain/ha-local/main/$suffix-skeleton.tx" \
    -asOrg ECTAMSP
  decode_config_block "$current_block" "$stage_dir/current-block.json"
  decode_config_block "$desired_block" "$stage_dir/desired-block.json"
  jq_tool '.data.data[0].payload.data.config' "$stage_dir/current-block.json" > "$stage_dir/current-config.json"
  jq_tool '.data.data[0].payload.data.config' "$stage_dir/desired-block.json" > "$stage_dir/desired-config.json"

  local current_count target_count
  current_count="$(config_consenter_count "$stage_dir/current-block.json")"
  target_count="$(jq_tool -r '.channel_group.groups.Orderer.values.ConsensusType.value.metadata.consenters | length' "$stage_dir/desired-config.json")"
  [[ "$target_count" -eq "$((current_count + 1))" ]] \
    || fail "$target_profile must add exactly one consenter; current=$current_count target=$target_count."

  jq_tool --slurpfile desired "$stage_dir/desired-config.json" \
    '.channel_group.groups.Orderer = $desired[0].channel_group.groups.Orderer' \
    "$stage_dir/current-config.json" > "$stage_dir/updated-config.json"
  fabric_tools configtxlator proto_encode --type common.Config \
    --input "/work/${stage_dir#"$ROOT"/}/current-config.json" \
    --output "/work/${stage_dir#"$ROOT"/}/current-config.pb"
  fabric_tools configtxlator proto_encode --type common.Config \
    --input "/work/${stage_dir#"$ROOT"/}/updated-config.json" \
    --output "/work/${stage_dir#"$ROOT"/}/updated-config.pb"
  fabric_tools configtxlator compute_update --channel_id "$CHANNEL_ID" \
    --original "/work/${stage_dir#"$ROOT"/}/current-config.pb" \
    --updated "/work/${stage_dir#"$ROOT"/}/updated-config.pb" \
    --output "/work/${stage_dir#"$ROOT"/}/config-update.pb"
  fabric_tools configtxlator proto_decode --type common.ConfigUpdate \
    --input "/work/${stage_dir#"$ROOT"/}/config-update.pb" \
    --output "/work/${stage_dir#"$ROOT"/}/config-update.json"
  fabric_tools configtxlator proto_decode --type common.Envelope \
    --input "/work/${skeleton_tx#"$ROOT"/}" \
    --output "/work/${stage_dir#"$ROOT"/}/skeleton.json"
  jq_tool --argjson config_update "$(cat "$stage_dir/config-update.json")" \
    '.payload.data.config_update = $config_update' "$stage_dir/skeleton.json" \
    > "$stage_dir/envelope.json"
  fabric_tools configtxlator proto_encode --type common.Envelope \
    --input "/work/${stage_dir#"$ROOT"/}/envelope.json" \
    --output "/work/${update_envelope#"$ROOT"/}"
  if ! command -v cygpath >/dev/null 2>&1; then chmod 666 "$update_envelope"; fi

  docker run --rm --network cecbs-network -v "$ROOT_NATIVE:/work" -w /work \
    -e CORE_PEER_LOCALMSPID=OrdererMSP \
    -e CORE_PEER_MSPCONFIGPATH=/work/blockchain/organizations/ordererOrganizations/cecbs.et/users/Admin@cecbs.et/msp \
    hyperledger/fabric-tools:2.5 peer channel signconfigtx \
    -f "/work/${update_envelope#"$ROOT"/}"
  UPDATE_ENVELOPE="$update_envelope"
}

commit_update() {
  local update_file="$1" prior_height="$2"
  if command -v cygpath >/dev/null 2>&1; then
    docker cp "$(cygpath -m "$update_file")" "$PEER:/tmp/coffeechannel-stage-update.tx" >/dev/null
    docker cp "$(cygpath -m "$ORDERER_TLS_CA_HOST")" "$PEER:/tmp/orderer-tls-ca.pem" >/dev/null
  else
    docker cp "$update_file" "$PEER:/tmp/coffeechannel-stage-update.tx" >/dev/null
    docker cp "$ORDERER_TLS_CA_HOST" "$PEER:/tmp/orderer-tls-ca.pem" >/dev/null
  fi
  peer_exec peer channel update -f /tmp/coffeechannel-stage-update.tx \
    -c "$CHANNEL_ID" -o orderer.cecbs.et:7050 --tls --cafile /tmp/orderer-tls-ca.pem

  for attempt in $(seq 1 60); do
    local height
    height="$(channel_height "$PEER")"
    if [[ "$height" =~ ^[0-9]+$ ]] && [[ "$height" -gt "$prior_height" ]]; then
      return 0
    fi
    sleep 2
  done
  fail "The channel update did not commit after the expected height $prior_height. Keep all orderers running."
}

join_orderer() {
  local node="$1" config_block="$2"
  local host="orderer-main-ha-$node.cecbs.et"
  local endpoint="$host:7053"
  local status_response=""
  if status_response="$(orderer_status "$host" 2>/dev/null)"; then
    if [[ "$(jq_tool -nr --argjson response "$status_response" '$response.status // empty')" == "active" ]]; then
      info "$host is already active"
      return 0
    fi
  else
    fabric_tools osnadmin channel join --channelID "$CHANNEL_ID" \
      --config-block "/work/${config_block#"$ROOT"/}" \
      -o "$endpoint" \
      --ca-file /work/blockchain/organizations/ordererOrganizations/cecbs.et/tlsca/tlsca.cecbs.et-cert.pem \
      --client-cert /work/blockchain/organizations/ordererOrganizations/cecbs.et/users/Admin@cecbs.et/tls/client.crt \
      --client-key /work/blockchain/organizations/ordererOrganizations/cecbs.et/users/Admin@cecbs.et/tls/client.key
  fi

  for attempt in $(seq 1 120); do
    status_response="$(orderer_status "$host" 2>/dev/null || true)"
    local status orderer_height peer_height
    status="$(jq_tool -nr --argjson response "$status_response" '$response.status // empty')"
    orderer_height="$(jq_tool -nr --argjson response "$status_response" '$response.height // 0')"
    peer_height="$(channel_height "$PEER")"
    if [[ "$status" == "active" && "$orderer_height" =~ ^[0-9]+$ && "$peer_height" =~ ^[0-9]+$ ]] \
      && [[ "$orderer_height" -ge "$peer_height" ]]; then
      info "$host is active at height $orderer_height"
      return 0
    fi
    sleep 2
  done
  fail "$host did not become active and caught up. Keep orderer.cecbs.et running and preserve every orderer volume."
}

wait_for_peer_alignment() {
  local expected height container
  for attempt in $(seq 1 60); do
    expected=""
    local aligned=true
    for container in peer0.ecta.cecbs.et peer0.ecx.cecbs.et peer0.banks.cecbs.et \
      peer0.nbe.cecbs.et peer0.customs.cecbs.et peer0.shipping.cecbs.et; do
      height="$(channel_height "$container")"
      if [[ ! "$height" =~ ^[0-9]+$ ]]; then
        aligned=false
        break
      fi
      if [[ -z "$expected" ]]; then
        expected="$height"
      elif [[ "$height" != "$expected" ]]; then
        aligned=false
        break
      fi
    done
    if [[ "$aligned" == true ]]; then
      printf '%s\n' "$expected"
      return 0
    fi
    sleep 2
  done
  fail "The six peer ledgers did not converge after the channel update; keep every orderer running."
}

CURRENT_BLOCK="$MAIN_HA_DIR/coffeechannel-current.block"
fetch_config_block "$CURRENT_BLOCK"
decode_config_block "$CURRENT_BLOCK" "$TMP_DIR/current-block.json"
CURRENT_CONSENTERS="$(config_consenter_count "$TMP_DIR/current-block.json")"
CURRENT_HOSTS="$(config_consenter_hosts "$TMP_DIR/current-block.json")"
OLD_HOST="orderer.cecbs.et"
FIRST_HOST="orderer-main-ha-1.cecbs.et"
SECOND_HOST="orderer-main-ha-2.cecbs.et"

case "$CURRENT_CONSENTERS:$CURRENT_HOSTS" in
  "1:$OLD_HOST")
    NEXT_PROFILE="CoffeeChannelTwoOrderer"
    NEXT_SUFFIX="coffeechannel-add-first-orderer"
    ;;
  "2:$FIRST_HOST,$OLD_HOST")
    NEXT_PROFILE="CoffeeChannelThreeOrderer"
    NEXT_SUFFIX="coffeechannel-add-second-orderer"
    ;;
  "3:$FIRST_HOST,$SECOND_HOST,$OLD_HOST")
    NEXT_PROFILE=""
    NEXT_SUFFIX=""
    ;;
  *)
    fail "Unexpected current consenter membership: count=$CURRENT_CONSENTERS hosts=$CURRENT_HOSTS"
    ;;
esac

if [[ "$MODE" == "dry-run" ]]; then
  if [[ -n "$NEXT_PROFILE" ]]; then
    make_signed_update "$CURRENT_BLOCK" "$NEXT_PROFILE" "$NEXT_SUFFIX"
    printf '\nDRY RUN: signed one-consenter update prepared; coffeechannel remains unchanged.\n'
    printf 'The migration will add one orderer at a time and verify it before the next update.\n'
    printf 'Rerun with --apply to commit the staged migration.\n'
  else
    printf '\nDRY RUN: the three-consenter target is already committed; no ledger change was made.\n'
    printf 'Rerun with --apply to join/verify any orderers not yet active.\n'
  fi
  exit 0
fi

if [[ "$CURRENT_CONSENTERS" == "1" ]]; then
  make_signed_update "$CURRENT_BLOCK" CoffeeChannelTwoOrderer coffeechannel-add-first-orderer
  info "Adding only the first new consenter"
  commit_update "$UPDATE_ENVELOPE" "$INITIAL_HEIGHT"
  FIRST_STAGE_BLOCK="$MAIN_HA_DIR/coffeechannel-config-after-first-orderer.block"
  fetch_config_block "$FIRST_STAGE_BLOCK"
  decode_config_block "$FIRST_STAGE_BLOCK" "$TMP_DIR/first-stage-block.json"
  [[ "$(config_consenter_count "$TMP_DIR/first-stage-block.json")" == "2" ]] \
    || fail "The first stage did not commit exactly two consenters."
  [[ "$(config_consenter_hosts "$TMP_DIR/first-stage-block.json")" == "$FIRST_HOST,$OLD_HOST" ]] \
    || fail "The first-stage hosts do not match the expected existing and first orderer."
  cp "$FIRST_STAGE_BLOCK" "$BACKUP_DIR/coffeechannel-config-after-first-orderer-$(date -u +%Y%m%dT%H%M%SZ)-$$.block"
  join_orderer 1 "$FIRST_STAGE_BLOCK"
  wait_for_peer_alignment >/dev/null
  CURRENT_BLOCK="$FIRST_STAGE_BLOCK"
  CURRENT_CONSENTERS=2
  CURRENT_HOSTS="$FIRST_HOST,$OLD_HOST"
fi

if [[ "$CURRENT_CONSENTERS" == "2" ]]; then
  if [[ "$CURRENT_HOSTS" != "$FIRST_HOST,$OLD_HOST" ]]; then
    decode_config_block "$CURRENT_BLOCK" "$TMP_DIR/current-stage-block.json"
    [[ "$(config_consenter_hosts "$TMP_DIR/current-stage-block.json")" == "$FIRST_HOST,$OLD_HOST" ]] \
      || fail "Cannot continue from an unexpected two-consenter configuration."
  fi
  join_orderer 1 "$CURRENT_BLOCK"
  STAGE_HEIGHT="$(channel_height "$PEER")"
  make_signed_update "$CURRENT_BLOCK" CoffeeChannelThreeOrderer coffeechannel-add-second-orderer
  info "Adding only the second new consenter"
  commit_update "$UPDATE_ENVELOPE" "$STAGE_HEIGHT"
  FINAL_CONFIG_BLOCK="$MAIN_HA_DIR/coffeechannel-config-three-orderers.block"
  fetch_config_block "$FINAL_CONFIG_BLOCK"
  decode_config_block "$FINAL_CONFIG_BLOCK" "$TMP_DIR/final-block.json"
  [[ "$(config_consenter_count "$TMP_DIR/final-block.json")" == "3" ]] \
    || fail "The final stage did not commit exactly three consenters."
  [[ "$(config_consenter_hosts "$TMP_DIR/final-block.json")" == "$FIRST_HOST,$SECOND_HOST,$OLD_HOST" ]] \
    || fail "The final consenter hosts do not match the expected three orderers."
else
  FINAL_CONFIG_BLOCK="$CURRENT_BLOCK"
  decode_config_block "$FINAL_CONFIG_BLOCK" "$TMP_DIR/final-block.json"
fi

info "Joining and verifying both new orderers"
join_orderer 1 "$FINAL_CONFIG_BLOCK"
join_orderer 2 "$FINAL_CONFIG_BLOCK"

FINAL_HEIGHT="$(wait_for_peer_alignment)"
for node in 1 2; do
  response="$(orderer_status "orderer-main-ha-$node.cecbs.et")"
  status="$(jq_tool -nr --argjson response "$response" '$response.status')"
  orderer_height="$(jq_tool -nr --argjson response "$response" '$response.height')"
  [[ "$status" == "active" && "$orderer_height" =~ ^[0-9]+$ ]] \
    && [[ "$orderer_height" -ge "$FINAL_HEIGHT" ]] \
    || fail "orderer-main-ha-$node is not active and caught up; preserve all orderer volumes."
done

printf '\nPASS: %s now has 3 active Raft consenters; all six peers agree at height %s.\n' "$CHANNEL_ID" "$FINAL_HEIGHT"
printf 'The existing orderer.cecbs.et and its ledger volume were retained.\n'
