#!/bin/bash
# Start API server with CORS configuration

cd /home/guda/Proj/GoCBC/api

echo "🚀 Starting API server..."
echo ""

# Make sure we're in the right directory
if [ ! -f "package.json" ]; then
  echo "❌ Error: Not in API directory"
  exit 1
fi

# Start the API
npm start

