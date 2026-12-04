#!/bin/bash
echo "Testing API health endpoint..."
curl -s http://localhost:3001/health | head -50 || echo "API not responding"
