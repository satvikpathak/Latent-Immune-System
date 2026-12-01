#!/usr/bin/env bash
# One-click live demo: starts the model server and a public Cloudflare link.
#   ./demo.sh            -> local server + public https://*.trycloudflare.com link
#   ./demo.sh --local    -> local only (http://127.0.0.1:7860)
set -euo pipefail
cd "$(dirname "$0")"
PORT="${LIS_PORT:-7860}"
PY=.venv/bin/python
# Exactness: use the same bf16 math kernels as an ordinary AVX2 laptop, so greedy decoding
# reproduces the report's recorded generations token for token on any x86 CPU.
export ONEDNN_MAX_CPU_ISA=AVX2 ATEN_CPU_CAPABILITY=avx2
# Exact-engine worker processes (each holds one model copy, ~4 GB RAM).
CORES=$(nproc 2>/dev/null || sysctl -n hw.ncpu)
export LIS_WORKERS="${LIS_WORKERS:-$([ "$CORES" -ge 32 ] && echo 8 || echo 1)}" LIS_THREADS="${LIS_THREADS:-4}"

if [ ! -x "$PY" ]; then
  echo "==> First run: creating .venv and installing dependencies"
  if command -v uv >/dev/null; then
    uv venv -q --python 3.12 .venv
    uv pip install -q --python "$PY" torch --index-url https://download.pytorch.org/whl/cpu
    uv pip install -q --python "$PY" -r requirements.txt
  else
    python3 -m venv .venv
    "$PY" -m pip install -q torch --index-url https://download.pytorch.org/whl/cpu
    "$PY" -m pip install -q -r requirements.txt
  fi
fi

if [ ! -f artifacts/steering_state.npz ] || [ ! -f web/data/results.json ]; then
  echo "==> No fitted vectors yet: running the full pipeline (takes a while on CPU)"
  "$PY" run_pipeline.py --workers "$LIS_WORKERS" --threads "$LIS_THREADS"
  "$PY" run_extras.py --workers "$LIS_WORKERS" --threads "$LIS_THREADS"
fi
if ! grep -q '"calc"' web/data/results.json || [ ! -f web/data/acts.json ]; then
  echo "==> Exporting walkthrough data"
  "$PY" export_calc.py && "$PY" export_acts.py
fi

cleanup() { kill ${SERVER_PID:-} ${TUNNEL_PID:-} 2>/dev/null || true; }
trap cleanup EXIT INT TERM

echo "==> Starting server on http://127.0.0.1:$PORT (model loads in the background)"
LIS_PORT="$PORT" "$PY" server.py >server.log 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 60); do curl -fs "http://127.0.0.1:$PORT/api/health" >/dev/null && break; sleep 1; done

if [ "${1:-}" = "--local" ]; then
  echo "==> Open http://127.0.0.1:$PORT"
  wait $SERVER_PID; exit
fi

CF=$(command -v cloudflared || echo bin/cloudflared)
if [ ! -x "$CF" ]; then
  echo "==> Downloading cloudflared"
  OS=$(uname -s | tr '[:upper:]' '[:lower:]'); ARCH=$(uname -m)
  case "$ARCH" in x86_64) ARCH=amd64;; aarch64|arm64) ARCH=arm64;; esac
  mkdir -p bin
  if [ "$OS" = "darwin" ]; then
    curl -fsSL "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-$ARCH.tgz" | tar -xz -C bin
  else
    curl -fsSL -o bin/cloudflared "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-$ARCH"
  fi
  chmod +x bin/cloudflared; CF=bin/cloudflared
fi

echo "==> Opening a public Cloudflare tunnel"
"$CF" tunnel --no-autoupdate --url "http://127.0.0.1:$PORT" >tunnel.log 2>&1 &
TUNNEL_PID=$!
URL=""
for _ in $(seq 1 40); do
  URL=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' tunnel.log | head -1 || true)
  [ -n "$URL" ] && break; sleep 1
done
echo
echo "  Local:   http://127.0.0.1:$PORT"
echo "  Public:  ${URL:-<see tunnel.log>}"
echo
echo "  Keep this terminal open during the demo. Ctrl+C stops everything."
wait $SERVER_PID
