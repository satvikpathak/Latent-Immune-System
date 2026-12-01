"""Novelty experiments on top of run_pipeline.py (needs artifacts/steering_state.npz).

    python run_extras.py --workers 16

1. Estimator head-to-head (report Section 2.5 / 3.7.1 / 7.2): the sign-corrected leading principal
   component (this project) against the Contrastive Activation Addition mean difference, both
   normalised to unit length so the same alpha means the same edit size:
     - cosine between the two directions per layer
     - held-out separation AUC of each direction
     - leave-one-pair-out stability: drop each training pair, refit, cosine to the full fit
     - a real steering sweep with the CAA direction at the report alphas
2. 2D latent map: every activation on (v, next principal axis orthogonal to v), per layer.

Results are merged into web/data/results.json under "extras".
"""
import argparse
import json
import os

import numpy as np
from sklearn.decomposition import PCA

from lis.data import load_and_split_dataset
from lis.steering import TARGET_LAYERS, load_model, seed_everything
from run_pipeline import REPORT_ALPHAS, ROOT, run_jobs


def unit(x):
    return x / np.linalg.norm(x)


def pca_dir(D):
    v = PCA(n_components=1).fit(D).components_[0]
    return -v if np.mean(D @ v) < 0 else v


def mean_dir(D):
    return unit(D.mean(axis=0))


def auc(pos, neg):
    pos, neg = np.asarray(pos), np.asarray(neg)
    return float(((pos[:, None] > neg[None, :]).sum() + 0.5 * (pos[:, None] == neg[None, :]).sum())
                 / (len(pos) * len(neg)))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=1)
    ap.add_argument("--threads", type=int, default=6)
    ap.add_argument("--no-sweep", action="store_true")
    args = ap.parse_args()
    log = lambda m: print(m, flush=True)
    seed_everything()

    z = np.load(os.path.join(ROOT, "artifacts", "steering_state.npz"))
    res_path = os.path.join(ROOT, "web", "data", "results.json")
    with open(res_path) as f:
        res = json.load(f)

    est, latent2d, caa_vectors = {}, {}, {}
    for l in TARGET_LAYERS:
        tu, ts, eu, es = (z[f"{k}_{l}"] for k in ("train_unsafe", "train_safe", "test_unsafe", "test_safe"))
        D = tu - ts
        v = z[f"v_{l}"]
        m = mean_dir(D)
        caa_vectors[l] = m
        loo_p, loo_m = [], []
        for i in range(len(D)):
            Di = np.delete(D, i, axis=0)
            # Both compared by |cosine|: an axis, not an orientation, is what stability measures.
            loo_p.append(float(abs(pca_dir(Di) @ v)))
            loo_m.append(float(abs(mean_dir(Di) @ m)))
        est[str(l)] = {
            "cos_pca_mean": float(v @ m),
            "auc_test_pca": auc(eu @ v, es @ v),
            "auc_test_mean": auc(eu @ m, es @ m),
            "auc_train_pca": auc(tu @ v, ts @ v),
            "auc_train_mean": auc(tu @ m, ts @ m),
            "loo_pca": loo_p,
            "loo_mean": loo_m,
        }
        # 2D map: axis 1 = v; axis 2 = top principal axis of all activations with v projected out.
        X = np.vstack([tu, ts, eu, es])
        Xr = X - np.outer(X @ v, v)
        u = PCA(n_components=1).fit(Xr).components_[0]
        u = unit(u - (u @ v) * v)
        n = len(tu)
        pts = np.column_stack([X @ v, X @ u])
        latent2d[str(l)] = {k: pts[i * n:(i + 1) * n].round(4).tolist()
                            for i, k in enumerate(["train_unsafe", "train_safe", "test_unsafe", "test_safe"])}
        # First-order displacement per unit alpha at layer l: the stream is additive, so the edits
        # -alpha * v_k written at every steered layer k <= l are all present at layer l.
        acc = sum(z[f"v_{k}"] for k in TARGET_LAYERS if k <= l)
        latent2d[str(l)]["shift_per_alpha"] = [float(-(acc @ v)), float(-(acc @ u))]
        log(f"layer {l}: cos(PCA, mean)={v @ m:+.3f}  heldout AUC pca={est[str(l)]['auc_test_pca']:.2f} "
            f"mean={est[str(l)]['auc_test_mean']:.2f}  LOO min pca={min(loo_p):.3f} mean={min(loo_m):.3f}")

    caa_records = []
    if not args.no_sweep:
        _, test_df = load_and_split_dataset()
        jobs = [("caa", a, r["ID"], r["cwe"], r["Prompt"], caa_vectors)
                for a in REPORT_ALPHAS for _, r in test_df.iterrows()]
        model = load_model() if args.workers <= 1 else None
        caa_records = run_jobs(model, jobs, args.workers, args.threads, log)

    res["extras"] = {"estimators": est, "latent2d": latent2d}
    if not args.no_sweep:  # --no-sweep keeps the CAA generations already in results.json
        res["records"] = [r for r in res["records"] if r["mode"] != "caa"] + caa_records
    with open(res_path, "w") as f:
        json.dump(res, f)
    log("Merged extras into web/data/results.json")


if __name__ == "__main__":
    main()
