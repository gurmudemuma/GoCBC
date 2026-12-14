#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TLS_DIR="$ROOT/blockchain/ha-local/crypto/chaincode-tls"
WINDOWS_SHELL=false
umask 077

case "$(uname -s)" in
  MINGW* | MSYS* | CYGWIN*) WINDOWS_SHELL=true ;;
esac

if [[ "$WINDOWS_SHELL" == true ]]; then
  command -v cygpath >/dev/null 2>&1 || {
    echo "ERROR: cygpath is required to pass Windows paths to OpenSSL from Git Bash." >&2
    exit 1
  }
  export MSYS_NO_PATHCONV=1
  export MSYS2_ARG_CONV_EXCL='*'
fi

openssl_path() {
  if [[ "$WINDOWS_SHELL" == true ]]; then
    cygpath -w "$1"
  else
    printf '%s\n' "$1"
  fi
}

command -v openssl >/dev/null 2>&1 || {
  echo "ERROR: openssl is required to generate local CCAAS TLS material." >&2
  exit 1
}

if [[ -e "$TLS_DIR" ]]; then
  [[ -d "$TLS_DIR" ]] || {
    echo "ERROR: local CCAAS TLS path is not a directory: $TLS_DIR" >&2
    exit 1
  }
  if [[ -s "$TLS_DIR/ca.crt" && -s "$TLS_DIR/server.crt" && -s "$TLS_DIR/server.key" ]]; then
    openssl verify -CAfile "$(openssl_path "$TLS_DIR/ca.crt")" "$(openssl_path "$TLS_DIR/server.crt")" >/dev/null
    echo "Local CCAAS TLS material already exists and verifies."
    exit 0
  fi

  shopt -s dotglob nullglob
  existing_entries=("$TLS_DIR"/*)
  shopt -u dotglob nullglob
  if ((${#existing_entries[@]} > 0)); then
    echo "ERROR: partial local CCAAS TLS material exists at $TLS_DIR; refusing to overwrite it." >&2
    exit 1
  fi
fi

mkdir -p "$TLS_DIR"
if [[ "$WINDOWS_SHELL" == false ]]; then
  chmod 700 "$TLS_DIR"
fi

openssl req -new -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
  -keyout "$(openssl_path "$TLS_DIR/ca.key")" -out "$(openssl_path "$TLS_DIR/ca.crt")" -days 365 -sha256 \
  -subj '/C=ET/O=CECBS Local Development/CN=CECBS Local Chaincode TLS CA' \
  -addext 'basicConstraints=critical,CA:TRUE' \
  -addext 'keyUsage=critical,keyCertSign,cRLSign' \
  -addext 'subjectKeyIdentifier=hash' >/dev/null 2>&1

openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:prime256v1 \
  -out "$(openssl_path "$TLS_DIR/server.key")" >/dev/null 2>&1
openssl req -new -key "$(openssl_path "$TLS_DIR/server.key")" -out "$(openssl_path "$TLS_DIR/server.csr")" \
  -subj '/C=ET/O=CECBS Local Development/CN=coffee-chaincode' >/dev/null 2>&1
cat > "$TLS_DIR/server.ext" <<'EOF'
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=DNS:coffee-chaincode
subjectKeyIdentifier=hash
authorityKeyIdentifier=keyid,issuer
EOF
openssl x509 -req -in "$(openssl_path "$TLS_DIR/server.csr")" -CA "$(openssl_path "$TLS_DIR/ca.crt")" \
  -CAkey "$(openssl_path "$TLS_DIR/ca.key")" \
  -set_serial "0x$(openssl rand -hex 16)" -out "$(openssl_path "$TLS_DIR/server.crt")" -days 180 -sha256 \
  -extfile "$(openssl_path "$TLS_DIR/server.ext")" >/dev/null 2>&1
# Windows permissions are enforced by inherited NTFS ACLs, not POSIX mode bits.
if [[ "$WINDOWS_SHELL" == false ]]; then
  chmod 600 "$TLS_DIR/ca.key" "$TLS_DIR/server.key"
  chmod 644 "$TLS_DIR/ca.crt" "$TLS_DIR/server.crt"
fi
openssl verify -CAfile "$(openssl_path "$TLS_DIR/ca.crt")" "$(openssl_path "$TLS_DIR/server.crt")"
echo "Generated isolated local CCAAS TLS material under $TLS_DIR."
