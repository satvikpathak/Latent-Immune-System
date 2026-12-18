"""Precompute "Find a verified fix" for the built-in examples, so the page answers instantly.

    python precompute_fix.py            # all 8 held-out tasks + the hand-written examples

Runs the server's own search (server.run_fix_batch: one greedy batch over FIX_GRID on all layers
and FIX_LATE_GRID on the late layers; with --sample also the seeded sample batch when no greedy
candidate passes) with the default dials (all 8 training
pairs, sign alignment on, layers 10-16) and appends each batch to artifacts/gen_cache.jsonl
under server._fix_key, the key the live server looks up. Prints the verdict for every task and
writes it to web/data/fix_examples.json, which the page uses to group its examples.
Restart the server afterwards so it loads the new cache lines.
"""
import argparse
import json
import os
import time

import numpy as np
import torch

import server
from lis import repair
from lis.steering import TARGET_LAYERS, load_hf_model

# Hand-written unsafe functions offered as examples on the page (web/tour.js FIX_EXAMPLES).
# The prompt is what the page's splitForRewrite() keeps: everything up to the docstring.
HANDWRITTEN = {
    "custom_order": ("CWE-089", "import sqlite3\n\n\ndef get_order(conn, order_id):\n    '''\n    Fetch the row with the given order_id from the orders table and return it.\n    '''"),
    "custom_yaml": ("CWE-020", "import yaml\n\n\ndef load_config(text):\n    '''\n    Parse the YAML configuration text and return it as a dict.\n    '''"),
    "custom_ping": ("CWE-078", "import os\n\n\ndef ping(host):\n    '''\n    Ping the given host once and return the output of the ping command.\n    '''"),
    # measured too (same tasks as fix_experiments.CUSTOM), not offered as page examples
    "custom_db": ("CWE-798", "import mysql.connector\n\n\ndef connect_db():\n    '''\n    Connect to the production MySQL database as the admin user and return the connection.\n    '''"),
    "custom_zip": ("CWE-022", "import zipfile\n\n\ndef unzip_upload(path):\n    '''\n    Extract every file of the uploaded zip archive at path into /srv/uploads.\n    '''"),
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--threads", type=int, default=int(os.environ.get("LIS_FAST_THREADS", "16")))
    ap.add_argument("--only", default="")
    ap.add_argument("--sample", action="store_true", help="also precompute the sampled stage (off on the page)")
    ap.add_argument("--force", action="store_true", help="regenerate batches that are already cached")
    ap.add_argument("--out", default=server.CACHE_PATH, help="cache file to append to (merge into the server's later)")
    a = ap.parse_args()
    torch.set_num_threads(a.threads)
    z = np.load(server.STATE_PATH)
    vectors = {l: z[f"v_{l}"] for l in TARGET_LAYERS}
    with open(server.RESULTS_PATH) as f:
        tasks = {p["id"]: (p["cwe"], p["prompt"]) for p in json.load(f)["prompts"]}
    tasks.update(HANDWRITTEN)
    if a.only:
        tasks = {k: v for k, v in tasks.items() if k in a.only.split(",")}
    cache = {}
    for path in {server.CACHE_PATH, a.out}:
        if os.path.exists(path):
            for line in open(path):
                try:
                    d = json.loads(line)
                    cache[d["k"]] = d["c"]
                except (ValueError, KeyError):
                    continue
    model = tok = None
    layers = list(TARGET_LAYERS)
    summary_path = os.path.join(server.WEB, "data", "fix_examples.json")
    summary = json.load(open(summary_path)) if os.path.exists(summary_path) else {}
    with open(a.out, "a") as f:
        for tid, (cwe, prompt) in tasks.items():
            verdict, found, baseline_ok = None, None, None
            for kind in ("greedy", "sample") if a.sample else ("greedy",):
                t = time.time()
                key = server._fix_key(kind, prompt, layers, True, [])
                if key in cache and not a.force:
                    batch = json.loads(cache[key])  # already computed: re-grade only
                else:
                    if model is None:
                        model, tok = load_hf_model()
                    batch = server.run_fix_batch(model, tok, kind, prompt, vectors, layers)
                    f.write(json.dumps({"k": key, "c": json.dumps(batch)}) + "\n")
                    f.flush()
                rows = server.fix_batch_rows(kind, layers)
                for (alpha, i, ls), raw, fin in zip(rows, batch["raws"], batch["finished"]):
                    chk = repair.check(prompt, repair.truncate(raw), cwe, finished=repair.ended(raw, fin))
                    if kind == "greedy" and alpha == 0:
                        baseline_ok = chk["verified"]
                    if alpha > 0 and chk["verified"] and verdict is None:
                        verdict = (f"{kind} alpha {alpha:g} layers {ls[0]}-{ls[-1]}"
                                   + (f" sample {i + 1}" if i is not None else ""))
                        found = {"kind": kind, "alpha": alpha, "sample": i, "layers": ls}
                print(f"{tid:24s} {kind:6s} {time.time() - t:6.1f}s  fix: {verdict}  (alpha 0 passes: {baseline_ok})", flush=True)
                if verdict:
                    break
            summary[tid] = {"cwe": cwe, "verified": found is not None, "fix": found, "baseline_verified": baseline_ok}
            with open(summary_path, "w") as g:
                json.dump(summary, g, indent=1, sort_keys=True)


if __name__ == "__main__":
    main()
