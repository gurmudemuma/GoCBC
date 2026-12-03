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
echo "=========================================="
echo "  Testing Document Upload & Retrieval"
echo "=========================================="
echo ""

# Check if PostgreSQL is running
PGPASSWORD=root psql -U postgres -h localhost -p 5432 -d gocbc_db -c "\q" 2>/dev/null
if [ $? -ne 0 ]; then
    echo "❌ PostgreSQL is not accessible"
    echo "Please ensure PostgreSQL is running on localhost:5432"
    exit 1
fi

echo "✅ PostgreSQL is accessible"
echo ""

# Run the document check SQL script
echo "Running document diagnostics..."
echo ""

PGPASSWORD=root psql -U postgres -h localhost -p 5432 -d gocbc_db -f ${GO_CBC_ROOT}/scripts/check-documents.sql

echo ""
echo "=========================================="
echo "  Quick Commands"
echo "=========================================="
echo ""
echo "To check documents manually:"
echo "  PGPASSWORD=root psql -U postgres -h localhost -p 5432 -d gocbc_db"
echo ""
echo "Then run:"
echo "  SELECT * FROM documents WHERE entity_type = 'EXPORTER_APPLICATION';"
echo ""
echo "To test API endpoint (replace APP-ID and TOKEN):"
echo "  curl -H \"Authorization: Bearer \$TOKEN\" \\"
echo "    http://localhost:3001/api/v1/documents/entity/EXPORTER_APPLICATION/APP-ID"
echo ""
