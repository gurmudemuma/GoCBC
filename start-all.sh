#!/bin/bash

################################################################################
# GoCBC Complete System Startup Script with Prerequisites Check
# Ethiopian Coffee Export Consortium Blockchain System (CECBS)
#
# This script:
# 1. Checks all system prerequisites (incl. a strong JWT_SECRET in api/.env —
#    the API refuses to start without one since the auth fixes)
# 2. Validates environment configuration
# 3. Detects processes on required ports and preserves healthy API/UI
#    processes during cleanup. A host API is gracefully restarted later only
#    when it lacks the IPFS configuration this startup is responsible for.
# 4. Starts Hyperledger Fabric blockchain network (WITHOUT wiping data:
#    volumes are preserved unless --clean is passed)
# 5. Verifies and smoke-tests the committed chaincode
#    (the deploy helper skips unchanged sources and refuses mismatches without
#    resetting the Fabric ledger or application database volumes)
# 6. Verifies the database is reachable (the API runs the tracked
#    migrations itself on startup — this script does not re-apply them,
#    and the final banner says SKIPPED when no migrations ran here)
# 7. Starts IPFS and prepares the API/UI services, then asks for current
#    approved USD buy/sell rates and applies the NBE exchange rate and policy.
# 8. Uses an existing Let's Encrypt certificate to configure/start nginx;
#    it never requests or renews certificates.
#
# Port Cleanup Feature:
# - Scans the API/UI ports (3000, 3001) and the blockchain ports
# - Preserves a healthy API/UI during port cleanup; later, a host API may be
#   gracefully restarted once to load missing IPFS settings
# - Terminates only stale/unhealthy processes on those ports
# - Cleans up orphaned PID files (except for a healthy live service)
# - Ensures clean startup every time
################################################################################

set -e  # Exit on error
# NOTE: no `set -o pipefail` at top level — deliberately. Phase 2 runs
# `npm run build 2>&1 | tail -5` and then checks ${PIPESTATUS[0]} so a
# failed build is only a warning ("API build had issues"); with pipefail
# the failing pipeline would abort the script under `set -e` before the
# PIPESTATUS check ever ran. The `grep -c` pipelines below are safe
# either way (they end in `|| true`), but that one build pipeline is
# not, so pipefail stays out. See audit gap 9.

# Step outcomes, set by the phases that actually run and read by
# show_manual_startup_instructions() so the final banner only claims
# steps that really ran and passed (audit gap 6/9). A step that was
# skipped (flag, missing file, container not running, API not up) leaves
# its flag false and the banner prints SKIPPED, never a checkmark.
BLOCKCHAIN_STARTED=false   # Phase 3: peers up AND count gate passed
CHAINCODE_DEPLOYED=false   # Phase 5: deploy + committed check + smoke test all passed
DATABASE_REACHABLE=false   # Phase 6: PostgreSQL readiness/connection check passed
DATABASE_MIGRATED=false    # Phase 6: migrations actually ran in the API container
NBE_STATUS="not attempted" # Phase 7: applied | api-not-running | api-not-healthy | rate-input-missing | failed | script-missing
NBE_FAILURE_REASON=""
API_ALREADY_RUNNING=false  # Phase 1.5: healthy API found during port cleanup
API_RESPONDING=false       # API health endpoint responds, but readiness is false
UI_ALREADY_RUNNING=false   # Phase 1.5: live UI found on 3000, left running
API_STARTED=false          # API healthy after Phase 7 startup
UI_STARTED=false           # UI healthy after Phase 7 startup
API_IPFS_CONFIGURED=false  # API process was started with IPFS settings
IPFS_STATUS="not checked"  # Phase 8 (IPFS/nginx check): no-service | healthy | unreachable
NGINX_CERT_STATUS="not checked" # Phase 8: running | missing | unavailable | failed

# Configuration
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$SCRIPT_DIR"
API_DIR="$PROJECT_ROOT/api"
UI_DIR="$PROJECT_ROOT/ui"
BLOCKCHAIN_DIR="$PROJECT_ROOT/blockchain"
CHAINCODE_DIR="$PROJECT_ROOT/chaincodes/coffee"
SCRIPTS_DIR="$PROJECT_ROOT/scripts"
. "$SCRIPTS_DIR/lib/portable.sh"

# Port definitions
API_PORT="${API_PORT:-3001}"
API_HOST="${API_HOST:-127.0.0.1}"
UI_PORT="${UI_PORT:-3000}"
POSTGRES_PORT=5432
ORDERER_PORT=7050
PEER_ECTA_PORT=7051
CHAINCODE_PORT=9999

# Peer / CouchDB host ports (from docker-compose-fabric.yml — these are
# the host-mapped ports; the in-container peer ports 7051-7062 in the old
# BLOCKCHAIN_PORTS list were never reachable from the host).
# Peers: ECTA 7051, ECX 8051, Banks 9051, NBE 10051, Customs 11051, Shipping 12051.
PEER_PORTS=(7051 8051 9051 10051 11051 12051)
# CouchDBs (each maps to :5984 in its container; /_up answers {"status":"ok"}):
# ECTA 5985, ECX 6984, Banks 7984, NBE 8984, Customs 9984, Shipping 10984.
COUCHDB_PORTS=(5985 6984 7984 8984 9984 10984)
# Every port Phase 3 probes for readiness (iterated in
# start_blockchain_network(); previously defined inside cleanup_ports
# and never iterated anywhere).
BLOCKCHAIN_PORTS=(
    "$POSTGRES_PORT"     # 5432 - PostgreSQL
    "$ORDERER_PORT"      # 7050 - Orderer
    7051 8051 9051 10051 11051 12051  # all 6 peers (host-mapped)
    5985 6984 7984 8984 9984 10984   # all 6 CouchDBs (host-mapped)
    "$CHAINCODE_PORT"    # 9999 - Chaincode server
)

# Colors for output
COLOR_RESET='\033[0m'
COLOR_BOLD='\033[1m'
COLOR_RED='\033[0;31m'
COLOR_GREEN='\033[0;32m'
COLOR_YELLOW='\033[1;33m'
COLOR_BLUE='\033[0;34m'
COLOR_MAGENTA='\033[0;35m'
COLOR_CYAN='\033[0;36m'

# Flags
SKIP_PREREQUISITES=false
SKIP_BUILD=false
SKIP_BLOCKCHAIN=false
SKIP_TESTS=false
CLEAN=false
VERBOSE=false
START_MODE="dev"

# Compose command (v2 plugin preferred, v1 binary as fallback). Detected once
# in main(); every compose call in this script uses $COMPOSE.
COMPOSE="docker compose"

detect_compose() {
    if docker compose version &> /dev/null 2>&1; then
        COMPOSE="docker compose"
    elif command -v docker-compose &> /dev/null; then
        COMPOSE="docker-compose"
    else
        write_error "Neither 'docker compose' nor 'docker-compose' is available"
        exit 1
    fi
    log_verbose "Using compose command: $COMPOSE"
}

# Parse command-line arguments
parse_arguments() {
    while [[ $# -gt 0 ]]; do
        case $1 in
            --mode)
                if [[ $# -lt 2 || "$2" == --* ]]; then
                    echo "Option --mode requires dev or production"
                    show_usage
                    exit 1
                fi
                case "$2" in
                    dev|development)
                        START_MODE="dev"
                        ;;
                    production|prod)
                        START_MODE="production"
                        ;;
                    *)
                        echo "Invalid startup mode: $2 (choose dev or production)"
                        show_usage
                        exit 1
                        ;;
                esac
                shift 2
                ;;
            --skip-prerequisites)
                SKIP_PREREQUISITES=true
                shift
                ;;
            --skip-build)
                SKIP_BUILD=true
                shift
                ;;
            --skip-blockchain)
                SKIP_BLOCKCHAIN=true
                shift
                ;;
            --skip-tests)
                SKIP_TESTS=true
                shift
                ;;
            --clean)
                CLEAN=true
                shift
                ;;
            --verbose|-v)
                VERBOSE=true
                shift
                ;;
            --help|-h)
                show_usage
                exit 0
                ;;
            *)
                echo "Unknown option: $1"
                show_usage
                exit 1
                ;;
        esac
    done
}

show_usage() {
    echo "Usage: $0 [OPTIONS]"
    echo ""
    echo "Options:"
    echo "  --mode MODE           Startup mode: dev (default) or production build"
    echo "                        Both use strict workflow parity on local services"
    echo "                        production build is still not a production deployment"
    echo "  --skip-prerequisites   Skip prerequisite checks (not recommended)"
    echo "  --skip-build          Skip npm install steps"
    echo "  --skip-blockchain     Skip blockchain network startup"
    echo "  --skip-tests          Skip health checks and tests"
    echo "  --clean               Wipe all data (Postgres + ledger volumes) before starting"
    echo "                        Default keeps existing data — a plain restart never deletes it"
    echo "  --verbose, -v         Show verbose output"
    echo "  --help, -h            Show this help message"
    echo ""
    echo "Examples:"
    echo "  ./start-all.sh --mode dev         # Hot reload with production workflow gates"
    echo "  ./start-all.sh --mode production  # Production build with local test providers"
    echo "  ./start-all.sh                    # Defaults to the development mirror"
    echo "  ./start-all.sh --skip-build       # Skip npm install"
    echo "  ./start-all.sh --skip-blockchain  # Skip local Fabric setup"
}

configure_startup_mode() {
    export NODE_ENV="development"
    export CECBS_DEPLOYMENT_PROFILE="dev-mirror"
    export CECBS_LOCAL_TEST_SIMULATIONS_ENABLED="true"
    export FABRIC_REQUIRED="true"
    export FABRIC_REQUIRE_USER_IDENTITIES="true"
    export FABRIC_DEV_LOCAL_MSP_IDENTITIES="true"
    export FABRIC_MIN_ORDERER_CONSENTERS="3"
    export SKIP_SERVICE_CHARGES="false"
    export CBE_BIRR_MOCK_ENABLED="true"
    export SWIFT_TRANSPORT_MODE="mock"
    export SWIFT_MOCK_SEND_ENABLED="true"
    export SWIFT_SIMULATION_ENABLED="true"

    if [ "$START_MODE" = "production" ]; then
        write_warning "Running the production build against local test services and simulated providers; this is not a production deployment."
    else
        write_info "Development uses the dev-mirror profile: strict workflow gates with explicitly simulated local providers."
    fi
}

# Helper functions for pretty output
write_header() {
    echo ""
    echo -e "${COLOR_CYAN}${COLOR_BOLD}================================================================================${COLOR_RESET}"
    echo -e "${COLOR_CYAN}${COLOR_BOLD}  $1${COLOR_RESET}"
    echo -e "${COLOR_CYAN}${COLOR_BOLD}================================================================================${COLOR_RESET}"
    echo ""
}

write_step() {
    echo -e "${COLOR_BLUE}▶${COLOR_RESET} ${COLOR_BOLD}$1${COLOR_RESET}"
}

write_success() {
    echo -e "${COLOR_GREEN}✓${COLOR_RESET} $1"
}

write_warning() {
    echo -e "${COLOR_YELLOW}⚠${COLOR_RESET} $1"
}

write_error() {
    echo -e "${COLOR_RED}✗${COLOR_RESET} ${COLOR_RED}$1${COLOR_RESET}"
}

write_info() {
    echo -e "${COLOR_MAGENTA}ℹ${COLOR_RESET} $1"
}

log_verbose() {
    if [ "$VERBOSE" = true ]; then
        echo -e "${COLOR_MAGENTA}[DEBUG]${COLOR_RESET} $1"
    fi
}

# Test if a port is open
test_port() {
    local port=$1
    local host=${2:-localhost}
    
    if command -v nc &> /dev/null; then
        nc -z "$host" "$port" 2>/dev/null
        return $?
    elif command -v timeout &> /dev/null; then
        timeout 1 bash -c "cat < /dev/null > /dev/tcp/$host/$port" 2>/dev/null
        return $?
    else
        curl -s --max-time 1 "http://$host:$port" &>/dev/null
        return $?
    fi
}

# Wait for a port to become available
wait_for_port() {
    local port=$1
    local service=$2
    local timeout=${3:-60}
    local host=${4:-localhost}
    
    write_step "Waiting for $service on port $port..."
    local elapsed=0
    local interval=2
    
    while [ $elapsed -lt $timeout ]; do
        if test_port $port $host; then
            write_success "$service is ready on port $port"
            return 0
        fi
        sleep $interval
        elapsed=$((elapsed + interval))
        printf "."
    done
    
    echo ""
    write_error "$service failed to start on port $port after ${timeout}s"
    return 1
}

# Wait for HTTP endpoint to be healthy
wait_for_http() {
    local url=$1
    local service=$2
    local timeout=${3:-60}
    
    write_step "Waiting for $service at $url..."
    local elapsed=0
    local interval=2
    
    while [ $elapsed -lt $timeout ]; do
        if curl -s --max-time 2 "$url" >/dev/null 2>&1; then
            write_success "$service is responding"
            return 0
        fi
        sleep $interval
        elapsed=$((elapsed + interval))
        printf "."
    done
    
    echo ""
    write_error "$service failed to respond at $url after ${timeout}s"
    return 1
}

# Query the host API directly, avoiding localhost's IPv4/IPv6 resolution and
# any proxy configured in the shell environment.
api_health_response() {
    curl --noproxy '*' -sS --max-time 3 "http://${API_HOST}:${API_PORT}/health" 2>/dev/null
}

api_health_is_ready() {
    local body="${1:-}"
    [ -n "$body" ] || return 1
    printf '%s' "$body" | node -e '
        const fs = require("fs");
        try {
            const health = JSON.parse(fs.readFileSync(0, "utf8"));
            process.exitCode = health.status === "healthy" &&
                health.services?.database === true ? 0 : 1;
        } catch {
            process.exitCode = 1;
        }
    '
}

api_fabric_readiness_response() {
    curl --noproxy '*' -sS --max-time 10 "http://${API_HOST}:${API_PORT}/ready" 2>/dev/null
}

api_fabric_is_ready() {
    local body="${1:-}"
    [ -n "$body" ] || return 1
    printf '%s' "$body" | node -e '
        const fs = require("fs");
        try {
            const readiness = JSON.parse(fs.readFileSync(0, "utf8"));
            process.exitCode = readiness.status === "ready" &&
                readiness.services?.database === true &&
                readiness.services?.blockchain === true &&
                readiness.services?.ordererConfiguration?.ready === true ? 0 : 1;
        } catch {
            process.exitCode = 1;
        }
    '
}

# Is the live API healthy? True only when /health reports a healthy status
# and its database dependency is connected. Used by cleanup_ports, the
# conditional IPFS reconfiguration, and Phase 7 (NBE initialization).
# /health body (api/src/server.ts): {"status":"healthy",
# "services":{"database":bool,"blockchain":bool,...}}.
is_api_healthy() {
    local body
    body=$(api_health_response) || return 1
    api_health_is_ready "$body"
}

# Is the current host API process using the persistent IPFS configuration?
is_api_ipfs_configured() {
    local body
    body=$(api_health_response) || return 1
    printf '%s' "$body" | grep -q '"ipfs"[[:space:]]*:[[:space:]]*true'
}

# Read listening PIDs through the repository's Windows/Linux/macOS helper.
get_listening_pids() {
    node -e 'const { getListeningPids } = require(process.argv[1]); console.log(getListeningPids(Number(process.argv[2])).join(" "));' \
        "$PROJECT_ROOT/scripts/kill-port.js" "$1"
}

# Gracefully stop only the API process already verified by its /health route.
# This refreshes a stale Fabric gateway without terminating an unverified process.
stop_host_api_for_reconfiguration() {
    local pids pid attempt
    if ! pids=$(get_listening_pids "$API_PORT"); then
        write_error "Could not identify the API listener PID"
        return 1
    fi
    if [ -z "$pids" ]; then
        write_error "API answered health checks, but its listener PID could not be identified"
        return 1
    fi
    for pid in $pids; do
        kill -TERM "$pid" 2>/dev/null || true
    done
    for attempt in $(seq 1 30); do
        if ! test_port "$API_PORT"; then
            rm -f "$PROJECT_ROOT/.api.pid"
            return 0
        fi
        sleep 1
    done
    write_error "The host API did not stop gracefully; it was left running"
    return 1
}

# Is the live UI answering? True when port 3000 returns an HTTP
# response carrying the Next.js marker (same check start_ui_server
# uses). Used by cleanup_ports only — never kill a live UI.
is_ui_running() {
    curl -s --max-time 2 -I "http://localhost:${UI_PORT}" 2>/dev/null | grep -qi "Next.js\|x-powered-by"
}

# CouchDB readiness: GET /_up must answer {"status":"ok"}. Retries
# briefly (CouchDB takes a few seconds after container start); returns
# non-zero when it never answers, so the caller can warn honestly.
check_couchdb() {
    local port=$1
    local attempt
    for attempt in $(seq 1 15); do
        if curl -s --max-time 2 "http://localhost:${port}/_up" 2>/dev/null | grep -q '"status"[[:space:]]*:[[:space:]]*"ok"'; then
            return 0
        fi
        sleep 2
    done
    return 1
}

# Peer containers can report ready before the host-mounted builder directory
# is visible through Docker Desktop. Retry the mount check briefly and verify
# every builder script on every peer before allowing chaincode deployment.
verify_peer_external_builders() {
    local attempt
    local peer
    local all_ready
    local -a peers=(
        peer0.ecta.cecbs.et
        peer0.ecx.cecbs.et
        peer0.banks.cecbs.et
        peer0.nbe.cecbs.et
        peer0.customs.cecbs.et
        peer0.shipping.cecbs.et
    )

    for attempt in $(seq 1 15); do
        all_ready=true
        for peer in "${peers[@]}"; do
            if ! docker exec "$peer" sh -c '
                for script in detect build release run; do
                    test -x "/builders/ccaas/bin/$script" || exit 1
                done
                release_file="/builders/ccaas/bin/release"
                test -f "$release_file" || exit 1
                release_content=$(cat "$release_file" 2>/dev/null || true)
                case "$release_content" in
                    *"chaincode/server/connection.json"*) ;;
                    *) exit 1 ;;
                esac
            ' >/dev/null 2>&1; then
                all_ready=false
                break
            fi
        done
        if [ "$all_ready" = true ]; then
            return 0
        fi
        sleep 1
    done

    write_error "External builders unavailable, not executable, or using an invalid CCAAS release path after 15 seconds"
    for peer in "${peers[@]}"; do
        write_info "$peer /builders/ccaas/bin contents:"
        docker exec "$peer" sh -c 'ls -la /builders/ccaas/bin 2>&1' || true
    done
    return 1
}

################################################################################
# PHASE 1: Prerequisites Check
################################################################################

check_prerequisites() {
    if [ "$SKIP_PREREQUISITES" = true ]; then
        write_warning "Skipping prerequisites check (--skip-prerequisites flag)"
        return 0
    fi
    
    write_header "Phase 1: Checking Prerequisites"
    
    local all_good=true
    local warnings=()
    
    # Check Docker
    write_step "Checking Docker..."
    if command -v docker &> /dev/null; then
        docker_version=$(docker --version 2>/dev/null || echo "unknown")
        write_success "Docker installed: $docker_version"
        
        # Check if Docker daemon is running
        if docker ps &> /dev/null; then
            write_success "Docker daemon is running"
            
            # Check Docker version
            docker_ver=$(docker version --format '{{.Server.Version}}' 2>/dev/null | cut -d'.' -f1)
            if [ -n "$docker_ver" ] && [ "$docker_ver" -ge 20 ] 2>/dev/null; then
                log_verbose "Docker version $docker_ver is sufficient"
            else
                warnings+=("Docker version may be old. Recommended: >= 20.10")
            fi
        else
            write_error "Docker daemon is not running"
            write_info "Start with: sudo systemctl start docker"
            all_good=false
        fi
    else
        write_error "Docker is not installed"
        write_info "Install: https://docs.docker.com/engine/install/"
        all_good=false
    fi
    
    # Check Docker Compose
    write_step "Checking Docker Compose..."
    if command -v docker-compose &> /dev/null; then
        compose_version=$(docker-compose --version 2>/dev/null || echo "unknown")
        write_success "Docker Compose installed: $compose_version"
    elif docker compose version &> /dev/null 2>&1; then
        compose_version=$(docker compose version 2>/dev/null || echo "unknown")
        write_success "Docker Compose (plugin) installed: $compose_version"
    else
        write_error "Docker Compose is not installed"
        write_info "Install: https://docs.docker.com/compose/install/"
        all_good=false
    fi
    
    # Check Node.js
    write_step "Checking Node.js..."
    if command -v node &> /dev/null; then
        node_version=$(node --version 2>/dev/null)
        write_success "Node.js installed: $node_version"
        
        # Check Node version
        node_ver=$(echo "$node_version" | cut -d'v' -f2 | cut -d'.' -f1)
        if [ "$node_ver" -ge 18 ] 2>/dev/null; then
            log_verbose "Node.js version is sufficient (>= v18)"
        else
            warnings+=("Node.js version $node_version is old. Recommended: >= v18 (api/package.json engines)")
        fi
    else
        write_error "Node.js is not installed"
        write_info "Install: https://nodejs.org/ or use nvm"
        all_good=false
    fi
    
    # Check npm
    write_step "Checking npm..."
    if command -v npm &> /dev/null; then
        npm_version=$(npm --version 2>/dev/null)
        write_success "npm installed: v$npm_version"
    else
        write_error "npm is not installed"
        all_good=false
    fi
    
    # Check Go (optional but recommended for chaincode)
    write_step "Checking Go..."
    if command -v go &> /dev/null; then
        go_version=$(go version 2>/dev/null)
        write_success "Go installed: $go_version"
    else
        write_warning "Go is not installed (optional for chaincode development)"
        warnings+=("Go not found - chaincode modifications may require manual steps")
    fi
    
    # Check PostgreSQL client (optional but useful)
    write_step "Checking PostgreSQL client..."
    if command -v psql &> /dev/null; then
        psql_version=$(psql --version 2>/dev/null | head -1)
        write_success "PostgreSQL client installed: $psql_version"
    else
        write_warning "psql not installed (optional for database debugging)"
        write_info "Install: sudo apt-get install postgresql-client"
    fi
    
    # Check curl
    write_step "Checking curl..."
    if command -v curl &> /dev/null; then
        write_success "curl is installed"
    else
        write_warning "curl is not installed"
        warnings+=("curl not found - install with: sudo apt-get install curl")
    fi
    
    # Check jq (optional for JSON parsing)
    write_step "Checking jq..."
    if command -v jq &> /dev/null; then
        write_success "jq is installed"
    else
        write_info "jq not installed (optional for JSON parsing)"
        write_info "Install: sudo apt-get install jq"
    fi
    
    # Check available disk space
    write_step "Checking disk space..."
    available_space=$(df -BG "$PROJECT_ROOT" 2>/dev/null | tail -1 | awk '{print $4}' | sed 's/G//' || echo "0")
    if [ "$available_space" -ge 10 ] 2>/dev/null; then
        write_success "Available disk space: ${available_space}GB"
    else
        write_warning "Low disk space: ${available_space}GB (recommended: >= 10GB)"
        warnings+=("Low disk space may cause issues with Docker volumes")
    fi
    
    # Check project structure
    write_step "Checking project structure..."
    local missing_dirs=()
    for dir in "$API_DIR" "$UI_DIR" "$BLOCKCHAIN_DIR" "$CHAINCODE_DIR"; do
        if [ -d "$dir" ]; then
            log_verbose "Found: $dir"
        else
            write_error "Missing directory: $dir"
            missing_dirs+=("$dir")
            all_good=false
        fi
    done
    
    if [ ${#missing_dirs[@]} -eq 0 ]; then
        write_success "All required directories exist"
    fi
    
    # Check critical files
    write_step "Checking critical files..."
    local critical_files=(
        "$PROJECT_ROOT/docker-compose-fabric.yml"
        "$API_DIR/package.json"
        "$UI_DIR/package.json"
    )
    
    for file in "${critical_files[@]}"; do
        if [ -f "$file" ]; then
            log_verbose "Found: $file"
        else
            write_error "Missing file: $file"
            all_good=false
        fi
    done
    
    # Check environment files
    write_step "Checking environment configuration..."
    # api/.env is gitignored and is read by the API itself (dotenv in
    # server.ts), both on the host and inside the cecbs-api container
    # (./api is bind-mounted). The API refuses to start without a strong
    # JWT_SECRET since the auth fixes, so ensure one exists here.
    if [ ! -f "$API_DIR/.env" ]; then
        if [ -f "$API_DIR/.env.example" ]; then
            write_info "Creating $API_DIR/.env from .env.example"
            cp "$API_DIR/.env.example" "$API_DIR/.env"
        else
            write_error "No .env or .env.example found in API directory"
            all_good=false
        fi
    fi

    if [ -f "$API_DIR/.env" ]; then
        write_success "API .env file exists"

        # Validate DATABASE_URL
        if grep -q "DATABASE_URL" "$API_DIR/.env"; then
            log_verbose "DATABASE_URL is configured"
        else
            write_warning "DATABASE_URL not found in .env"
            warnings+=("DATABASE_URL should be configured in api/.env")
        fi

        # Validate JWT_SECRET — must be present, >= 32 chars, and not a
        # published/example value (api/src/config/env.validation.ts enforces
        # all three at API startup and refuses to start otherwise). The
        # .env.example placeholder is 64 chars but is a published phrase, so
        # length alone is not enough. Generate a fresh random one whenever
        # the value is missing, too short, a known-weak value, or identical
        # to the example's value; api/.env is gitignored, so the generated
        # secret never gets committed.
        JWT_VALUE=$(grep "^JWT_SECRET=" "$API_DIR/.env" 2>/dev/null | cut -d'=' -f2- | tr -d '"' | tr -d "'" | tr -d ' ')
        EXAMPLE_JWT=$(grep "^JWT_SECRET=" "$API_DIR/.env.example" 2>/dev/null | cut -d'=' -f2- | tr -d '"' | tr -d "'" | tr -d ' ')
        JWT_WEAK=false
        case "$JWT_VALUE" in
            ""|"cecbs-secret-key"|"your-secret-key-change-in-production"|"change-me"|"changeme"|"secret"|"test-secret"|"your-secret-key"|"jwt-secret") JWT_WEAK=true ;;
        esac
        if [ -n "$EXAMPLE_JWT" ] && [ "$JWT_VALUE" = "$EXAMPLE_JWT" ]; then JWT_WEAK=true; fi
        if [ "$JWT_WEAK" = false ] && [ -n "$JWT_VALUE" ] && [ "${#JWT_VALUE}" -ge 32 ]; then
            log_verbose "JWT_SECRET is configured (${#JWT_VALUE} chars)"
        else
            if command -v openssl &> /dev/null; then
                NEW_JWT=$(openssl rand -base64 48 | tr -d '\n')
                # Replace a weak/placeholder line, or append if absent
                if grep -q "^JWT_SECRET=" "$API_DIR/.env"; then
                    portable_sed_in_place "s|^JWT_SECRET=.*|JWT_SECRET=$NEW_JWT|" "$API_DIR/.env"
                else
                    echo "JWT_SECRET=$NEW_JWT" >> "$API_DIR/.env"
                fi
                write_success "Generated a fresh JWT_SECRET in api/.env (gitignored, never committed)"
            else
                write_error "JWT_SECRET is missing or shorter than 32 chars and openssl is not available to generate one"
                write_info "Set a random 32+ char JWT_SECRET in $API_DIR/.env (openssl rand -base64 48)"
                all_good=false
            fi
        fi
    fi

    # REDIS_PASSWORD — the compose file requires it for the redis service
    # (docker-compose-fabric.yml: redis-server --requirepass
    # ${REDIS_PASSWORD:?set REDIS_PASSWORD}; compose fails fast if it is
    # unset). It used to be hard-coded in the compose file; the auth fixes
    # removed the hard-coded value but nothing ever supplied a replacement,
    # so `docker compose` failed at interpolation on any host without
    # REDIS_PASSWORD in its environment. Ensure one here, mirroring the
    # JWT_SECRET handling above: prefer the environment, else the root
    # .env file (which compose reads next to the compose file), else
    # generate a fresh random one and persist it there. The root .env is
    # gitignored, so the generated password never gets committed. Export
    # it so every compose invocation below sees it regardless of how
    # compose resolves the .env file.
    REDIS_VALUE="${REDIS_PASSWORD:-}"
    if [ -z "$REDIS_VALUE" ] && [ -f "$PROJECT_ROOT/.env" ]; then
        REDIS_VALUE=$(grep "^REDIS_PASSWORD=" "$PROJECT_ROOT/.env" 2>/dev/null | cut -d'=' -f2- | tr -d '"' | tr -d "'" | tr -d ' ')
    fi
    EXAMPLE_REDIS=$(grep "^REDIS_PASSWORD=" "$API_DIR/.env.example" 2>/dev/null | cut -d'=' -f2- | tr -d '"' | tr -d "'" | tr -d ' ')
    REDIS_WEAK=false
    case "$REDIS_VALUE" in
        ""|"password"|"redis"|"changeme"|"change-me"|"secret") REDIS_WEAK=true ;;
    esac
    if [ -n "$EXAMPLE_REDIS" ] && [ "$REDIS_VALUE" = "$EXAMPLE_REDIS" ]; then REDIS_WEAK=true; fi
    if [ "$REDIS_WEAK" = false ] && [ -n "$REDIS_VALUE" ] && [ "${#REDIS_VALUE}" -ge 16 ]; then
        log_verbose "REDIS_PASSWORD is configured (${#REDIS_VALUE} chars)"
    else
        if command -v openssl &> /dev/null; then
            NEW_REDIS=$(openssl rand -base64 32 | tr -d '\n')
            # Replace a weak/placeholder line, or append if absent
            if grep -q "^REDIS_PASSWORD=" "$PROJECT_ROOT/.env" 2>/dev/null; then
                portable_sed_in_place "s|^REDIS_PASSWORD=.*|REDIS_PASSWORD=$NEW_REDIS|" "$PROJECT_ROOT/.env"
            else
                echo "REDIS_PASSWORD=$NEW_REDIS" >> "$PROJECT_ROOT/.env"
            fi
            REDIS_VALUE="$NEW_REDIS"
            write_success "Generated a fresh REDIS_PASSWORD in .env (gitignored, never committed)"
        else
            write_error "REDIS_PASSWORD is missing or too short and openssl is not available to generate one"
            write_info "Set a random 16+ char REDIS_PASSWORD in $PROJECT_ROOT/.env (openssl rand -base64 32)"
            all_good=false
        fi
    fi
    export REDIS_PASSWORD="$REDIS_VALUE"

    # Fabric peers, CouchDB, and the Compose-managed API must share the same
    # CouchDB admin password. Compose reads the root .env for interpolation,
    # while existing installations may already have it in an API env file.
    COUCHDB_VALUE="${COUCHDB_PASSWORD:-}"
    COUCHDB_VALUE_FROM_API_ENV=false
    if [ -z "$COUCHDB_VALUE" ] && [ -f "$PROJECT_ROOT/.env" ]; then
        COUCHDB_VALUE=$(grep "^COUCHDB_PASSWORD=" "$PROJECT_ROOT/.env" 2>/dev/null | cut -d'=' -f2- | tr -d '"' | tr -d "'" | tr -d ' ')
    fi
    if [ -z "$COUCHDB_VALUE" ]; then
        for _couchdb_file in "$API_DIR/.env.blockchain.fixed" "$API_DIR/.env.blockchain" "$API_DIR/.env"; do
            if [ -f "$_couchdb_file" ]; then
                COUCHDB_VALUE=$(grep "^COUCHDB_PASSWORD=" "$_couchdb_file" 2>/dev/null | cut -d'=' -f2- | tr -d '"' | tr -d "'" | tr -d ' ')
                if [ -n "$COUCHDB_VALUE" ]; then
                    COUCHDB_VALUE_FROM_API_ENV=true
                    break
                fi
            fi
        done
    fi
    if [ -z "$COUCHDB_VALUE" ]; then
        if command -v openssl &> /dev/null; then
            COUCHDB_VALUE=$(openssl rand -hex 32)
            if grep -q "^COUCHDB_PASSWORD=" "$PROJECT_ROOT/.env" 2>/dev/null; then
                portable_sed_in_place "s|^COUCHDB_PASSWORD=.*|COUCHDB_PASSWORD=$COUCHDB_VALUE|" "$PROJECT_ROOT/.env"
            else
                echo "COUCHDB_PASSWORD=$COUCHDB_VALUE" >> "$PROJECT_ROOT/.env"
            fi
            write_success "Generated a fresh COUCHDB_PASSWORD in .env (gitignored, never committed)"
        else
            write_error "COUCHDB_PASSWORD is missing and openssl is not available to generate one"
            write_info "Set a random COUCHDB_PASSWORD in $PROJECT_ROOT/.env (openssl rand -hex 32)"
            all_good=false
        fi
    elif [ "$COUCHDB_VALUE_FROM_API_ENV" = true ]; then
        # Compose's .env lookup is needed for manual compose commands after
        # this script exits; the exported variable only covers this process.
        if grep -q "^COUCHDB_PASSWORD=" "$PROJECT_ROOT/.env" 2>/dev/null; then
            portable_sed_in_place "/^COUCHDB_PASSWORD=/d" "$PROJECT_ROOT/.env"
        fi
        printf '%s\n' "COUCHDB_PASSWORD=$COUCHDB_VALUE" >> "$PROJECT_ROOT/.env"
        write_info "Persisted the existing CouchDB password to the ignored root .env for Compose commands"
    fi
    export COUCHDB_PASSWORD="$COUCHDB_VALUE"

    # Compose needs a local Fabric connection profile. Prefer the
    # non-secret development template on a fresh checkout; retain the
    # history recovery path for existing machines that still need their
    # previous local configuration.
    for _bc_file in ".env.blockchain.fixed" ".env.blockchain"; do
        if [ -f "$API_DIR/$_bc_file" ]; then
            log_verbose "Fabric env file api/$_bc_file exists"
            continue
        fi
        if [ "$_bc_file" = ".env.blockchain.fixed" ] &&
            [ -s "$API_DIR/.env.blockchain.fixed.example" ]; then
            cp "$API_DIR/.env.blockchain.fixed.example" "$API_DIR/.env.blockchain.fixed"
            chmod 600 "$API_DIR/.env.blockchain.fixed"
            write_success "Created api/.env.blockchain.fixed from the local development connection template"
            continue
        fi
        if [ "$_bc_file" = ".env.blockchain" ] &&
            [ -s "$API_DIR/.env.blockchain.fixed" ]; then
            cp "$API_DIR/.env.blockchain.fixed" "$API_DIR/.env.blockchain"
            chmod 600 "$API_DIR/.env.blockchain"
            log_verbose "Created the legacy local Fabric env file from api/.env.blockchain.fixed"
            continue
        fi
        _recovered=false
        # Newest commit in any branch history whose tree still contains
        # the file. NOTE: HEAD@{1} does NOT work here — the file has been
        # untracked since the secrets cleanup, so every HEAD since then
        # (including HEAD@{1}) lacks it, and `git log -g -- <path>`
        # returns nothing when no reflog entry touched the file. The
        # rev-list walk below skips the commit that deleted the file
        # (e1c333b2) and takes the newest commit that actually has it
        # (b016b957 for .fixed, 0194c54f for .env.blockchain).
        for _c in $(git -C "$PROJECT_ROOT" rev-list --all -- "api/$_bc_file" 2>/dev/null); do
            if git -C "$PROJECT_ROOT" cat-file -e "$_c:api/$_bc_file" 2>/dev/null; then
                if git -C "$PROJECT_ROOT" show "$_c:api/$_bc_file" > "$API_DIR/$_bc_file" 2>/dev/null && [ -s "$API_DIR/$_bc_file" ]; then
                    _recovered=true
                else
                    rm -f "$API_DIR/$_bc_file"
                fi
                break
            fi
        done
        if [ "$_recovered" = true ]; then
            write_success "Recovered api/$_bc_file from git history (it was deleted by the pull/reset — back it up outside the repo)"
        else
            write_warning "api/$_bc_file not found — the API's Fabric connection settings come from it"
            warnings+=("Restore api/$_bc_file from your backup outside the repo")
        fi
    done
    
    # Summary
    echo ""
    if [ "$all_good" = false ]; then
        write_error "Prerequisites check FAILED!"
        echo ""
        echo "Please fix the errors above before starting the system."
        echo ""
        exit 1
    fi
    
    if [ ${#warnings[@]} -gt 0 ]; then
        echo ""
        write_warning "${#warnings[@]} warning(s) found:"
        for warning in "${warnings[@]}"; do
            echo "  • $warning"
        done
        echo ""
        read -p "Continue anyway? (y/N): " -n 1 -r
        echo
        if [[ ! $REPLY =~ ^[Yy]$ ]]; then
            echo "Startup cancelled by user."
            exit 0
        fi
    fi
    
    echo ""
    write_success "All critical prerequisites met!"
}

################################################################################
# PHASE 1.5: Clean Up Ports (Kill processes using required ports)
################################################################################

cleanup_ports() {
    write_header "Phase 1.5: Cleaning Up Ports"
    
    # Focus on API and UI ports before managed startup
    local CRITICAL_PORTS=(
        $API_PORT          # 3001 - API Server
        $UI_PORT           # 3000 - UI Server
    )
    
    # Blockchain ports are NOT killed here — only probed for readiness in
    # Phase 3. The port list lives at the top level as BLOCKCHAIN_PORTS
    # (with PEER_PORTS / COUCHDB_PORTS) and start_blockchain_network()
    # iterates it; cleanup_ports touches only the API/UI ports above.
    
    local ports_cleaned=0
    local ports_already_free=0
    local ports_left_running=0

    write_step "Checking critical ports (API & UI)..."
    write_info "Healthy API/UI processes are preserved during port cleanup; host API is restarted later only if IPFS settings are missing."

    # Clean critical ports first (API and UI) — but skip a port whose
    # occupant is the healthy live service. Anything else on the port
    # (stale dev server, leftover process) is still killed.
    for port in "${CRITICAL_PORTS[@]}"; do
        local pids
        if ! pids=$(get_listening_pids "$port"); then
            write_error "Could not identify the listener PID on port $port"
            return 1
        fi

        if [ -z "$pids" ]; then
            if test_port "$port"; then
                write_warning "Port $port accepts connections but no listener PID was found; leaving it untouched"
                ports_left_running=$((ports_left_running + 1))
            else
                write_success "Port $port is already free"
                ports_already_free=$((ports_already_free + 1))
            fi
            continue
        fi

        # Healthy live service on this port? Leave it alone UNLESS --clean is used.
        if [ "$CLEAN" != true ]; then
            if [ "$port" -eq "$API_PORT" ] && is_api_healthy; then
                write_warning "Port $port is in use by the HEALTHY live API (PID(s): $pids) — leaving it running"
                write_info "  └─ Existing API stays up; startup will not interrupt it."
                API_ALREADY_RUNNING=true
                API_RESPONDING=true
                ports_left_running=$((ports_left_running + 1))
                continue
            fi
            if [ "$port" -eq "$API_PORT" ] && [ -n "$(api_health_response)" ]; then
                write_warning "Port $port is serving the API, but its health check is not ready (PID(s): $pids) — preserving it"
                API_RESPONDING=true
                ports_left_running=$((ports_left_running + 1))
                continue
            fi
            if [ "$port" -eq "$UI_PORT" ] && is_ui_running; then
                write_warning "Port $port is in use by the live UI (PID(s): $pids) — leaving it running"
                write_info "  └─ Existing UI stays up; startup will not interrupt it."
                UI_ALREADY_RUNNING=true
                ports_left_running=$((ports_left_running + 1))
                continue
            fi
        fi

        write_step "Port $port is in use by PID(s): $pids (not the healthy live service — terminating)"

        # Get process names for information
        for pid in $pids; do
            local process_name=$(ps -p $pid -o comm= 2>/dev/null || echo "unknown")
            write_info "  └─ PID $pid: $process_name"
        done

        # Kill the processes (stale ts-node-dev API server, Next.js UI server)
        write_step "  └─ Terminating processes on port $port..."
        echo "$pids" | xargs kill -9 2>/dev/null || true

        # Verify port is now free
        sleep 1
        if ! test_port "$port"; then
            write_success "  └─ Port $port is now FREE and ready for managed startup"
            ports_cleaned=$((ports_cleaned + 1))
        else
            write_error "Port $port is still occupied after stopping its identified listener PID(s)"
            return 1
        fi
    done

    echo ""
    if [ "$ports_left_running" -gt 0 ]; then
        write_success "Critical ports checked: $ports_left_running live service(s) left running, $ports_cleaned cleaned, $ports_already_free already free"
    else
        write_success "Critical ports (API: $API_PORT, UI: $UI_PORT) are ready"
    fi
    
    # Clean up any orphaned PID files — but never kill the PID of a
    # healthy live service (that PID file may simply be its own record).
    write_step "Cleaning up orphaned PID files..."
    local pid_files=("$PROJECT_ROOT/.api.pid" "$PROJECT_ROOT/.ui.pid")
    for pid_file in "${pid_files[@]}"; do
        if [ -f "$pid_file" ]; then
            local old_pid=$(cat "$pid_file" 2>/dev/null)
            if [ -n "$old_pid" ]; then
                # .api.pid belongs to the API, .ui.pid to the UI: skip the
                # kill when that service is healthy and running.
                local pid_is_live_service=false
                case "$pid_file" in
                    *.api.pid) is_api_healthy && pid_is_live_service=true ;;
                    *.ui.pid)  is_ui_running && pid_is_live_service=true ;;
                esac
                if [ "$pid_is_live_service" = true ]; then
                    write_info "PID file $pid_file points at the healthy live service (PID $old_pid) — preserving the process and its PID file"
                    continue
                elif ps -p "$old_pid" &>/dev/null; then
                    write_step "Killing orphaned process (PID: $old_pid)..."
                    kill -9 "$old_pid" 2>/dev/null || true
                fi
            fi
            rm -f "$pid_file"
        fi
    done
    
    write_success "Port cleanup complete - ready for manual API and UI startup"
}

################################################################################
# PHASE 2: Install Dependencies
################################################################################

install_dependencies() {
    if [ "$SKIP_BUILD" = true ]; then
        if [ "$START_MODE" = "production" ]; then
            if [ ! -f "$API_DIR/dist/server.js" ] || [ ! -f "$UI_DIR/.next/BUILD_ID" ]; then
                write_error "Production mode with --skip-build requires existing API dist/server.js and UI .next/BUILD_ID artifacts"
                return 1
            fi
        fi
        write_info "Skipping dependency installation (--skip-build flag)"
        return 0
    fi
    
    write_header "Phase 2: Installing Dependencies"
    
    # Install API dependencies
    write_step "Installing API dependencies..."
    cd "$API_DIR"
    if [ ! -d "node_modules" ] || [ "$PROJECT_ROOT/package-lock.json" -nt "node_modules" ]; then
        npm install --prefer-offline --no-audit
        write_success "API dependencies installed"
    else
        write_info "API dependencies already installed (skipping)"
    fi
    cd "$PROJECT_ROOT"
    
    # Build API if TypeScript
    if [ -f "$API_DIR/tsconfig.json" ]; then
        write_step "Building API (TypeScript compilation)..."
        cd "$API_DIR"
        npm run build 2>&1 | tail -5
        if [ ${PIPESTATUS[0]} -eq 0 ]; then
            write_success "API built successfully"
        elif [ "$START_MODE" = "production" ]; then
            write_error "API production build failed"
            cd "$PROJECT_ROOT"
            return 1
        else
            write_warning "API build had issues (may be normal if already built)"
        fi
        cd "$PROJECT_ROOT"
    fi
    
    # Install UI dependencies
    write_step "Installing UI dependencies..."
    cd "$UI_DIR"
    if [ ! -d "node_modules" ] || [ "$PROJECT_ROOT/package-lock.json" -nt "node_modules" ]; then
        npm install --prefer-offline --no-audit
        write_success "UI dependencies installed"
    else
        write_info "UI dependencies already installed (skipping)"
    fi

    if [ "$START_MODE" = "production" ]; then
        write_step "Building UI production artifacts..."
        if ! (cd "$UI_DIR" && npm run build); then
            write_error "UI production build failed"
            cd "$PROJECT_ROOT"
            return 1
        fi
        write_success "UI production build completed"
    fi
    cd "$PROJECT_ROOT"
}

################################################################################
# PHASE 3: Start Blockchain Network
################################################################################

start_blockchain_network() {
    if [ "$SKIP_BLOCKCHAIN" = true ]; then
        write_info "Skipping blockchain network startup (--skip-blockchain flag)"
        return 0
    fi
    
    write_header "Phase 3: Starting Hyperledger Fabric Blockchain"
    
    # CRITICAL: Create configuration files BEFORE starting containers
    # (called once — an earlier duplicate second call was removed;
    # both functions are idempotent, so the extra call only wasted time)
    if [ ! -f "$SCRIPTS_DIR/ensure-local-fabric-crypto.sh" ]; then
        write_error "Local Fabric identity bootstrap script not found: $SCRIPTS_DIR/ensure-local-fabric-crypto.sh"
        return 1
    fi
    write_step "Ensuring local Fabric identities are ready..."
    if ! bash "$SCRIPTS_DIR/ensure-local-fabric-crypto.sh"; then
        write_error "Local Fabric identities could not be verified or generated safely"
        return 1
    fi
    if [ ! -f "$SCRIPTS_DIR/generate-local-chaincode-tls.sh" ]; then
        write_error "Local CCAAS TLS generator not found: $SCRIPTS_DIR/generate-local-chaincode-tls.sh"
        return 1
    fi
    write_step "Ensuring local CCAAS TLS material exists..."
    if ! bash "$SCRIPTS_DIR/generate-local-chaincode-tls.sh"; then
        write_error "Failed to verify or generate local CCAAS TLS material"
        return 1
    fi
    ensure_peer_configuration
    setup_external_builders
    
    # ALWAYS restart peers to ensure builder scripts are loaded
    # (Builder scripts are bind-mounted, but peers cache them on startup)
    local need_restart=true
    if [ "${PEER_CONFIG_CHANGED:-false}" = true ] || [ "${BUILDERS_CHANGED:-false}" = true ]; then
        write_warning "Configuration or builder scripts were updated"
    fi
    write_info "Peer containers will be restarted to ensure latest builder scripts are loaded"
    
    # Check if already running
    write_step "Checking if blockchain network is already running..."
    if docker ps 2>/dev/null | grep -q "peer0.ecta"; then
        write_info "Blockchain network is already running"

        # ALWAYS restart peers to load builder scripts (they may have been updated)
        write_warning "⚠️  RESTARTING all peer containers to ensure latest external builders are loaded..."
        cd "$PROJECT_ROOT"
        
        # Restart all 6 peer containers in parallel for speed. A failed
        # restart is fatal — it used to be masked by `|| true` and then
        # reported as "✅ All 6 peer containers restarted and ready".
        write_step "Restarting all 6 peer containers..."
        if ! docker restart peer0.ecta.cecbs.et peer0.ecx.cecbs.et peer0.banks.cecbs.et \
                      peer0.nbe.cecbs.et peer0.customs.cecbs.et peer0.shipping.cecbs.et \
                      >/dev/null 2>&1; then
            write_error "Failed to restart peer containers — check: docker ps -a | grep peer0"
            return 1
        fi

        write_info "⏳ Waiting for peers to fully restart (20 seconds)..."
        sleep 20
        # Verify the restart actually brought the peers back before
        # claiming they are ready (TCP probe on every peer port).
        local restarted_ok=true
        for peer_port in "${PEER_PORTS[@]}"; do
            if ! test_port "$peer_port"; then
                write_error "Peer port $peer_port is not listening after restart"
                restarted_ok=false
            fi
        done
        if [ "$restarted_ok" = false ]; then
            write_info "Check: docker logs peer0.ecta.cecbs.et (and the other peers)"
            return 1
        fi
        write_success "✅ All 6 peer containers restarted and responding"
        
        # Verify external builders are accessible after restart
        write_step "Verifying external builders after restart..."
        if verify_peer_external_builders; then
            write_success "External builders are accessible in restarted containers"
        else
            write_error "External builders not accessible after restart!"
            return 1
        fi
    else
        cd "$PROJECT_ROOT"
        # Snapshot / warm-fork boots often have stopped project containers; do
        # not tear them down (that breaks ledger data and causes name races).
        if docker ps -a --format '{{.Names}}' 2>/dev/null | grep -q '^peer0\.ecta'; then
            write_info "Existing Fabric containers found (stopped); starting without compose down"
            if [ -x "$PROJECT_ROOT/.cursor/ensure-fabric-stack.sh" ]; then
                bash "$PROJECT_ROOT/.cursor/ensure-fabric-stack.sh"
            else
                $COMPOSE -f docker-compose-fabric.yml start 2>/dev/null || true
                $COMPOSE -f docker-compose-fabric.yml up -d --no-recreate || true
            fi
            write_success "Fabric containers started"
            write_step "Waiting for blockchain services to initialize..."
            sleep 15
        else
        # Clean up and start fresh
        write_step "Cleaning up old containers (if any)..."
        if [ "$CLEAN" = true ]; then
            write_warning "--clean: removing ALL data volumes (Postgres + ledger)"
            $COMPOSE -f docker-compose-fabric.yml down -v 2>/dev/null || true
        else
            $COMPOSE -f docker-compose-fabric.yml down 2>/dev/null || true
        fi
        sleep 2

        # Start Fabric network. The failure check tests the command
        # directly: the old `if [ $? -ne 0 ]` after this line could never
        # run, because `set -e` exits at the failing command first.
        write_step "Starting Fabric network containers..."
        if ! $COMPOSE -f docker-compose-fabric.yml up -d --remove-orphans 2>/tmp/cecbs-compose-up.log; then
            write_warning "Compose up failed (common after snapshot boots); starting existing containers..."
            $COMPOSE -f docker-compose-fabric.yml start 2>/dev/null || true
            if ! $COMPOSE -f docker-compose-fabric.yml up -d --no-recreate 2>>/tmp/cecbs-compose-up.log; then
                if [ -x "$PROJECT_ROOT/.cursor/ensure-fabric-stack.sh" ]; then
                    write_step "Running stack recovery helper..."
                    bash "$PROJECT_ROOT/.cursor/ensure-fabric-stack.sh" || {
                        write_error "Failed to start Fabric network containers"
                        write_info "Check: $COMPOSE -f docker-compose-fabric.yml logs"
                        tail -30 /tmp/cecbs-compose-up.log 2>/dev/null || true
                        exit 1
                    }
                else
                    write_error "Failed to start Fabric network containers"
                    write_info "Check: $COMPOSE -f docker-compose-fabric.yml logs"
                    exit 1
                fi
            fi
        fi

        # Host-managed API (Cloud Agent / local dev): do not keep the bind-mounted
        # cecbs-api container — it conflicts with host node_modules and breaks migrations.
        if [ "${CECBS_PREFER_HOST_API:-}" = "1" ] || \
            [ "${CECBS_PREFER_HOST_API:-}" = "true" ] || \
            [ "$API_ALREADY_RUNNING" = true ]; then
            write_info "Using the host API; stopping cecbs-api container"
            docker stop cecbs-api 2>/dev/null || true
            docker rm -f cecbs-api 2>/dev/null || true
        fi
        
        write_success "Fabric containers started"
        
        # Wait for critical services
        write_step "Waiting for blockchain services to initialize..."
        sleep 15
        fi
    fi

    local main_ha_crypto="$PROJECT_ROOT/blockchain/ha-local/main/crypto"
    if [ -e "$main_ha_crypto" ]; then
        for node in 1 2; do
            if [ ! -s "$main_ha_crypto/orderer-main-ha-$node/tls/server.crt" ] || \
                [ ! -s "$main_ha_crypto/orderer-main-ha-$node/tls/server.key" ]; then
                write_error "Partial coffeechannel HA identities found; refusing to replace them"
                return 1
            fi
        done
        write_step "Starting coffeechannel Raft HA orderers..."
        if ! $COMPOSE -p cecbs-main-ha -f "$PROJECT_ROOT/docker-compose-fabric-main-ha.yml" up -d; then
            write_error "Could not start the coffeechannel HA orderers"
            return 1
        fi
    else
        write_warning "coffeechannel still needs its one-time three-orderer migration"
        write_info "Run: bash scripts/migrate-coffeechannel-to-raft-ha.sh --dry-run, then --apply"
    fi
    
    wait_for_port $POSTGRES_PORT "PostgreSQL" 45 || write_warning "PostgreSQL may not be ready"
    wait_for_port $ORDERER_PORT "Orderer" 60 || write_warning "Orderer may not be ready"
    wait_for_port $PEER_ECTA_PORT "ECTA Peer" 60 || write_warning "ECTA Peer may not be ready"

    # Readiness is not just the ECTA peer: probe ALL 6 peers (host ports
    # 7051/8051/9051/10051/11051/12051) and ALL 6 CouchDBs (/_up must
    # answer {"status":"ok"}). A peer/CouchDB that never answers is a
    # warning here, not a silent pass — the container-count gate below
    # is still the hard gate.
    write_step "Probing all 6 peer ports..."
    for peer_port in "${PEER_PORTS[@]}"; do
        wait_for_port "$peer_port" "Peer on port $peer_port" 30 || write_warning "Peer on port $peer_port may not be ready"
    done
    write_step "Checking all 6 CouchDBs (/_up)..."
    local couchdb_names=(ECTA ECX Banks NBE Customs Shipping)
    local couchdb_idx=0
    for couchdb_port in "${COUCHDB_PORTS[@]}"; do
        if check_couchdb "$couchdb_port"; then
            write_success "CouchDB ${couchdb_names[$couchdb_idx]} is up on port $couchdb_port"
        else
            write_warning "CouchDB ${couchdb_names[$couchdb_idx]} on port $couchdb_port did not answer /_up"
        fi
        couchdb_idx=$((couchdb_idx + 1))
    done
    # Actually iterate BLOCKCHAIN_PORTS (it used to be defined in
    # cleanup_ports and never used anywhere): every listed port must be
    # listening now that the waits above have run.
    write_step "Verifying every blockchain port is listening..."
    for blockchain_port in "${BLOCKCHAIN_PORTS[@]}"; do
        if ! test_port "$blockchain_port"; then
            write_warning "Blockchain port $blockchain_port is not listening"
        fi
    done

    # Verify containers
    write_step "Verifying container health..."
    # NOTE: `grep -c` already prints 0 when nothing matches — the old
    # `|| echo "0"` appended a SECOND 0, so PEER_COUNT became "0\n0"
    # and the -lt test below died with "integer expression expected".
    PEER_COUNT=$(docker ps 2>/dev/null | grep -c "peer0\." || true)
    ORDERER_COUNT=$(docker ps --format '{{.Names}}' 2>/dev/null | awk '
        $0 == "orderer.cecbs.et" ||
        $0 == "orderer-main-ha-1.cecbs.et" ||
        $0 == "orderer-main-ha-2.cecbs.et" { count++ }
        END { print count + 0 }
    ')

    echo ""
    write_info "Running containers:"
    echo "  • Peers: $PEER_COUNT/6"
    echo "  • Orderers: $ORDERER_COUNT/3"

    if [ "$PEER_COUNT" -lt 6 ] || [ "$ORDERER_COUNT" -lt 3 ]; then
        write_error "Not all required containers are running!"
        write_info "Check logs: $COMPOSE -f docker-compose-fabric.yml logs"
        exit 1
    fi

    BLOCKCHAIN_STARTED=true
    write_success "Blockchain network is operational"
    
    # Verify external builders are accessible inside containers.
    # Fatal, like the restart branch above: a chaincode deploy later
    # in this run cannot succeed without the builders mounted, so
    # continuing here used to end in "✅ Blockchain network is
    # operational" followed by a deploy failure.
    write_step "Verifying external builders in peer containers..."
    if verify_peer_external_builders; then
        write_success "External builders are accessible in peer containers"
    else
        write_error "External builders not accessible in peer containers!"
        return 1
    fi
}

ensure_peer_configuration() {
    write_step "Ensuring peer configuration files are properly set..."
    
    local peer_config_dir="$PROJECT_ROOT/blockchain/peer-config"
    local mounted_core_yaml
    # If peers already exist, trust the live bind-mount source so updates
    # apply to what containers really read (handles moved/renamed worktrees).
    mounted_core_yaml=$(docker inspect peer0.ecta.cecbs.et \
        --format '{{range .Mounts}}{{if eq .Destination "/etc/hyperledger/fabric/core.yaml"}}{{.Source}}{{end}}{{end}}' \
        2>/dev/null || true)
    if [ -n "$mounted_core_yaml" ]; then
        peer_config_dir=$(dirname "$mounted_core_yaml")
        if [ "$peer_config_dir" != "$PROJECT_ROOT/blockchain/peer-config" ]; then
            write_warning "Peer core.yaml mount points to $peer_config_dir (different from current workspace); syncing config there"
        fi
    fi
    local core_yaml="$peer_config_dir/core.yaml"
    local config_changed=false
    
    # Create directory if it doesn't exist
    mkdir -p "$peer_config_dir"
    
    # Check if core.yaml exists and has proper configuration (BCCSP + ledger + external builders)
    # This file is mounted to ALL 6 peers via docker-compose-fabric.yml
    if [ ! -f "$core_yaml" ] || ! grep -q "BCCSP:" "$core_yaml" 2>/dev/null || ! grep -q "externalBuilders:" "$core_yaml" 2>/dev/null; then
        write_warning "core.yaml missing or incomplete, creating proper configuration..."
        config_changed=true
        
        cat > "$core_yaml" << 'EOF'
peer:
  BCCSP:
    Default: SW
    SW:
      Hash: SHA2
      Security: 256
      FileKeyStore:
        KeyStore:

ledger:
  snapshots:
    rootDir: /var/hyperledger/production/snapshots

chaincode:
  system:
    cscc: enable
    lscc: enable
    qscc: enable
    _lifecycle: enable
  externalBuilders:
    - name: ccaas_builder
      path: /builders/ccaas
      propagateEnvironment:
        - CHAINCODE_AS_A_SERVICE_BUILDER_CONFIG
EOF
        
        write_success "Created core.yaml with proper BCCSP, ledger, and chaincode configuration"
    else
        log_verbose "core.yaml already properly configured"
    fi
    
    write_success "All 6 peers will use the same core.yaml (mounted from blockchain/peer-config/)"
    
    # Return status via global variable (bash limitation)
    if [ "$config_changed" = true ]; then
        export PEER_CONFIG_CHANGED=true
    fi
}

setup_external_builders() {
    write_step "Setting up external builders for CCAAS chaincode..."
    
    local builders_root="$PROJECT_ROOT/builders"
    local mounted_builders_root
    # If peers already exist, use the bind-mount source from Docker so we
    # regenerate scripts in the directory containers actually consume.
    mounted_builders_root=$(docker inspect peer0.ecta.cecbs.et \
        --format '{{range .Mounts}}{{if eq .Destination "/builders"}}{{.Source}}{{end}}{{end}}' \
        2>/dev/null || true)
    if [ -n "$mounted_builders_root" ]; then
        builders_root="$mounted_builders_root"
        if [ "$builders_root" != "$PROJECT_ROOT/builders" ]; then
            write_warning "Peer /builders mount points to $builders_root (different from current workspace); syncing builders there"
        fi
    fi
    local builders_dir="$builders_root/ccaas/bin"
    local builders_changed=false
    
    # Check if builders already exist and are correct
    if [ ! -d "$builders_dir" ] || [ ! -x "$builders_dir/detect" ] || [ ! -x "$builders_dir/build" ] || [ ! -x "$builders_dir/release" ]; then
        builders_changed=true
    fi
    
    # Always recreate to ensure scripts are correct and executable
    mkdir -p "$builders_dir"
    
    # Create detect script - Check parent directory for code.tar.gz
    cat > "$builders_dir/detect" << 'BUILDER_EOF'
#!/bin/bash
set -euo pipefail

# For Fabric 2.5 CCAAS packages:
# Fabric creates: /tmp/fabric-xxx/metadata/metadata.json
#                 /tmp/fabric-xxx/code.tar.gz (or src/)
# And passes /tmp/fabric-xxx/metadata as METADIR
# $1 = BUILD_OUTPUT_DIR (not used in detect)  
# $2 = METADATA_DIR - the /metadata subdirectory

METADIR=$2
PARENT_DIR=$(dirname "$METADIR")

# Debug: log what we're checking
echo "DETECT: Checking METADIR=$METADIR" >&2
echo "DETECT: PARENT_DIR=$PARENT_DIR" >&2
ls -la "$METADIR" >&2 || true
echo "DETECT: Parent directory contents:" >&2
ls -la "$PARENT_DIR" >&2 || true

# Check if connection.json is directly in METADIR
if [ -f "$METADIR/connection.json" ]; then
   echo "DETECT: connection.json found in METADIR - SUCCESS" >&2
   exit 0
fi

# Check if code.tar.gz exists in parent and extract it
if [ -f "$PARENT_DIR/code.tar.gz" ]; then
   echo "DETECT: code.tar.gz found in parent, extracting to check contents" >&2
   # Extract to temp and check for connection.json
   TEMP_EXTRACT=$(mktemp -d)
   tar -xzf "$PARENT_DIR/code.tar.gz" -C "$TEMP_EXTRACT" 2>/dev/null || true
   if [ -f "$TEMP_EXTRACT/connection.json" ]; then
      echo "DETECT: connection.json found in code.tar.gz - SUCCESS" >&2
      rm -rf "$TEMP_EXTRACT"
      exit 0
   fi
   rm -rf "$TEMP_EXTRACT"
fi

# Check src directory
if [ -f "$PARENT_DIR/src/connection.json" ]; then
   echo "DETECT: connection.json found in src/ - SUCCESS" >&2
   exit 0
fi

echo "DETECT: connection.json NOT found anywhere" >&2
exit 1
BUILDER_EOF
    
    # Create build script - Extract code.tar.gz from parent directory
    cat > "$builders_dir/build" << 'BUILDER_EOF'
#!/bin/bash
set -euo pipefail

# For Fabric 2.5 CCAAS packages:
# $1 = CHAINCODE_SOURCE_DIR (not used)
# $2 = METADATA_DIR - the /metadata subdirectory
# $3 = BUILD_OUTPUT_DIR - where to extract connection.json

METADIR=$2
PARENT_DIR=$(dirname "$METADIR")
BUILD_OUTPUT_DIR=$3

echo "BUILD: METADIR=$METADIR" >&2
echo "BUILD: PARENT_DIR=$PARENT_DIR" >&2
echo "BUILD: BUILD_OUTPUT_DIR=$BUILD_OUTPUT_DIR" >&2

# Extract code.tar.gz from parent directory to BUILD_OUTPUT_DIR
if [ -f "$PARENT_DIR/code.tar.gz" ]; then
    echo "BUILD: Extracting code.tar.gz to $BUILD_OUTPUT_DIR" >&2
    tar -xzf "$PARENT_DIR/code.tar.gz" -C "$BUILD_OUTPUT_DIR"
    echo "BUILD: Extraction successful" >&2
    exit 0
fi

# Check if already extracted in src/
if [ -f "$PARENT_DIR/src/connection.json" ]; then
    echo "BUILD: Copying from src/" >&2
    cp "$PARENT_DIR/src/connection.json" "$BUILD_OUTPUT_DIR/"
    exit 0
fi

echo "BUILD ERROR: code.tar.gz not found in $PARENT_DIR" >&2
exit 1
BUILDER_EOF
    
    # Create release script - prepares for execution
    cat > "$builders_dir/release" << 'BUILDER_EOF'
#!/bin/bash
set -euo pipefail

# For Fabric 2.5 CCAAS packages:
# $1 = BUILD_OUTPUT_DIR - contains connection.json from build step
# $2 = RELEASE_OUTPUT_DIR - final location for chaincode metadata

BUILD_OUTPUT_DIR=$1
RELEASE_OUTPUT_DIR=$2

echo "RELEASE: BUILD_OUTPUT_DIR=$BUILD_OUTPUT_DIR" >&2
echo "RELEASE: RELEASE_OUTPUT_DIR=$RELEASE_OUTPUT_DIR" >&2
echo "RELEASE: Contents of BUILD_OUTPUT_DIR:" >&2
ls -la "$BUILD_OUTPUT_DIR" >&2 || true

# Fabric 2.5 reads CCAAS connection metadata from this exact release path.
if [ ! -d "$BUILD_OUTPUT_DIR" ] || [ ! -f "$BUILD_OUTPUT_DIR/connection.json" ]; then
    echo "RELEASE ERROR: connection.json is missing from BUILD_OUTPUT_DIR=$BUILD_OUTPUT_DIR" >&2
    exit 1
fi

mkdir -p "$RELEASE_OUTPUT_DIR/chaincode/server"
cp "$BUILD_OUTPUT_DIR/connection.json" \
    "$RELEASE_OUTPUT_DIR/chaincode/server/connection.json"

# Keep additional builder output (for example META-INF) at the release root,
# while avoiding a duplicate connection.json at the wrong location.
shopt -s nullglob dotglob
for item in "$BUILD_OUTPUT_DIR"/*; do
    [ -e "$item" ] || continue
    [ "$(basename "$item")" = "connection.json" ] && continue
    cp -a "$item" "$RELEASE_OUTPUT_DIR/"
done

echo "RELEASE: CCAAS connection metadata installed at chaincode/server/connection.json" >&2
ls -la "$RELEASE_OUTPUT_DIR/chaincode/server" >&2
BUILDER_EOF
    
    # Create run script - for CCAAS, this doesn't launch anything (chaincode runs externally)
    cat > "$builders_dir/run" << 'BUILDER_EOF'
#!/bin/bash
set -euo pipefail

# For CCAAS (Chaincode-as-a-Service), the chaincode runs as an external service.
# This script is called by Fabric to "launch" the chaincode, but since the chaincode
# is already running externally, this script just needs to stay alive as a stub.
#
# The peer monitors this process - if it exits, the peer thinks the chaincode stopped.
# So we need to keep running (sleep) until killed by Fabric.
#
# Parameters:
# $1 = BUILD_OUTPUT_DIR (contains connection.json from release step)
# $2 = RUN_METADATA_DIR (where peer stores runtime info)

BUILD_OUTPUT_DIR=$1
RUN_METADATA_DIR=$2

echo "RUN: CCAAS chaincode - keeping stub process alive" >&2
echo "RUN: BUILD_OUTPUT_DIR=$BUILD_OUTPUT_DIR" >&2
echo "RUN: RUN_METADATA_DIR=$RUN_METADATA_DIR" >&2
echo "RUN: The actual chaincode server is running externally" >&2

# Keep this process alive - the peer monitors it to know if chaincode is "running"
# We sleep in a loop so the script can be terminated cleanly
while true; do
    sleep 3600  # Sleep for 1 hour at a time
done
BUILDER_EOF
    
    chmod +x "$builders_dir"/*
    
    # Verify all scripts exist and are executable
    local missing=0
    for script in detect build release run; do
        if [ ! -x "$builders_dir/$script" ]; then
            write_error "Builder script $script is not executable"
            missing=1
        fi
    done
    if ! grep -Fq 'chaincode/server/connection.json' "$builders_dir/release"; then
        write_error "CCAAS release builder does not write connection.json to chaincode/server/"
        missing=1
    fi
    
    if [ $missing -eq 0 ]; then
        write_success "External builders configured at ./builders/ccaas/bin/"
        log_verbose "Scripts: detect, build, release, run (all executable)"
    else
        write_error "External builder setup failed"
        return 1
    fi
    
    # Track if builders were changed
    if [ "$builders_changed" = true ]; then
        export BUILDERS_CHANGED=true
    fi
}

################################################################################
# PHASE 4: Create and Join Channel
################################################################################

create_channel() {
    if [ "$SKIP_BLOCKCHAIN" = true ]; then
        return 0
    fi
    
    write_header "Phase 4: Creating and Joining Blockchain Channel"

    local channel_name="coffeechannel"
    local peers=(
        peer0.ecta.cecbs.et
        peer0.ecx.cecbs.et
        peer0.banks.cecbs.et
        peer0.nbe.cecbs.et
        peer0.customs.cecbs.et
        peer0.shipping.cecbs.et
    )
    local peers_joined=0
    local peer
    local attempt

    # Check every peer first. If even one already has the channel, do not
    # recreate it from the genesis block; only join peers that are missing.
    write_step "Checking channel membership on all peers..."
    for peer in "${peers[@]}"; do
        if docker exec "$peer" peer channel list 2>/dev/null | grep -Fxq "$channel_name"; then
            peers_joined=$((peers_joined + 1))
        fi
    done
    write_info "Peers joined to channel: $peers_joined/6"

    if [ "$peers_joined" -ge 6 ]; then
        write_success "All peers are members of the channel"
        return 0
    elif [ "$peers_joined" -gt 0 ]; then
        if [ ! -f "$SCRIPTS_DIR/join-peers-to-channel.sh" ]; then
            write_error "Channel exists but the peer-join script is missing"
            return 1
        fi
        write_warning "Channel already exists on $peers_joined peer(s); joining only the missing peers..."
        if ! bash "$SCRIPTS_DIR/join-peers-to-channel.sh"; then
            write_error "Failed to join the remaining peers to the existing channel"
            return 1
        fi
    else
        if [ ! -f "$SCRIPTS_DIR/create-channel-docker.sh" ]; then
            write_error "Channel creation script not found: $SCRIPTS_DIR/create-channel-docker.sh"
            return 1
        fi
        write_info "No peer is joined yet; creating or initializing the channel..."
        if ! bash "$SCRIPTS_DIR/create-channel-docker.sh"; then
            write_error "Channel creation failed"
            write_info "Check: docker logs orderer.cecbs.et"
            return 1
        fi
    fi

    # Joining can take a few seconds while each peer creates its local ledger.
    # Verify all six memberships, not only the first peer.
    write_step "Verifying all peer channel memberships..."
    for attempt in $(seq 1 15); do
        peers_joined=0
        for peer in "${peers[@]}"; do
            if docker exec "$peer" peer channel list 2>/dev/null | grep -Fxq "$channel_name"; then
                peers_joined=$((peers_joined + 1))
            fi
        done
        if [ "$peers_joined" -ge 6 ]; then
            write_success "All 6 peers joined channel '$channel_name'"
            return 0
        fi
        sleep 2
    done

    write_error "Only $peers_joined/6 peers joined channel '$channel_name'"
    return 1
}

################################################################################
# PHASE 5: Initialize and Verify Chaincode
################################################################################

initialize_chaincode() {
    if [ "$SKIP_BLOCKCHAIN" = true ]; then
        return 0
    fi

    write_header "Phase 5: Packaging + Deploying Chaincode"

    # Do NOT short-circuit here when a version is already committed: the
    # code in chaincodes/coffee may be newer than what is on the channel
    # (e.g. v2.2 seq 21 committed, source now carries the v2.3 fixes).
    # deploy-chaincode.sh hashes the Go sources plus connection.json and
    # metadata.json and skips an unchanged definition. If the committed
    # definition does not match the local source marker, it advances the
    # Fabric lifecycle version/sequence and upgrades without wiping volumes.
    if [ -f "$PROJECT_ROOT/deploy-chaincode.sh" ]; then
        write_step "Checking the committed chaincode definition and source..."
        # Test the command directly: the old `bash ...; if [ $? -eq 0 ]`
        # could never take its failure branch, because `set -e` exits at
        # the failing command first.
        if bash "$PROJECT_ROOT/deploy-chaincode.sh"; then
            write_success "Chaincode deploy step completed"
        else
            write_error "Chaincode deployment failed"
            write_info "You may need to deploy manually: bash deploy-chaincode.sh"
            return 1
        fi
    else
        write_error "deploy-chaincode.sh not found"
        write_info "Chaincode must be deployed manually"
        return 1
    fi

    # Verify what is actually committed on the channel
    write_step "Verifying committed chaincode..."
    CHAINCODE_CHECK=$(docker exec peer0.ecta.cecbs.et peer lifecycle chaincode querycommitted \
        --channelID coffeechannel --name coffee 2>/dev/null || echo "NOT_FOUND")

    if echo "$CHAINCODE_CHECK" | grep -q "Version:"; then
        CURRENT_VERSION=$(portable_chaincode_field "$CHAINCODE_CHECK" Version || echo "unknown")
        CURRENT_SEQUENCE=$(portable_chaincode_field "$CHAINCODE_CHECK" Sequence || echo "unknown")
        write_success "Chaincode committed on coffeechannel:"
        echo "  • Name: coffee"
        echo "  • Version: $CURRENT_VERSION"
        echo "  • Sequence: $CURRENT_SEQUENCE"
        log_verbose "deploy-chaincode.sh skips unchanged chaincode and performs a lifecycle upgrade when source changes"
    else
        write_error "No chaincode committed on coffeechannel after deploy"
        return 1
    fi

    # Verify chaincode container is running with correct package ID
    write_step "Verifying chaincode server container..."
    CC_CONTAINER=$(docker ps --filter "name=coffee-chaincode" --format "{{.Names}}" 2>/dev/null)
    if [ -n "$CC_CONTAINER" ]; then
        write_success "Chaincode server container is running: $CC_CONTAINER"
        log_verbose "Container logs: docker logs $CC_CONTAINER"
    else
        write_warning "Chaincode server container not found (may use embedded mode)"
    fi

    test_chaincode_basic
    CHAINCODE_DEPLOYED=true
}

# Smoke test: a real read-only query against the committed chaincode. This
# exercises the full path (peer -> chaincode server at coffee-chaincode:9999),
# so it fails if the server was not rebuilt/restarted with the new package
# ID after an upgrade. QueryAllLCs returns [] on an empty ledger, which is
# a pass — only a connection/endorsement error is a failure.
# RETRY (F6, 2026-11-19): the server takes ~25s to start and register after
# a rebuild and connection.json dial_timeout is 61s, so a single query fired
# immediately after deploy-chaincode.sh returns races the still-starting
# server and fails even when everything is correct. Retry for ~90s and
# succeed on the first good response. On final failure, print the real
# error, the package ID the peer has for the committed version vs the ID
# the server registered under, and the server's recent logs — the old
# single-shot "may not be serving" message carried zero evidence.
test_chaincode_basic() {
    write_step "Testing chaincode with a read query (QueryAllLCs)..."
    local attempt=1 max_attempts=9 query_rc=0
    QUERY_RESULT=""
    while [ $attempt -le $max_attempts ]; do
        QUERY_RESULT=$(MSYS_NO_PATHCONV=1 docker exec \
            -e CORE_PEER_LOCALMSPID=ECTAMSP \
            -e CORE_PEER_MSPCONFIGPATH=/etc/hyperledger/fabric/users/Admin@ecta.cecbs.et/msp \
            peer0.ecta.cecbs.et peer chaincode query \
            -C coffeechannel -n coffee \
            -c '{"function":"QueryAllLCs","Args":[]}' 2>&1)
        query_rc=$?
        # Success: the peer CLI returned zero. QueryAllLCs can return an
        # empty payload for a fresh ledger, so stdout is not a reliable gate.
        if [ $query_rc -eq 0 ]; then
            write_success "Chaincode is responding to queries (attempt $attempt/$max_attempts)"
            return 0
        fi
        log_verbose "Query attempt $attempt/$max_attempts failed (rc=$query_rc); retrying in 10s..."
        attempt=$((attempt + 1))
        [ $attempt -le $max_attempts ] && sleep 10
    done

    # All retries exhausted: fail LOUD with evidence, not the vague
    # "may not be serving" message.
    write_error "Chaincode query failed after $max_attempts attempts (~90s) — the chaincode server is not serving the committed version"
    log_verbose "Last error: $QUERY_RESULT"
    COMMITTED_INFO=$(docker exec peer0.ecta.cecbs.et peer lifecycle chaincode querycommitted --channelID coffeechannel --name coffee 2>&1 || echo "")
    COMMITTED_VERSION=$(portable_chaincode_field "$COMMITTED_INFO" Version || echo "unknown")
    COMMITTED_SEQUENCE=$(portable_chaincode_field "$COMMITTED_INFO" Sequence || echo "unknown")
    # Expected package ID: recompute it from the package tar the deploy
    # just built (newest coffee_*.tar.gz in chaincodes/coffee — the deploy
    # rewrites it on every run, so it is the current package). Do NOT grep
    # queryinstalled by the lifecycle Version (2.3): the package label is
    # coffee_2.13, so that grep matches nothing; and several same-label
    # packages stay installed, so picking one from that list is a guess.
    # calculatepackageid on the tar is exact. If the tar is absent the
    # comparison is skipped (prints unknown) — the query retries above are
    # the gate, this is diagnostic evidence only.
    EXPECTED_ID=""
    PKG_TAR=$(ls -t "$PROJECT_ROOT/chaincodes/coffee"/coffee_*.tar.gz 2>/dev/null | head -1)
    if [ -n "$PKG_TAR" ] && docker cp "$PKG_TAR" peer0.ecta.cecbs.et:/tmp/diag-package.tar.gz 2>/dev/null; then
        EXPECTED_ID=$(docker exec peer0.ecta.cecbs.et peer lifecycle chaincode calculatepackageid /tmp/diag-package.tar.gz 2>/dev/null | portable_package_id)
    fi
    SERVER_ID=$(docker inspect coffee-chaincode --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null | grep '^CORE_CHAINCODE_ID_NAME=' | cut -d= -f2-)
    [ -z "$SERVER_ID" ] && SERVER_ID=$(docker exec coffee-chaincode printenv CORE_CHAINCODE_ID_NAME 2>/dev/null || echo "unknown")
    write_info "Committed definition: coffee v${COMMITTED_VERSION} seq ${COMMITTED_SEQUENCE}"
    write_info "Package ID expected for the committed definition (from ${PKG_TAR:-no package tar found}): ${EXPECTED_ID:-unknown}"
    write_info "Package ID the server registered under (CORE_CHAINCODE_ID_NAME): ${SERVER_ID:-unknown}"
    if [ -n "$EXPECTED_ID" ] && [ -n "$SERVER_ID" ] && [ "$EXPECTED_ID" != "$SERVER_ID" ]; then
        write_error "PACKAGE-ID MISMATCH: the server registered under $SERVER_ID but the committed package is $EXPECTED_ID — rebuild/recreate coffee-chaincode with the new package ID (see deploy-chaincode.sh)"
    fi
    write_info "Last 50 lines of docker logs coffee-chaincode:"
    docker logs --tail 50 coffee-chaincode 2>&1 | while IFS= read -r line; do log_verbose "  $line"; done
    write_info "Check: docker logs coffee-chaincode"
    write_info "Diagnose further with: ./diagnose-chaincode.sh  (committed definition, installed package ID per peer, server package ID, DNS/TCP probes, log tails)"
    return 1
}

################################################################################
# PHASE 6: Initialize Database
################################################################################

initialize_database() {
    write_header "Phase 6: Initializing Database & Running Migrations"
    
    # Start and wait for PostgreSQL before any API process begins. A TCP port
    # check alone is not enough because Postgres may still be initializing.
    write_step "Starting PostgreSQL and waiting for it to accept queries..."
    if ! $COMPOSE -f "$PROJECT_ROOT/docker-compose-fabric.yml" up -d postgres; then
        write_error "Could not start the PostgreSQL Compose service"
        return 1
    fi
    local db_attempt db_ready=false
    for db_attempt in $(seq 1 60); do
        if docker exec cecbs-postgres pg_isready -U cecbs -d cecbs >/dev/null 2>&1; then
            db_ready=true
            DATABASE_REACHABLE=true
            break
        fi
        sleep 2
    done
    if [ "$db_ready" != true ]; then
        write_error "PostgreSQL did not become ready within 120 seconds"
        docker logs cecbs-postgres --tail 40 2>&1 || true
        return 1
    fi
    write_success "PostgreSQL is accepting connections"

    # Check if database is accessible from the host migration/seed helper.
    write_step "Checking database connection..."

    # Honesty note (audit gap 4): on the normal manual path there is no
    # cecbs-api container, so this script applies ZERO migrations — the
    # API itself runs them on startup (api/src/server.ts:509-517 calls
    # runMigrations() and refuses to start on failure). Every skip path
    # below says so plainly, and DATABASE_MIGRATED stays false so the
    # final banner prints SKIPPED instead of "Database is initialized".
    if [ ! -f "$API_DIR/.env" ]; then
        write_warning "No .env file found, skipping database initialization"
        write_info "Migrations were NOT applied: they run when the API starts (api/src/server.ts runMigrations)"
        write_info "Start the API for migrations to apply — the API refuses to start on migration failure"
        return 0
    fi

    # Extract DATABASE_URL
    DATABASE_URL=$(grep "^DATABASE_URL=" "$API_DIR/.env" 2>/dev/null | cut -d'=' -f2- | tr -d '"' | tr -d "'")

    if [ -z "$DATABASE_URL" ]; then
        write_warning "DATABASE_URL not configured in .env"
        write_info "Migrations were NOT applied: they run when the API starts — start the API for migrations to apply"
        return 0
    fi

    write_step "Testing database connection with Node.js..."
    if ! (cd "$API_DIR" && DATABASE_URL="$DATABASE_URL" node -e '
        const { Pool } = require("pg");
        const pool = new Pool({ connectionString: process.env.DATABASE_URL });
        pool.query("SELECT 1")
            .then(() => { process.exitCode = 0; })
            .catch(() => { process.exitCode = 1; })
            .finally(() => pool.end());
    '); then
        write_error "Cannot connect to the database"
        write_info "Database was NOT initialized and migrations were NOT applied"
        return 1
    fi
    write_success "Database connection successful"
    DATABASE_REACHABLE=true

    write_step "Running database migrations..."
    if [ -d "$API_DIR/dist/migrations" ]; then
        if ! (cd "$API_DIR" && DATABASE_URL="$DATABASE_URL" node "$API_DIR/scripts/run-dist-migrations.js"); then
            write_error "Database migration failed"
            return 1
        fi
        DATABASE_MIGRATED=true
    else
        write_step "Building API to produce migration files..."
        if ! (cd "$API_DIR" && npm run build >/dev/null 2>&1); then
            write_error "API build failed; migrations could not be resolved"
            return 1
        fi
        if ! (cd "$API_DIR" && DATABASE_URL="$DATABASE_URL" node "$API_DIR/scripts/run-dist-migrations.js"); then
            write_error "Database migration failed"
            return 1
        fi
        DATABASE_MIGRATED=true
    fi
}

provision_local_fabric_identities() {
    local deployment_profile
    deployment_profile=$(cd "$API_DIR" && node -r dotenv/config -p 'String(process.env.CECBS_DEPLOYMENT_PROFILE || "development").trim().toLowerCase()')
    if [ "$deployment_profile" != "dev-mirror" ] && [ "$deployment_profile" != "development-mirror" ]; then
        return 0
    fi

    write_step "Provisioning local per-user Fabric identities..."
    local local_identity_mode
    local_identity_mode=$(cd "$API_DIR" && node -r dotenv/config -p 'process.env.FABRIC_DEV_LOCAL_MSP_IDENTITIES || "false"')
    if [ "$local_identity_mode" != "true" ]; then
        write_error "dev-mirror requires FABRIC_DEV_LOCAL_MSP_IDENTITIES=true for local identity provisioning"
        return 1
    fi
    if [ ! -f "$API_DIR/dist/scripts/provisionLocalPortalIdentities.js" ]; then
        if ! (cd "$API_DIR" && npm run build); then
            write_error "API build failed; local Fabric identities could not be provisioned"
            return 1
        fi
    fi
    if ! (cd "$API_DIR" && node -r dotenv/config dist/scripts/provisionLocalPortalIdentities.js); then
        write_error "Local Fabric identity provisioning failed"
        return 1
    fi
    write_success "Local per-user Fabric identities are ready"
}

################################################################################
# PHASE 7: Start API Server
################################################################################

start_api_server() {
    write_header "Phase 7: Starting API Server"

    # A healthy /health response may still hide a stale Fabric gateway after
    # peers or orderers were restarted. Verify /ready and refresh the API if
    # the gateway is no longer connected to the ledger.
    if is_api_healthy; then
        local existing_readiness
        existing_readiness=$(api_fabric_readiness_response)
        if api_fabric_is_ready "$existing_readiness"; then
            write_success "API server is healthy and Fabric-ready on http://localhost:$API_PORT"
            API_STARTED=true
            API_RESPONDING=true
            if is_api_ipfs_configured; then API_IPFS_CONFIGURED=true; fi
            return 0
        fi
        write_warning "API is healthy but its Fabric gateway is stale or not ready"
        if docker ps --format '{{.Names}}' 2>/dev/null | grep -q '^cecbs-api$'; then
            write_step "Restarting Docker API to refresh its Fabric gateway..."
            if ! docker restart cecbs-api >/dev/null 2>&1; then
                write_error "Failed to restart Docker API container"
                return 1
            fi
            for attempt in $(seq 1 30); do
                existing_readiness=$(api_fabric_readiness_response)
                if api_fabric_is_ready "$existing_readiness"; then
                    write_success "Docker API is healthy and Fabric-ready on http://localhost:$API_PORT"
                    API_STARTED=true
                    API_RESPONDING=true
                    if is_api_ipfs_configured; then API_IPFS_CONFIGURED=true; fi
                    return 0
                fi
                sleep 2
            done
            write_error "Docker API did not become Fabric-ready after restart: $existing_readiness"
            return 1
        fi
        write_step "Gracefully restarting the host API to reconnect its Fabric gateway..."
        if ! stop_host_api_for_reconfiguration; then
            write_error "The API is not Fabric-ready and could not be stopped safely"
            return 1
        fi
        write_success "Host API stopped cleanly; starting it with the current dev-mirror configuration"
    fi

    local api_health
    api_health=$(api_health_response)
    if [ -n "$api_health" ]; then
        local refreshed_readiness
        refreshed_readiness=$(api_fabric_readiness_response)
        if api_fabric_is_ready "$refreshed_readiness"; then
            write_success "API process reconnected to Fabric on http://${API_HOST}:${API_PORT}"
            API_STARTED=true
            API_RESPONDING=true
            return 0
        fi
        write_error "API process returned after shutdown but is still not Fabric-ready: $refreshed_readiness"
        API_RESPONDING=true
        return 1
    fi

    # If this is the Docker-managed API, give its current process time to
    # initialize, but never replace or remove it merely because /ready is not
    # ready yet.
    if docker ps --format '{{.Names}}' 2>/dev/null | grep -q '^cecbs-api$'; then
        if [ -n "$(api_health_response)" ]; then
            write_step "Restarting Docker API to refresh its Fabric gateway..."
            if ! docker restart cecbs-api >/dev/null 2>&1; then
                write_error "Failed to restart Docker API container"
                return 1
            fi
        fi
        for attempt in $(seq 1 30); do
            local readiness
            readiness=$(api_fabric_readiness_response)
            if api_fabric_is_ready "$readiness"; then
                write_success "Docker API became healthy and Fabric-ready on http://localhost:$API_PORT"
                API_STARTED=true
                API_RESPONDING=true
                if is_api_ipfs_configured; then API_IPFS_CONFIGURED=true; fi
                return 0
            fi
            sleep 2
        done
        write_error "The Docker API did not become healthy"
        return 1
    fi

    if test_port "$API_PORT" "$API_HOST"; then
        if [ -n "$(api_health_response)" ] && stop_host_api_for_reconfiguration; then
            write_success "Host API stopped so it can reconnect to the restarted Fabric network"
        else
            write_error "Port $API_PORT is occupied by an unhealthy process"
            return 1
        fi
    fi

    mkdir -p "$PROJECT_ROOT/logs"
    write_step "Starting host API server..."
    (
        cd "$API_DIR" || exit 1
        if [ "$START_MODE" = "production" ]; then
            nohup npm start >> "$PROJECT_ROOT/logs/api.log" 2>&1 </dev/null &
        else
            nohup npm run dev >> "$PROJECT_ROOT/logs/api.log" 2>&1 </dev/null &
        fi
        echo $! > "$PROJECT_ROOT/.api.pid"
    )

    for attempt in $(seq 1 60); do
        if is_api_healthy; then
            write_success "API became healthy on http://localhost:$API_PORT"
            API_STARTED=true
            API_RESPONDING=true
            if is_api_ipfs_configured; then API_IPFS_CONFIGURED=true; fi
            return 0
        fi
        sleep 2
    done

    write_error "API server did not become healthy within 120 seconds"
    write_info "Inspect $PROJECT_ROOT/logs/api.log"
    return 1
}

################################################################################
# PHASE 8: Start UI Server
################################################################################

start_ui_server() {
    write_header "Phase 8: Starting UI Server"
    
    # Check if UI is already running and healthy
    if curl -s --max-time 2 -I "http://localhost:$UI_PORT" 2>/dev/null | grep -qi "Next.js\|x-powered-by"; then
        write_success "UI server is already running on port $UI_PORT"
        UI_STARTED=true
        return 0
    fi
    
    if test_port "$UI_PORT" "localhost"; then
        write_error "Port $UI_PORT is occupied by a process that is not Next.js"
        return 1
    fi

    mkdir -p "$PROJECT_ROOT/logs"
    write_step "Starting host UI server..."
    (
        cd "$UI_DIR" || exit 1
        if [ "$START_MODE" = "production" ]; then
            nohup env NODE_ENV=production npm start >> "$PROJECT_ROOT/logs/ui.log" 2>&1 </dev/null &
        else
            nohup npm run dev >> "$PROJECT_ROOT/logs/ui.log" 2>&1 </dev/null &
        fi
        echo $! > "$PROJECT_ROOT/.ui.pid"
    )

    for attempt in $(seq 1 60); do
        if curl -s --max-time 2 -I "http://localhost:${UI_PORT}" 2>/dev/null | grep -qi "Next.js\|x-powered-by"; then
            write_success "UI became available at http://localhost:$UI_PORT"
            UI_STARTED=true
            return 0
        fi
        sleep 2
    done

    write_error "UI server did not become available within 120 seconds"
    write_info "Inspect $PROJECT_ROOT/logs/ui.log"
    return 1
}

################################################################################
# PHASE 9: System Health Checks
################################################################################

run_health_checks() {
    if [ "$SKIP_TESTS" = true ]; then
        write_info "Skipping health checks (--skip-tests flag)"
        return 0
    fi
    
    write_header "Phase 9: Running Health Checks"
    
    local all_healthy=true
    
    # Check API health — "healthy" only. The old code also accepted any
    # body containing "status" as a success, so a degraded API passed.
    write_step "Testing API health endpoint..."
    API_HEALTH=$(api_health_response)
    if api_health_is_ready "$API_HEALTH"; then
        write_success "API is healthy"
    elif echo "$API_HEALTH" | grep -q '"status"'; then
        write_warning "API is responding but NOT healthy: $API_HEALTH"
        all_healthy=false
    else
        write_warning "API health check returned unexpected response"
        all_healthy=false
    fi
    
    # Check API auth endpoint
    write_step "Testing API authentication endpoint..."
    AUTH_RESPONSE=$(curl -s --max-time 5 -X POST "http://localhost:$API_PORT/api/v1/auth/login" \
        -H "Content-Type: application/json" \
        -d '{"username":"admin","password":"admin123"}' 2>/dev/null)
    
    if echo "$AUTH_RESPONSE" | grep -q '"token"'; then
        write_success "Authentication endpoint is working"
    else
        write_warning "Authentication test failed (database may not be seeded)"
        write_info "Login with: admin / admin123"
        all_healthy=false
    fi
    
    # Check UI — require the Next.js marker (same check is_ui_running
    # uses), not just any HTTP response on the port.
    write_step "Testing UI server..."
    if is_ui_running; then
        write_success "UI server is responding"
    else
        write_warning "UI server is not responding"
        all_healthy=false
    fi
    
    # Check blockchain if not skipped
    if [ "$SKIP_BLOCKCHAIN" = false ]; then
        write_step "Testing blockchain network..."
        PEER_STATUS=$(docker ps --filter "name=peer0.ecta" --format "{{.Status}}" 2>/dev/null | head -1)
        if echo "$PEER_STATUS" | grep -q "Up"; then
            write_success "Blockchain network is running"
        else
            write_warning "Blockchain network status unclear"
            all_healthy=false
        fi
    fi
    
    echo ""
    if [ "$all_healthy" = true ]; then
        write_success "All health checks passed!"
        return 0
    else
        # This function used to ALWAYS return 0 (success) even when
        # checks failed, so a caller could never fail on it. It now
        # returns 1 on failure. It stays UNCALLED from main() (manual
        # startup discipline) — run it by hand after starting API/UI.
        write_warning "Some health checks failed - system may still be initializing"
        write_info "Check logs for details"
        return 1
    fi
}

################################################################################
# PHASE 9: Display System Status
################################################################################

# NOTE (audit gap 6/9): show_final_status() lived here and was deleted.
# It was dead code — defined but never called — and its "GoCBC System
# Successfully Started!" banner competed with the real final output,
# show_manual_startup_instructions(). The honest banner is now that one
# function, which prints a checkmark only for steps that actually ran
# and passed (see the BLOCKCHAIN_STARTED / CHAINCODE_DEPLOYED /
# DATABASE_* / NBE_STATUS flags) and SKIPPED for the rest.
# The closing line in main() still says "System preparation completed",
# not "System up" — that wording is deliberately unchanged.

################################################################################
# PHASE 7: Initialize NBE Data (If API is Running)
################################################################################

prepare_ipfs_and_api() {
    write_header "Phase 6.5: Starting IPFS (API Manual Startup)"

    local ipfs_env="$API_DIR/.env.ipfs"
    local encryption_key

    # Persist one encryption key across API restarts. Generating a new key on
    # every run would make previously encrypted documents unreadable.
    if [ ! -f "$ipfs_env" ]; then
        encryption_key=$(node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("hex"))') || {
            write_error "Could not create the persistent document encryption key"
            return 1
        }
        (
            umask 077
            cat > "$ipfs_env" <<EOF
USE_IPFS=true
IPFS_HOST=localhost
IPFS_PORT=5001
IPFS_GATEWAY=${IPFS_GATEWAY:-http://localhost:8080/ipfs/}
DOCUMENT_ENCRYPTION_KEY=$encryption_key
EOF
        ) || {
            write_error "Could not create $ipfs_env"
            return 1
        }
        write_success "Created private IPFS settings and a persistent document encryption key"
    fi

    if ! grep -q '^USE_IPFS=true$' "$ipfs_env"; then
        printf '\nUSE_IPFS=true\n' >> "$ipfs_env"
    fi
    if ! grep -q '^IPFS_HOST=' "$ipfs_env"; then
        printf 'IPFS_HOST=localhost\n' >> "$ipfs_env"
    fi
    if ! grep -q '^IPFS_PORT=' "$ipfs_env"; then
        printf 'IPFS_PORT=5001\n' >> "$ipfs_env"
    fi
    if ! grep -q '^IPFS_GATEWAY=' "$ipfs_env"; then
        printf 'IPFS_GATEWAY=%s\n' "${IPFS_GATEWAY:-http://localhost:8080/ipfs/}" >> "$ipfs_env"
    fi
    if ! grep -q '^DOCUMENT_ENCRYPTION_KEY=' "$ipfs_env"; then
        encryption_key=$(node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("hex"))') || return 1
        printf 'DOCUMENT_ENCRYPTION_KEY=%s\n' "$encryption_key" >> "$ipfs_env"
    fi
    chmod 600 "$ipfs_env" 2>/dev/null || true

    write_step "Starting IPFS service..."
    cd "$PROJECT_ROOT"
    
    # Always use IPFS only (no API container)
    if ! $COMPOSE -f docker-compose-fabric.yml up -d ipfs; then
        IPFS_STATUS="unreachable"
        write_error "Could not start the IPFS Compose service"
        return 1
    fi

    write_step "Waiting for IPFS to be ready..."
    local attempt ipfs_ready=false
    for attempt in $(seq 1 30); do
        if curl -fsS --max-time 3 -X POST http://127.0.0.1:5001/api/v0/id >/dev/null 2>&1; then
            IPFS_STATUS="healthy"
            write_success "IPFS API is responding on 127.0.0.1:5001"
            ipfs_ready=true
            break
        fi
        sleep 2
    done

    if [ "$ipfs_ready" != true ]; then
        IPFS_STATUS="unreachable"
        write_error "IPFS did not become ready on port 5001 after 60 seconds"
        $COMPOSE -f docker-compose-fabric.yml logs --tail 40 ipfs 2>&1 || true
        return 1
    fi

    echo ""
    write_success "IPFS is ready and API configuration file created"
    write_info "IPFS configuration: $ipfs_env"
    write_info "The API will automatically load these settings when you start it"
    echo ""
    
    API_IPFS_CONFIGURED=true
    return 0
}

initialize_nbe_data() {
    write_header "Phase 7: Initializing NBE Exchange Rate & Retention Policy"
    local api_readiness

    # NBE data initialization requires the API to be running
    echo ""
    
    write_step "Checking if API and Fabric are ready..."
    api_readiness=$(api_fabric_readiness_response)
    if ! api_fabric_is_ready "$api_readiness"; then
        if [ -n "$api_readiness" ]; then
            NBE_STATUS="fabric-not-ready"
            write_warning "API is responding at http://${API_HOST}:${API_PORT}, but Fabric readiness is not ready: $api_readiness"
            write_info "NBE data initialization is skipped until the ledger and orderer are ready"
        else
            NBE_STATUS="api-not-running"
            write_warning "No readiness response at http://${API_HOST}:${API_PORT}/ready"
            write_info "NBE data initialization is skipped because the API readiness endpoint is unreachable"
        fi
        write_info "Once API/Fabric readiness passes, run: bash scripts/set-nbe-initial-data.sh"
        return 0
    fi

    write_success "API is healthy - proceeding with NBE initialization"

    if [ -z "${NBE_USD_BUYING_RATE:-}" ] || [ -z "${NBE_USD_SELLING_RATE:-}" ]; then
        if [ -t 0 ]; then
            write_info "Enter today's approved USD transaction rates. The script will not substitute an indicative or stale rate."
            read -rp "Current approved USD buying rate (ETB): " NBE_USD_BUYING_RATE
            read -rp "Current approved USD selling rate (ETB): " NBE_USD_SELLING_RATE
            export NBE_USD_BUYING_RATE NBE_USD_SELLING_RATE
        fi
    fi
    
    if [ -z "${NBE_USD_BUYING_RATE:-}" ] || [ -z "${NBE_USD_SELLING_RATE:-}" ]; then
        NBE_STATUS="rate-input-missing"
        write_error "Current approved USD buying and selling rates are required; no forex rate was changed."
        return 1
    fi

    if [ -t 0 ]; then
        if [ -z "${NBE_USERNAME:-}" ]; then
            read -r -p "NBE account username: " NBE_USERNAME
        fi
        if [ -z "${NBE_PASSWORD:-}" ]; then
            read -r -s -p "NBE account password: " NBE_PASSWORD
            printf '\n'
        fi
    fi
    if [ -z "${NBE_USERNAME:-}" ] || [ -z "${NBE_PASSWORD:-}" ]; then
        NBE_STATUS="credentials-missing"
        write_error "NBE_USERNAME and NBE_PASSWORD are required to apply NBE data; no default credentials are used."
        return 1
    fi
    export NBE_USERNAME NBE_PASSWORD

    write_success "API is running and healthy - applying supplied current NBE data..."

    # Run the NBE initialization script
    if [ -f "$SCRIPTS_DIR/set-nbe-initial-data.sh" ]; then
        local nbe_output nbe_rc
        if nbe_output=$(bash "$SCRIPTS_DIR/set-nbe-initial-data.sh" 2>&1); then
            printf '%s\n' "$nbe_output"
            write_success "NBE data set successfully"
            NBE_STATUS="applied"
        else
            nbe_rc=$?
            printf '%s\n' "$nbe_output"
            NBE_FAILURE_REASON=$(printf '%s\n' "$nbe_output" | grep -E '^❌' | tail -n 1 || true)
            write_error "NBE initialization FAILED (exit $nbe_rc) — NBE data was NOT set"
            write_info "Fix the cause and re-run: bash scripts/set-nbe-initial-data.sh"
            write_info "(Do not assume the data is already set — verify the NBE rates in the portal/API.)"
            NBE_STATUS="failed"
            return 1
        fi
    else
        write_error "NBE initialization script not found at $SCRIPTS_DIR/set-nbe-initial-data.sh — NBE data was NOT set"
        NBE_STATUS="script-missing"
        return 1
    fi
}

################################################################################
# PHASE 8: Start nginx HTTPS only when an existing certificate is available
################################################################################

check_ipfs_and_nginx() {
    write_header "Phase 8: Verifying IPFS and Starting HTTPS"

    local gateway_code
    gateway_code=$(curl -sS --max-time 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/ 2>/dev/null || true)
    # Kubo's gateway root normally returns 404 because a CID/path is required;
    # any HTTP response below 500 proves the gateway listener is responding.
    if curl -fsS --max-time 3 -X POST http://127.0.0.1:5001/api/v0/id >/dev/null 2>&1 && \
       [[ "$gateway_code" =~ ^[234][0-9][0-9]$ ]]; then
        write_success "IPFS API and gateway are responding (ports 5001 and 8080)"
        IPFS_STATUS="healthy"
    else
        write_error "IPFS API/gateway health check failed; document uploads may fall back to local storage"
        IPFS_STATUS="unreachable"
    fi

    echo ""
    write_step "Checking existing TLS certificate and nginx configuration..."
    local domain="${NGINX_DOMAIN:-coffeex.cbe.com.et}"
    local cert_file="/etc/letsencrypt/live/$domain/fullchain.pem"
    local key_file="/etc/letsencrypt/live/$domain/privkey.pem"
    local source_config="$PROJECT_ROOT/nginx-configs/cecbs-production.conf"
    local target_config enabled_link temp_config backup_config had_config=false link_existed=false previous_link_target=""

    if [[ ! "$domain" =~ ^[A-Za-z0-9.-]+$ ]]; then
        write_error "NGINX_DOMAIN must be a DNS name; got '$domain'"
        NGINX_CERT_STATUS="failed"
        return 1
    fi
    if [ ! -f "$cert_file" ] || [ ! -f "$key_file" ]; then
        write_warning "Existing certificate/key pair not found for $domain; HTTPS was not configured and no certificate was requested"
        write_info "Install or restore $cert_file and $key_file, then rerun start-all.sh"
        NGINX_CERT_STATUS="missing"
        return 0
    fi
    if command -v openssl >/dev/null 2>&1; then
        if ! openssl x509 -in "$cert_file" -noout -checkend 0 >/dev/null 2>&1 || \
           ! openssl x509 -in "$cert_file" -noout -checkhost "$domain" >/dev/null 2>&1; then
            write_error "Existing certificate is expired or does not cover $domain; HTTPS was not enabled"
            NGINX_CERT_STATUS="failed"
            return 1
        fi
    else
        write_warning "OpenSSL is unavailable, so certificate validity cannot be checked; HTTPS was not enabled"
        NGINX_CERT_STATUS="unavailable"
        return 0
    fi
    if ! command -v nginx >/dev/null 2>&1 || ! command -v systemctl >/dev/null 2>&1; then
        write_warning "Certificate exists, but nginx/systemctl is unavailable on this host; HTTPS was not started"
        NGINX_CERT_STATUS="unavailable"
        return 0
    fi
    if [ "$EUID" -ne 0 ]; then
        write_warning "Certificate exists, but root is required to configure/start nginx; HTTPS was not changed"
        NGINX_CERT_STATUS="unavailable"
        return 0
    fi
    if [ ! -f "$source_config" ]; then
        write_error "nginx source configuration is missing: $source_config"
        NGINX_CERT_STATUS="failed"
        return 1
    fi

    if [ -d /etc/nginx/sites-available ] && [ -d /etc/nginx/sites-enabled ]; then
        target_config="/etc/nginx/sites-available/cecbs"
        enabled_link="/etc/nginx/sites-enabled/cecbs"
    else
        mkdir -p /etc/nginx/conf.d
        target_config="/etc/nginx/conf.d/cecbs.conf"
        enabled_link=""
    fi

    temp_config=$(mktemp) || { write_error "Could not stage nginx configuration"; return 1; }
    backup_config=$(mktemp) || { rm -f "$temp_config"; write_error "Could not back up nginx configuration"; return 1; }
    if [ -f "$target_config" ]; then
        cp -p "$target_config" "$backup_config"
        had_config=true
    fi
    if [ -n "$enabled_link" ] && [ -e "$enabled_link" -o -L "$enabled_link" ]; then
        link_existed=true
        previous_link_target=$(readlink "$enabled_link" 2>/dev/null || true)
    fi

    if ! sed -E \
        -e "s/coffeex\\.cbe\\.com\\.et/$domain/g" \
        -e "s/^[[:space:]]*server_name[[:space:]]+[^;]+;/    server_name $domain;/" \
        "$source_config" > "$temp_config"; then
        rm -f "$temp_config" "$backup_config"
        write_error "Could not render nginx configuration for $domain"
        NGINX_CERT_STATUS="failed"
        return 1
    fi
    cp "$temp_config" "$target_config"
    rm -f "$temp_config"
    if [ -n "$enabled_link" ]; then
        ln -sfn "$target_config" "$enabled_link"
    fi

    if ! nginx -t; then
        if [ "$had_config" = true ]; then cp -p "$backup_config" "$target_config"; else rm -f "$target_config"; fi
        if [ -n "$enabled_link" ]; then
            if [ "$link_existed" = false ]; then
                rm -f "$enabled_link"
            elif [ -n "$previous_link_target" ]; then
                ln -sfn "$previous_link_target" "$enabled_link"
            fi
        fi
        rm -f "$backup_config"
        write_error "nginx configuration validation failed; previous target config was restored"
        NGINX_CERT_STATUS="failed"
        return 1
    fi
    rm -f "$backup_config"

    if ! systemctl enable --now nginx; then
        write_error "Could not enable/start nginx"
        NGINX_CERT_STATUS="failed"
        return 1
    fi
    if ! systemctl is-active --quiet nginx; then
        write_error "nginx is not active after startup"
        NGINX_CERT_STATUS="failed"
        return 1
    fi
    if ! curl -fsS --max-time 15 --resolve "$domain:443:127.0.0.1" "https://$domain/" -o /dev/null; then
        write_error "nginx is active, but the HTTPS site did not pass its local request check"
        NGINX_CERT_STATUS="failed"
        return 1
    fi

    write_success "nginx is active and HTTPS is responding with the existing certificate for $domain"
    if command -v openssl >/dev/null 2>&1; then
        local cert_expiry
        cert_expiry=$(openssl x509 -in "$cert_file" -noout -enddate 2>/dev/null | cut -d= -f2- || echo "unknown")
        write_info "Certificate expires: ${cert_expiry:-unknown}"
    fi
    NGINX_CERT_STATUS="running"
}

################################################################################
# Main Execution
################################################################################

main() {
    if [ -t 1 ] && [ -n "${TERM:-}" ]; then
        clear
    fi
    
    echo ""
    echo -e "${COLOR_CYAN}${COLOR_BOLD}"
    echo "╔═══════════════════════════════════════════════════════════════════════╗"
    echo "║                                                                       ║"
    echo "║   Ethiopian Coffee Export Consortium Blockchain System (CECBS)       ║"
    echo "║                     Complete System Startup                          ║"
    echo "║                                                                       ║"
    echo "╚═══════════════════════════════════════════════════════════════════════╝"
    echo -e "${COLOR_RESET}"
    
    # Parse arguments
    parse_arguments "$@"
    configure_startup_mode

    # Which compose binary to use (v2 plugin preferred, v1 fallback)
    detect_compose

    # Start time
    START_TIME=$(date +%s)

    # Execute phases
    check_prerequisites
    cleanup_ports
    install_dependencies
    start_blockchain_network
    create_channel
    initialize_chaincode
    initialize_database
    provision_local_fabric_identities
    prepare_ipfs_and_api
    if ! start_api_server; then
        write_warning "API startup did not complete; see the API log and Phase 7 output."
    fi
    if ! initialize_nbe_data; then
        write_warning "NBE initialization did not complete; see Phase 7 and rerun after correcting its reported cause."
    fi
    if ! start_ui_server; then
        write_warning "UI startup did not complete; see the UI logs for details."
    fi
    if ! check_ipfs_and_nginx; then
        write_warning "HTTPS setup did not complete; see the nginx error above."
    fi

    show_manual_startup_instructions
    
    # Calculate duration
    END_TIME=$(date +%s)
    DURATION=$((END_TIME - START_TIME))
    
    echo -e "${COLOR_GREEN}✅ System preparation completed in ${DURATION} seconds${COLOR_RESET}"
    echo ""
}

################################################################################
# Display Manual Startup Instructions
################################################################################

show_manual_startup_instructions() {
    write_header "Manual Startup Instructions"

    local current_api_health
    current_api_health=$(api_health_response)
    if api_health_is_ready "$current_api_health"; then
        API_STARTED=true
        API_RESPONDING=true
    elif [ -n "$current_api_health" ]; then
        API_STARTED=false
        API_RESPONDING=true
    else
        API_STARTED=false
        API_RESPONDING=false
    fi

    # Honest banner (audit gap 6/9): a checkmark ONLY for a step that
    # actually ran and passed in this run. API status is refreshed here so
    # the final banner does not report a stale health snapshot.
    echo ""
    if [ "$SKIP_BLOCKCHAIN" = true ]; then
        write_info "⏭ SKIPPED: Blockchain network (--skip-blockchain flag)"
    elif [ "$BLOCKCHAIN_STARTED" = true ]; then
        write_success "✅ Blockchain network is running (6 peers + orderer verified)"
    else
        write_warning "⚠ Blockchain network status NOT confirmed by this run"
    fi
    if [ "$SKIP_BLOCKCHAIN" = true ]; then
        write_info "⏭ SKIPPED: Chaincode (--skip-blockchain flag)"
    elif [ "$CHAINCODE_DEPLOYED" = true ]; then
        write_success "✅ Chaincode is deployed and responding to queries"
    else
        write_warning "⚠ Chaincode deployment NOT confirmed by this run"
    fi
    if [ "$DATABASE_MIGRATED" = true ]; then
        write_success "✅ Database migrations checked and verified by the migration runner"
    elif [ "$DATABASE_REACHABLE" = true ] && [ "$API_STARTED" = true ]; then
        write_success "✅ Database is reachable; migrations are managed by API startup"
        write_info "    The API runs runMigrations() before accepting requests"
    elif [ "$DATABASE_REACHABLE" = true ]; then
        write_warning "Database is reachable but migrations are not confirmed"
        write_info "    Start the API so api/src/server.ts can run runMigrations()"
    else
        write_info "⏭ SKIPPED: Database migrations not verified (see Phase 6 output — the API applies them on startup)"
    fi
    if [ "$API_STARTED" = true ] && [ "$UI_STARTED" = true ]; then
        write_success "✅ API (port $API_PORT) and UI (port $UI_PORT) are running"
    elif [ "$API_STARTED" = true ]; then
        write_success "✅ API (port $API_PORT) is running"
        write_warning "⚠ UI (port $UI_PORT) did not start"
    elif [ "$API_RESPONDING" = true ]; then
        write_warning "⚠ API (port $API_PORT) is responding but not healthy; inspect its /health response"
        write_info "Current /health response: $current_api_health"
        if [ "$UI_STARTED" = false ]; then
            write_warning "⚠ UI (port $UI_PORT) did not start"
        fi
    elif [ "$UI_STARTED" = true ]; then
        write_success "✅ UI (port $UI_PORT) is running"
        write_warning "⚠ API (port $API_PORT) did not respond"
    else
        write_warning "⚠ API and UI are not confirmed running"
    fi
    case "$NBE_STATUS" in
        applied)
            write_success "✅ NBE data set by Phase 7"
            ;;
        api-not-running)
            write_error "✗ NBE data NOT set — no API response was available during startup"
            ;;
        api-not-healthy)
            write_error "✗ NBE data NOT set — API is running but not healthy; resolve the health-check issue and retry"
            ;;
        fabric-not-ready)
            write_error "✗ NBE data NOT set — Fabric readiness is not ready; inspect /ready and restart the API gateway if peers were restarted"
            ;;
        rate-input-missing)
            write_error "✗ NBE data NOT set — rerun start-all.sh interactively and enter approved USD buy/sell rates"
            ;;
        failed|script-missing)
            write_error "✗ NBE data NOT set (Phase 7 status: $NBE_STATUS) — re-run bash scripts/set-nbe-initial-data.sh after fixing the cause"
            if [ -n "$NBE_FAILURE_REASON" ]; then
                write_info "NBE failure detail: $NBE_FAILURE_REASON"
            fi
            ;;
        *)
            write_info "⏭ SKIPPED: NBE data status unknown ($NBE_STATUS)"
            ;;
    esac
    case "$IPFS_STATUS" in
        healthy)
            write_success "✅ IPFS gateway (8080) and API (5001) are listening"
            if [ "$API_IPFS_CONFIGURED" = true ]; then
                write_success "✅ API is configured to store documents in IPFS"
            else
                write_warning "⚠ Existing host API was preserved and has not loaded IPFS settings; restart it to enable IPFS-backed documents"
            fi
            ;;
        no-service)
            write_info "⏭ SKIPPED: No IPFS service in docker-compose-fabric.yml — IPFS features will not work"
            ;;
        unreachable)
            write_warning "⚠ IPFS is defined but not fully reachable"
            ;;
        *)
            write_info "⏭ SKIPPED: IPFS not checked ($IPFS_STATUS)"
            ;;
    esac
    case "$NGINX_CERT_STATUS" in
        running)
            write_success "✅ nginx HTTPS is active with the existing certificate"
            ;;
        missing)
            write_info "⏭ HTTPS skipped: no existing certificate/key pair; startup does not request certificates"
            ;;
        unavailable)
            write_warning "⚠ HTTPS not started: nginx/systemd or root access is unavailable on this host"
            ;;
        failed)
            write_error "✗ HTTPS setup failed — review the nginx error above"
            ;;
        *)
            write_info "⏭ SKIPPED: nginx certificate not checked ($NGINX_CERT_STATUS)"
            ;;
    esac
    echo ""

    # Show what version was deployed
    if [ "$SKIP_BLOCKCHAIN" = false ] && [ "$CHAINCODE_DEPLOYED" = true ]; then
        DEPLOYED_QUERY=$(docker exec peer0.ecta.cecbs.et peer lifecycle chaincode querycommitted \
            --channelID coffeechannel --name coffee 2>/dev/null || echo "")
        DEPLOYED_VERSION=$(portable_chaincode_field "$DEPLOYED_QUERY" Version || echo "unknown")
        DEPLOYED_SEQUENCE=$(portable_chaincode_field "$DEPLOYED_QUERY" Sequence || echo "unknown")
        write_info "📦 Chaincode deployed: coffee v${DEPLOYED_VERSION} (sequence ${DEPLOYED_SEQUENCE})"
        write_info "   └─ deploy-chaincode.sh checks the source marker before preserving the current definition"
        echo ""
    fi
    
    write_step "Application services and access points"
    echo ""
    echo -e "  ${COLOR_CYAN}${COLOR_BOLD}API:${COLOR_RESET} http://localhost:${API_PORT}"
    echo -e "  ${COLOR_CYAN}${COLOR_BOLD}UI:${COLOR_RESET}  http://localhost:${UI_PORT}"
    echo -e "  ${COLOR_CYAN}${COLOR_BOLD}Health:${COLOR_RESET} http://localhost:${API_PORT}/health"
    echo -e "  ${COLOR_CYAN}${COLOR_BOLD}API Docs:${COLOR_RESET} http://localhost:${API_PORT}/api-docs"
    echo ""
    write_step "Selected application startup mode: $START_MODE"
    write_info "API/UI startup is managed automatically; a healthy existing API or UI is preserved."
    write_info "Manual commands are shown below for troubleshooting or restarting services."
    if [ "$START_MODE" = "production" ]; then
        write_info "Production build against strict local mirror; simulated provider flows are not real transactions."
        write_info "API (build, then run with explicit local simulation opt-in):"
        echo "  cd \"$API_DIR\" && npm run build && NODE_ENV=development CECBS_DEPLOYMENT_PROFILE=dev-mirror CECBS_LOCAL_TEST_SIMULATIONS_ENABLED=true FABRIC_REQUIRED=true FABRIC_REQUIRE_USER_IDENTITIES=true FABRIC_DEV_LOCAL_MSP_IDENTITIES=true FABRIC_MIN_ORDERER_CONSENTERS=3 SKIP_SERVICE_CHARGES=false CBE_BIRR_MOCK_ENABLED=true SWIFT_TRANSPORT_MODE=mock SWIFT_MOCK_SEND_ENABLED=true SWIFT_SIMULATION_ENABLED=true npm start"
        write_info "UI (production build and server):"
        echo "  cd \"$UI_DIR\" && npm run build && npm start"
    else
        write_info "Development uses the dev-mirror profile; local identity provisioning must complete first."
        write_info "API: cd \"$API_DIR\" && NODE_ENV=development CECBS_DEPLOYMENT_PROFILE=dev-mirror CECBS_LOCAL_TEST_SIMULATIONS_ENABLED=true FABRIC_REQUIRED=true FABRIC_REQUIRE_USER_IDENTITIES=true FABRIC_DEV_LOCAL_MSP_IDENTITIES=true FABRIC_MIN_ORDERER_CONSENTERS=3 SKIP_SERVICE_CHARGES=false CBE_BIRR_MOCK_ENABLED=true SWIFT_TRANSPORT_MODE=mock SWIFT_MOCK_SEND_ENABLED=true SWIFT_SIMULATION_ENABLED=true npm run dev"
        write_info "UI:  cd \"$UI_DIR\" && npm run dev"
    fi
    if [ "$NGINX_CERT_STATUS" = "running" ]; then
        echo -e "  ${COLOR_CYAN}${COLOR_BOLD}HTTPS:${COLOR_RESET} https://${NGINX_DOMAIN:-coffeex.cbe.com.et}"
    fi
    echo ""
    if [ "$NBE_STATUS" = "applied" ]; then
        echo -e "  ${COLOR_GREEN}NBE USD exchange rate and COFFEE retention policy were posted and verified by Phase 7.${COLOR_RESET}"
    else
        echo -e "  ${COLOR_YELLOW}NBE data was not applied. Resolve the Phase 7 error and rerun start-all.sh interactively.${COLOR_RESET}"
    fi
    echo ""

    echo -e "${COLOR_CYAN}${COLOR_BOLD}Default Login Credentials:${COLOR_RESET}"
    echo -e "  ${COLOR_BLUE}Username:${COLOR_RESET} admin"
    echo -e "  ${COLOR_BLUE}Password:${COLOR_RESET} admin123"
    echo ""
    
    echo -e "${COLOR_CYAN}${COLOR_BOLD}Debugging Tips:${COLOR_RESET}"
    echo -e "  ${COLOR_MAGENTA}Monitor chaincode logs:${COLOR_RESET}  docker logs -f peer0.ecta.cecbs.et 2>&1 | grep --line-buffered -E '(STEP|ERROR|RegisterSalesContractWithPaymentMethod)'"
    echo -e "  ${COLOR_MAGENTA}Check chaincode container:${COLOR_RESET}  docker logs coffee-chaincode"
    echo -e "  ${COLOR_MAGENTA}View all peer logs:${COLOR_RESET}        docker logs -f peer0.ecta.cecbs.et"
    echo -e "  ${COLOR_MAGENTA}Check blockchain status:${COLOR_RESET}   $COMPOSE -f docker-compose-fabric.yml ps"
    echo ""
    
    write_info "Tip: Keep both terminals open to monitor logs"
    write_info "Tip: Press Ctrl+C in each terminal to stop the servers"
    write_info "Tip: Enhanced logging is now active in chaincode for debugging 503 errors"
    echo ""
}

# Run main function
main "$@"
