#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TLS_DIR="$ROOT/blockchain/ha-local/crypto/chaincode-tls"

command -v openssl >/dev/null 2>&1 || {
  echo "ERROR: openssl is required to generate local CCAAS TLS material." >&2
  exit 1
}

if [[ -e "$TLS_DIR" ]]; then
  [[ -s "$TLS_DIR/ca.crt" && -s "$TLS_DIR/server.crt" && -s "$TLS_DIR/server.key" ]] || {
    echo "ERROR: partial local CCAAS TLS material exists at $TLS_DIR; refusing to overwrite it." >&2
    exit 1
  }
  openssl verify -CAfile "$TLS_DIR/ca.crt" "$TLS_DIR/server.crt" >/dev/null
  echo "Local CCAAS TLS material already exists and verifies."
  exit 0
fi

install -d -m 700 "$TLS_DIR"
openssl req -new -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
  -keyout "$TLS_DIR/ca.key" -out "$TLS_DIR/ca.crt" -days 365 -sha256 \
  -subj '/C=ET/O=CECBS Local Development/CN=CECBS Local Chaincode TLS CA' \
  -addext 'basicConstraints=critical,CA:TRUE' \
  -addext 'keyUsage=critical,keyCertSign,cRLSign' \
  -addext 'subjectKeyIdentifier=hash' >/dev/null 2>&1

openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:prime256v1 \
  -out "$TLS_DIR/server.key" >/dev/null 2>&1
openssl req -new -key "$TLS_DIR/server.key" -out "$TLS_DIR/server.csr" \
  -subj '/C=ET/O=CECBS Local Development/CN=coffee-chaincode' >/dev/null 2>&1
cat > "$TLS_DIR/server.ext" <<'EOF'
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=DNS:coffee-chaincode
subjectKeyIdentifier=hash
authorityKeyIdentifier=keyid,issuer
EOF
openssl x509 -req -in "$TLS_DIR/server.csr" -CA "$TLS_DIR/ca.crt" -CAkey "$TLS_DIR/ca.key" \
  -set_serial "0x$(openssl rand -hex 16)" -out "$TLS_DIR/server.crt" -days 180 -sha256 \
  -extfile "$TLS_DIR/server.ext" >/dev/null 2>&1
chmod 600 "$TLS_DIR/ca.key" "$TLS_DIR/server.key"
chmod 644 "$TLS_DIR/ca.crt" "$TLS_DIR/server.crt"
openssl verify -CAfile "$TLS_DIR/ca.crt" "$TLS_DIR/server.crt"
echo "Generated isolated local CCAAS TLS material under $TLS_DIR."
