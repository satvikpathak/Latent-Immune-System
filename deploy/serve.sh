#!/usr/bin/env bash
# Always-on server for a shared host (e.g. a devbox). Restarts the server if it ever exits.
cd "$(dirname "$0")/.."
export ONEDNN_MAX_CPU_ISA=AVX2 ATEN_CPU_CAPABILITY=avx2
export LIS_WORKERS="${LIS_WORKERS:-16}" LIS_THREADS="${LIS_THREADS:-4}" LIS_FAST_THREADS="${LIS_FAST_THREADS:-16}"
# Worker processes outlive a killed server; clear any left over before each start.
# (The [L] keeps pkill from matching its own command line.)
clear_workers() { pkill -f "[L]atent-Immune-System/.venv/bin/python -c from multiprocessing" || true; }
while true; do
  clear_workers; sleep 1
  .venv/bin/python server.py >>server.log 2>&1
  echo "server exited, restarting" >>server.log
  sleep 3
done
