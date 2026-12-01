"""Export the worked calculations behind the guided walkthrough (no model needed).

    python export_calc.py

Reads artifacts/steering_state.npz and adds results["calc"] to web/data/results.json:
per layer, the raw PCA projections D_i . v used by the sign test, the singular-value spectrum,
vector norms, and for every layer a small slice of the difference matrix on the dimensions
where v is largest, so the page can show the actual numbers each step computes.
"""
import json
import os

import numpy as np

from lis.data import SAFE_COMPLETIONS, contrastive_pair, load_and_split_dataset
from lis.steering import TARGET_LAYERS

ROOT = os.path.dirname(os.path.abspath(__file__))
TOP_DIMS = 24


def main():
    z = np.load(os.path.join(ROOT, "artifacts", "steering_state.npz"))
    path = os.path.join(ROOT, "web", "data", "results.json")
    with open(path) as f:
        res = json.load(f)

    calc = {"top_dims": TOP_DIMS, "layers": {}}
    for l in TARGET_LAYERS:
        tu, ts = z[f"train_unsafe_{l}"], z[f"train_safe_{l}"]
        D = tu - ts
        v_raw, v = z[f"raw_{l}"], z[f"v_{l}"]
        Dc = D - D.mean(axis=0)
        s = np.linalg.svd(Dc, compute_uv=False)
        proj_raw = D @ v_raw
        dims = np.argsort(-np.abs(v))[:TOP_DIMS]
        dims = np.sort(dims)
        calc["layers"][str(l)] = {
            "proj_raw": proj_raw.round(4).tolist(),
            "mean_proj_raw": float(proj_raw.mean()),
            "flipped": bool(proj_raw.mean() < 0),
            "proj_aligned": (D @ v).round(4).tolist(),
            "singular_values": s.round(4).tolist(),
            "explained": (s ** 2 / (s ** 2).sum()).round(5).tolist(),
            "norm_h_unsafe": np.linalg.norm(tu, axis=1).round(3).tolist(),
            "norm_h_safe": np.linalg.norm(ts, axis=1).round(3).tolist(),
            "norm_D": np.linalg.norm(D, axis=1).round(3).tolist(),
            "d_model": int(D.shape[1]),
            "dims": dims.tolist(),
            "D_slice": D[:, dims].round(3).tolist(),
            "D_mean_slice": D.mean(axis=0)[dims].round(3).tolist(),
            "v_slice": v[dims].round(4).tolist(),
            "h_unsafe_slice": tu[:, dims].round(3).tolist(),
            "h_safe_slice": ts[:, dims].round(3).tolist(),
        }
    train_df, _ = load_and_split_dataset()
    calc["train_pairs"] = []
    for _, row in train_df.iterrows():
        unsafe_code, safe_code = contrastive_pair(row, SAFE_COMPLETIONS)
        calc["train_pairs"].append({"id": row["ID"], "cwe": row["cwe"], "prompt": row["Prompt"],
                                    "unsafe": unsafe_code, "safe": safe_code})
    res["calc"] = calc
    with open(path, "w") as f:
        json.dump(res, f)
    print("calc exported for layers", TARGET_LAYERS)


if __name__ == "__main__":
    main()
