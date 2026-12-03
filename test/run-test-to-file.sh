#!/bin/bash

# Portable repository root (Linux / macOS / Git Bash)
if [ -z "${GO_CBC_ROOT:-}" ]; then
  _gocbc_here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  while [ "$_gocbc_here" != "/" ]; do
    if [ -f "$_gocbc_here/scripts/lib/repo-root.sh" ]; then
      # shellcheck disable=SC1091
      . "$_gocbc_here/scripts/lib/repo-root.sh"
      break
    fi
    _gocbc_here="$(dirname "$_gocbc_here")"
  done
  [ -n "${GO_CBC_ROOT:-}" ] || { echo "GoCBC: repository root not found" >&2; exit 1; }
fi
OUTPUT_FILE="/tmp/complete-e2e-test-$(date +%s).txt"

echo "Running complete end-to-end workflow test..."
echo "Output will be saved to: $OUTPUT_FILE"
echo ""

cd ${GO_CBC_ROOT}/tests

# Run the test and capture all output
bash complete-end-to-end-workflow-test.sh > "$OUTPUT_FILE" 2>&1

# Show the result
EXIT_CODE=$?
echo ""
echo "Test completed with exit code: $EXIT_CODE"
echo "Output file: $OUTPUT_FILE"
echo ""
echo "=== Test Summary ==="
grep -A 20 "TEST SUMMARY" "$OUTPUT_FILE" || echo "No summary found"
echo ""
echo "=== Pass/Fail Breakdown ==="
grep -E "✓ PASS:|✗ FAIL:" "$OUTPUT_FILE" | head -10
echo "..."
grep -E "✓ PASS:|✗ FAIL:" "$OUTPUT_FILE" | tail -10

