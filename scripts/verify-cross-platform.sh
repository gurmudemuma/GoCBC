#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
fail=0
shell_count=0

say() { printf '%s\n' "$*"; }
ok() { say "  OK: $*"; }
bad() { say "  FAIL: $*"; fail=$((fail + 1)); }

say "GoCBC cross-platform checks (host: $(uname -s))"
say ""

source "$ROOT/scripts/lib/portable.sh"
CONTENT_FILE="$(mktemp "${TMPDIR:-/tmp}/gocbc-cross-platform-content.XXXXXX")"
JSON_FILE="$(mktemp "${TMPDIR:-/tmp}/gocbc-cross-platform-json.XXXXXX")"
trap 'rm -f "$CONTENT_FILE" "$JSON_FILE"' EXIT

printf 'abc' > "$CONTENT_FILE"
printf '{"address":"coffee-chaincode:9999","tls_required":false}\n' > "$JSON_FILE"

if [ "$(portable_md5_file "$CONTENT_FILE" | awk '{print $1}')" = "900150983cd24fb0d6963f7d28e17f72" ] &&
   [ "$(printf 'abc' | portable_md5_stream)" = "900150983cd24fb0d6963f7d28e17f72" ]; then
    ok "MD5 helpers match the existing chaincode source-marker format"
else
    bad "portable MD5 helpers returned an unexpected digest"
fi

if [ "$(portable_sha256_file "$CONTENT_FILE" | awk '{print $1}')" = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" ]; then
    ok "SHA-256 helper supports the host implementation"
else
    bad "portable SHA-256 helper returned an unexpected digest"
fi

if [ "$(portable_json_field "$JSON_FILE" address)" = "coffee-chaincode:9999" ] &&
   [ "$(portable_json_field_from_text "$(cat "$JSON_FILE")" tls_required)" = "false" ]; then
    ok "JSON fields are read without GNU grep"
else
    bad "portable JSON field extraction failed"
fi

package_id="coffee_1.2:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
if [ "$(portable_chaincode_field 'Version: 1.2, Sequence: 7' Version)" = "1.2" ] &&
   [ "$(portable_chaincode_field 'Version: 1.2, Sequence: 7' Sequence)" = "7" ] &&
   [ "$(portable_labeled_package_id "Installed: $package_id" coffee_1.2)" = "$package_id" ] &&
   [ "$(portable_package_version "$package_id")" = "1.2" ]; then
    ok "chaincode versions and package IDs are parsed portably"
else
    bad "portable chaincode output parsing failed"
fi

printf 'KEY=old\n' > "$CONTENT_FILE"
if portable_sed_in_place 's/^KEY=.*/KEY=new/' "$CONTENT_FILE" &&
   [ "$(cat "$CONTENT_FILE")" = "KEY=new" ]; then
    ok "portable in-place edits work with BSD/GNU sed"
else
    bad "portable in-place edit failed"
fi

if [ "$(portable_run_timeout 3 node -e 'process.stdout.write("ok")')" = "ok" ]; then
    ok "portable command timeout runs successful commands"
else
    bad "portable command timeout failed a successful command"
fi

if [ "$(date -d '+2 days' -I)" = "$(portable_date_after_days 2)" ]; then
    ok "GNU-style date offsets are available on BSD hosts"
else
    bad "portable date offset conversion failed"
fi

if portable_run_timeout 1 node -e 'setTimeout(() => {}, 5000)' >/dev/null 2>&1; then
    bad "portable command timeout did not stop a long-running command"
else
    timeout_status=$?
    if [ "$timeout_status" -eq 124 ]; then
        ok "portable command timeout stops long-running commands"
    else
        bad "portable command timeout returned status $timeout_status instead of 124"
    fi
fi

root_output="$(node "$ROOT/scripts/run-script.js" scripts/lib/echo-gocbc-root.sh --check-portability 2>/dev/null || true)"
if [ "$root_output" = "$ROOT|$(portable_date_after_days 2)" ]; then
    ok "Node launcher supplies Bash root and portability helpers"
else
    bad "Node launcher did not supply the expected Bash environment (got ${root_output:-empty})"
fi

while IFS= read -r -d '' script; do
    shell_count=$((shell_count + 1))
    if ! bash -n "$ROOT/$script" 2>/dev/null; then
        bad "bash -n failed: $script"
    fi
done < <(git -C "$ROOT" ls-files -z -- '*.sh')
if bash -n "$ROOT/scripts/lib/portable.sh" 2>/dev/null; then
    ok "Bash syntax checked for $shell_count tracked shell scripts"
else
    bad "bash -n failed: scripts/lib/portable.sh"
fi

if node --check "$ROOT/scripts/run-script.js" >/dev/null 2>&1; then
    ok "Node launcher syntax"
else
    bad "Node launcher syntax check failed"
fi

for entrypoint in start-all.sh deploy-chaincode.sh scripts/operations/chaincode.sh start-system.sh \
    fresh-start.sh scripts/deploy-chaincode-complete.sh scripts/upgrade-seq2.sh \
    scripts/continue-workflow-from-existing.sh scripts/maintenance/fix-blockchain.sh \
    scripts/maintenance/fix-blockchain-connectivity.sh scripts/monitoring/status.sh \
    scripts/utility/install.sh scripts/utility/fix-chaincode-connection.sh \
    scripts/validate-data-contract.sh scripts/kill-and-restart-api.sh \
    scripts/investigate-warnings.sh scripts/test-system.sh scripts/complete-lifecycle-test.sh \
    scripts/e2e-portal-test.sh test/scripts/complete-setup-and-test.sh \
    test/scripts/test-system.sh test/scripts/simple-lc-test.sh diagnose-blockchain.sh; do
    if grep -Eq 'grep[[:space:]]+-[^[:space:]]*P|sed[[:space:]]+-i|sort[[:space:]]+-z|xargs[[:space:]]+[^[:space:]]*-r|(^|[[:space:]])(md5sum|sha256sum)([[:space:]]|$)' "$ROOT/$entrypoint"; then
        bad "GNU-only command remains in $entrypoint"
    else
        ok "$entrypoint avoids known GNU-only parsing/editing commands"
    fi
done

say ""
if [ "$fail" -eq 0 ]; then
    say "Cross-platform checks passed. Linux/macOS: node scripts/run-script.js start-all.sh"
    say "Windows: .\\scripts\\run-script.ps1 start-all.sh or scripts\\run-script.bat start-all.sh"
    exit 0
fi
say "$fail check(s) failed."
exit 1
