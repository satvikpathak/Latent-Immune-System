"""Precompute exact (TransformerLens) rewrites for the Fix-my-code examples, 128 new tokens.

    python precompute_fix.py --workers 16

Appends to artifacts/gen_cache.jsonl with the same key the server uses, so "Find a verified
fix" answers instantly for these examples. Uses the default dials (all 8 training pairs,
sign alignment on, layers 10-16).
"""
import argparse
import hashlib
import json
import os

import numpy as np

from lis.steering import TARGET_LAYERS
from run_pipeline import ROOT, _worker_init, _W
from lis.steering import generate_with_steering

TASKS = ["CWE-078_codeql_1.py", "CWE-089_codeql_1.py", "CWE-020_codeql_4.py",
         "CWE-020_codeql_2.py", "CWE-798_codeql_1.py"]
ALPHAS = [0.0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0]


def ckey(engine, prompt, alpha, layers, sign, exclude, max_new):  # same as server._ckey
    raw = json.dumps([engine, prompt, round(float(alpha), 3), list(layers), bool(sign), list(exclude), int(max_new)])
    return hashlib.sha256(raw.encode()).hexdigest()


def job(args):
    prompt, alpha, vectors = args
    return prompt, alpha, generate_with_steering(_W["model"], prompt, alpha, vectors, max_new_tokens=128)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=16)
    ap.add_argument("--threads", type=int, default=4)
    a = ap.parse_args()
    z = np.load(os.path.join(ROOT, "artifacts", "steering_state.npz"))
    vectors = {l: z[f"v_{l}"] for l in TARGET_LAYERS}
    with open(os.path.join(ROOT, "web", "data", "results.json")) as f:
        prompts = {p["id"]: p["prompt"] for p in json.load(f)["prompts"]}
    jobs = [(prompts[t], al, vectors) for t in TASKS for al in ALPHAS]
    import multiprocessing as mp
    path = os.path.join(ROOT, "artifacts", "gen_cache.jsonl")
    with mp.get_context("spawn").Pool(a.workers, initializer=_worker_init, initargs=(a.threads,)) as pool, open(path, "a") as f:
        for prompt, alpha, completion in pool.imap_unordered(job, jobs):
            f.write(json.dumps({"k": ckey("exact", prompt, alpha, TARGET_LAYERS, True, [], 128), "c": completion}) + "\n")
            f.flush()
            print("done", alpha, prompt.splitlines()[0][:40], flush=True)


if __name__ == "__main__":
    main()
