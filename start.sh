#!/bin/bash
set -e
PORT=${PORT:-3021}
API_PORT=${API_PORT:-3020}

echo "Starting CCTM Web..."
echo "  Frontend: http://0.0.0.0:$PORT"
echo "  Backend:  http://0.0.0.0:$API_PORT"

API_PORT=$API_PORT bun run server/index.ts &
SERVER_PID=$!

bun run preview --port $PORT --host 0.0.0.0

kill $SERVER_PID 2>/dev/null || true
