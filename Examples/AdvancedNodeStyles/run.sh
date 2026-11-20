#!/usr/bin/env bash
# Run the AdvancedNodeStyles demo (a standalone app that depends on the parent repo's graph-nexus package).
#   ./run.sh         serve this folder and open the demo in the browser
#   ./run.sh test    serve, run the browser interaction spec, then stop
set -euo pipefail

cd "$(dirname "$0")"
PORT="${PORT:-5052}"
URL="http://localhost:$PORT/"

[ -d node_modules ] || npm install

# serve silently moves to another port when this one is taken, so refuse instead of testing the wrong server.
if curl -s -o /dev/null "$URL"; then
  echo "port $PORT is already in use; stop that server or run: PORT=5072 $0 ${1:-}"; exit 1
fi

npx serve . --symlinks --no-port-switching -l "$PORT" >/tmp/graph-nexus-advancednodestyles.log 2>&1 &
SERVER=$!
trap 'kill $SERVER 2>/dev/null || true' EXIT

# Wait until the server answers (up to ~15s).
for _ in $(seq 1 30); do
  curl -sf -o /dev/null "$URL" && break
  sleep 0.5
done
curl -sf -o /dev/null "$URL" || { echo "server did not start, see /tmp/graph-nexus-advancednodestyles.log"; exit 1; }

if [ "${1:-}" = "test" ]; then
  npx playwright install chromium >/dev/null
  BASE_URL="http://localhost:$PORT" npm test >/dev/null && echo "interaction spec: passed"
  exit 0
fi

echo "AdvancedNodeStyles demo: $URL  (Ctrl+C to stop)"
if command -v open >/dev/null; then open "$URL"; elif command -v xdg-open >/dev/null; then xdg-open "$URL"; fi
wait $SERVER
