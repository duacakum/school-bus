#!/bin/bash
cd "$(dirname "$0")"
export PATH="$HOME/.local/bin:$PATH"
source .venv/bin/activate
trap 'pkill -f "cloudflared tunnel" 2>/dev/null' EXIT
pkill -f "cloudflared tunnel" 2>/dev/null
pkill -f "uvicorn app.main" 2>/dev/null
sleep 1
URL=""
for attempt in 1 2 3 4; do
  echo "Попытка $attempt: запускаю туннель..."
  rm -f /tmp/tunnel.log
  cloudflared tunnel --url http://localhost:8000 --protocol http2 --edge-ip-version 4 > /tmp/tunnel.log 2>&1 &
  TUN=$!
  CAND=""
  for i in $(seq 1 45); do
    CAND=$(grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' /tmp/tunnel.log | grep -v '^https://api\.' | head -1)
    if [ -n "$CAND" ] && grep -q "Registered tunnel connection" /tmp/tunnel.log; then break; fi
    CAND=""
    sleep 1
  done
  if [ -n "$CAND" ]; then
    HOST=${CAND#https://}
    echo "Туннель подключён, жду, пока адрес появится в DNS..."
    for i in $(seq 1 40); do
      if nslookup "$HOST" 1.1.1.1 2>/dev/null | grep -q "^Name:"; then URL="$CAND"; break 2; fi
      sleep 1
    done
  fi
  echo "Не вышло, пробую заново. Последние строки лога:"
  tail -4 /tmp/tunnel.log
  kill $TUN 2>/dev/null
  sleep 2
done
[ -z "$URL" ] && { echo "Не удалось поднять туннель за 4 попытки. Пришлите скриншот."; exit 1; }
sed -i '' "s#^BASE_URL=.*#BASE_URL=$URL#" .env
echo ""
echo "=== Адрес для родителей: $URL ==="
echo ""
cd backend && python -m uvicorn app.main:app --host 0.0.0.0 --port 8000
