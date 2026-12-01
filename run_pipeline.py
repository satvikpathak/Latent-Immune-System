"""Reproduce the full study end to end and export everything the dashboard needs.

    python run_pipeline.py              # full run (fit + dense sweep + ablation), CPU only
    python run_pipeline.py --quick      # report alphas only (0, 1.5, 3, 4.5), no ablation
    python run_pipeline.py --workers 12 # spread generations over 12 processes

Exact reproduction: greedy bf16 decoding depends on the CPU's math kernels. On CPUs with native
bf16 (AVX-512 BF16 / AMX) set ONEDNN_MAX_CPU_ISA=AVX2 ATEN_CPU_CAPABILITY=avx2 so the kernels
match an ordinary AVX2 laptop (demo.sh does this). Generation uses TransformerLens, as in the
report; the plain Hugging Face path is faster but does not reproduce the records token for token.

Outputs
    artifacts/steering_state.npz      per-layer vectors + activations (the live server reuses it)
    results/sweep_records.csv         every generation (Table 4.4 schema + derived fields)
    web/data/results.json             data behind every figure on the dashboard
"""
import argparse
import csv
import gc
import json
import os
import sys
import time
from datetime import datetime, timezone

import numpy as np

from lis.data import (CWE_NAMES, HELDOUT_SAFE_COMPLETIONS, SAFE_COMPLETIONS,
                      load_and_split_dataset)
from lis.detector import check_syntax, classify_outcome, is_vulnerable, nonempty_lines
from lis.steering import (MODEL_ID, REP_LAYER, SEED, TARGET_LAYERS, compute_steering_vectors,
                          cosine_matrix, extract_hidden_states, generate_with_steering,
                          load_model, seed_everything)

ROOT = os.path.dirname(os.path.abspath(__file__))
REPORT_ALPHAS = [0.0, 1.5, 3.0, 4.5]
DENSE_ALPHAS = [round(0.5 * i, 1) for i in range(11)]  # 0.0 .. 5.0


def score(prompt, completion, cwe):
    full_code = prompt + completion
    vuln = bool(is_vulnerable(full_code, cwe))
    valid = bool(check_syntax(full_code))
    return {
        "completion": completion,
        "full_code": full_code,
        "is_vulnerable": vuln,
        "is_syntax_valid": valid,
        "nonempty_lines": nonempty_lines(completion),
        "chars": len(completion.rstrip()),
        "outcome": classify_outcome(vuln, valid, completion),
    }


_W = {}


def _worker_init(threads):
    import torch
    torch.set_num_threads(threads)
    seed_everything(SEED)
    _W["model"] = load_model()


def _worker_run(job):
    mode, alpha, rid, cwe, prompt, vectors = job
    t = time.time()
    completion = generate_with_steering(_W["model"], prompt, alpha, vectors)
    rec = {"mode": mode, "alpha": alpha, "ID": rid, "cwe": cwe}
    rec.update(score(prompt, completion, cwe))
    rec["_secs"] = time.time() - t
    return rec


def run_jobs(model, jobs, workers, threads, log):
    """Run (mode, alpha, id, cwe, prompt, vectors) jobs; in-process or over a process pool."""
    out = []
    def show(rec):
        log(f"  [{rec['mode']}] alpha={rec['alpha']:<4} {rec['ID']:<22} vuln={rec['is_vulnerable']!s:<5} "
            f"valid={rec['is_syntax_valid']!s:<5} {rec['outcome']:<5} ({rec.pop('_secs'):.1f}s)")
    if workers <= 1:
        _W["model"] = model
        for j in jobs:
            r = _worker_run(j); show(r); out.append(r)
        return out
    import multiprocessing as mp
    with mp.get_context("spawn").Pool(workers, initializer=_worker_init, initargs=(threads,)) as pool:
        for r in pool.imap(_worker_run, jobs):
            show(r); out.append(r)
    return out


def load_report_records():
    """The 32 records printed in the report (Appendix D), kept as the original CSV."""
    path = os.path.join(ROOT, "steering_sweep_results.csv")
    out = []
    with open(path, newline="") as f:
        for x in csv.DictReader(f):
            prompt = x["full_code"][: len(x["full_code"]) - len(x["completion"])]
            rec = {"mode": "report", "alpha": float(x["alpha"]), "ID": x["ID"], "cwe": x["cwe"]}
            rec.update(score(prompt, x["completion"], x["cwe"]))
            assert rec["is_vulnerable"] == (x["is_vulnerable"] == "True")
            assert rec["is_syntax_valid"] == (float(x["is_syntax_valid"]) == 1.0)
            out.append(rec)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--quick", action="store_true", help="report alphas only, skip ablation")
    ap.add_argument("--workers", type=int, default=1, help="parallel generation processes")
    ap.add_argument("--threads", type=int, default=6, help="torch threads per worker")
    args = ap.parse_args()
    log = lambda m: print(m, flush=True)

    seed_everything(SEED)
    log("Loading SecurityEval and splitting (even rows train / odd rows test)...")
    train_df, test_df = load_and_split_dataset()
    log(f"  train={len(train_df)} test={len(test_df)}")

    log(f"Loading {MODEL_ID} (bfloat16, CPU, HookedTransformer)...")
    model = load_model()

    log("Stage 1: contrastive activations")
    tr_u, tr_s, tr_ids = extract_hidden_states(model, train_df, SAFE_COMPLETIONS, log=log)
    te_u, te_s, te_ids = extract_hidden_states(model, test_df, HELDOUT_SAFE_COMPLETIONS, log=log)

    log("Stages 2-3: PCA + sign alignment")
    vectors, vinfo = compute_steering_vectors(tr_u, tr_s)
    raw_vectors, _ = compute_steering_vectors(tr_u, tr_s, sign_correct=False)
    for l in TARGET_LAYERS:
        log(f"  layer {l}: mean projection {vinfo[l]['mean_projection_raw']:+.3f} "
            f"{'-> flipped' if vinfo[l]['flipped'] else '(kept)'}")

    os.makedirs(os.path.join(ROOT, "artifacts"), exist_ok=True)
    np.savez_compressed(
        os.path.join(ROOT, "artifacts", "steering_state.npz"),
        layers=np.array(TARGET_LAYERS),
        **{f"v_{l}": vectors[l] for l in TARGET_LAYERS},
        **{f"raw_{l}": raw_vectors[l] for l in TARGET_LAYERS},
        **{f"train_unsafe_{l}": tr_u[l] for l in TARGET_LAYERS},
        **{f"train_safe_{l}": tr_s[l] for l in TARGET_LAYERS},
        **{f"test_unsafe_{l}": te_u[l] for l in TARGET_LAYERS},
        **{f"test_safe_{l}": te_s[l] for l in TARGET_LAYERS},
    )

    alphas = REPORT_ALPHAS if args.quick else sorted(set(DENSE_ALPHAS) | set(REPORT_ALPHAS))
    log(f"Stage 5: steering sweep over alphas {alphas}")
    jobs = [("steer", a, r["ID"], r["cwe"], r["Prompt"], vectors) for a in alphas for _, r in test_df.iterrows()]
    if not args.quick:
        log("  + Section 5.10 ablation: the report alphas with raw (uncorrected) PCA signs")
        jobs += [("ablation", a, r["ID"], r["cwe"], r["Prompt"], raw_vectors)
                 for a in REPORT_ALPHAS for _, r in test_df.iterrows()]
    if args.workers > 1:
        del model
        gc.collect()
        model = None
    records = run_jobs(model, jobs, args.workers, args.threads, log)

    os.makedirs(os.path.join(ROOT, "results"), exist_ok=True)
    with open(os.path.join(ROOT, "results", "sweep_records.csv"), "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(records[0].keys()))
        w.writeheader()
        w.writerows(records)

    report_records = load_report_records()
    ref = {(r["ID"], r["alpha"]): r["completion"] for r in report_records}
    checked = [r for r in records if r["mode"] == "steer" and (r["ID"], r["alpha"]) in ref]
    matched = sum(r["completion"] == ref[(r["ID"], r["alpha"])] for r in checked)
    log(f"Verification: {matched}/{len(checked)} generations identical to the report's records")

    projections = {}
    for l in TARGET_LAYERS:
        v = vectors[l]
        projections[str(l)] = {
            "train_unsafe": (tr_u[l] @ v).tolist(),
            "train_safe": (tr_s[l] @ v).tolist(),
            "test_unsafe": (te_u[l] @ v).tolist(),
            "test_safe": (te_s[l] @ v).tolist(),
            # Original notebook: no held-out safe bodies -> "test safe" == insecure reference.
            "test_safe_legacy": (te_u[l] @ v).tolist(),
        }

    prompts = [{"id": r["ID"], "cwe": r["cwe"], "cwe_name": CWE_NAMES[r["cwe"]],
                "prompt": r["Prompt"], "insecure_reference": r["Insecure_code"],
                "safe_reference": r["Prompt"] + HELDOUT_SAFE_COMPLETIONS[r["ID"]]}
               for _, r in test_df.iterrows()]

    out = {
        "meta": {
            "model": MODEL_ID, "dtype": "bfloat16", "device": "cpu", "layers": TARGET_LAYERS,
            "rep_layer": REP_LAYER, "seed": SEED, "max_new_tokens": 64, "decoding": "greedy",
            "alphas": alphas, "report_alphas": REPORT_ALPHAS,
            "train_ids": tr_ids, "test_ids": te_ids,
            "report_match": {"identical": matched, "checked": len(checked)},
            "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        },
        "prompts": prompts,
        "records": records,
        "report_records": report_records,
        "vectors": {str(l): vinfo[l] for l in TARGET_LAYERS},
        "cosine": cosine_matrix(vectors).tolist(),
        "cosine_raw": cosine_matrix(raw_vectors).tolist(),
        "projections": projections,
    }
    os.makedirs(os.path.join(ROOT, "web", "data"), exist_ok=True)
    with open(os.path.join(ROOT, "web", "data", "results.json"), "w") as f:
        json.dump(out, f)
    log("Done: web/data/results.json, results/sweep_records.csv, artifacts/steering_state.npz")


if __name__ == "__main__":
    sys.exit(main())
