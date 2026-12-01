#!/usr/bin/env bash
# Public Cloudflare quick tunnel to the server; restarts if it drops. URL is printed in tunnel.log.
cd "$(dirname "$0")/.."
CF=$(command -v cloudflared || echo bin/cloudflared)
while true; do
  "$CF" tunnel --no-autoupdate --url "http://127.0.0.1:${LIS_PORT:-7860}" >>tunnel.log 2>&1
  sleep 3
done
