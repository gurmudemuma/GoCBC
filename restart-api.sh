#!/bin/bash
# Quick restart of API server only

echo "🔄 Restarting API Server..."
echo ""

# Find and kill existing API process
echo "▶ Stopping existing API process..."
pkill -f "node.*dist/server.js" || echo "  (No existing process found)"

# Wait a moment
sleep 2

# Start API again
echo ""
echo "▶ Starting API server..."
cd /home/guda/Proj/GoCBC/api

# Build if needed
if [ ! -d "dist" ]; then
  echo "  Building TypeScript..."
  npm run build
fi

# Start in background
nohup npm start > ../api-restart.log 2>&1 &
API_PID=$!

echo "  API started with PID: $API_PID"
echo ""

# Wait for API to be ready
echo "▶ Waiting for API to be ready..."
for i in {1..30}; do
  if curl -s http://localhost:3001/health > /dev/null 2>&1; then
    echo "  ✅ API is ready!"
    echo ""
    echo "🎉 API restarted successfully!"
    echo ""
    echo "  API: http://localhost:3001"
    echo "  Health: http://localhost:3001/health"
    echo "  Logs: tail -f /home/guda/Proj/GoCBC/api-restart.log"
    exit 0
  fi
  echo "  Waiting... ($i/30)"
  sleep 1
done

echo "  ⚠️  API didn't respond within 30 seconds"
echo "  Check logs: tail -f /home/guda/Proj/GoCBC/api-restart.log"
exit 1
