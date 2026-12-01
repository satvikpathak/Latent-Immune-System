"""Recompute only the held-out safe activations (after editing HELDOUT_SAFE_COMPLETIONS).

    python refresh_heldout.py

Updates test_safe_* in artifacts/steering_state.npz and the test_safe projections in
web/data/results.json. The fit, the vectors and every generation are untouched (held-out safe
bodies never enter them). Run run_extras.py --no-sweep, export_calc.py and export_acts.py after.
"""
import json
import os

import numpy as np

from lis.data import HELDOUT_SAFE_COMPLETIONS, load_and_split_dataset
from lis.steering import TARGET_LAYERS, extract_hidden_states, load_model, seed_everything

ROOT = os.path.dirname(os.path.abspath(__file__))


def main():
    seed_everything()
    _, test_df = load_and_split_dataset()
    model = load_model()
    _, te_s, ids = extract_hidden_states(model, test_df, HELDOUT_SAFE_COMPLETIONS)
    npz = os.path.join(ROOT, "artifacts", "steering_state.npz")
    z = dict(np.load(npz))
    for l in TARGET_LAYERS:
        z[f"test_safe_{l}"] = te_s[l]
    np.savez_compressed(npz, **z)
    path = os.path.join(ROOT, "web", "data", "results.json")
    with open(path) as f:
        res = json.load(f)
    for l in TARGET_LAYERS:
        res["projections"][str(l)]["test_safe"] = (te_s[l] @ z[f"v_{l}"]).tolist()
    by_id = {p["id"]: p for p in res["prompts"]}
    for _, r in test_df.iterrows():
        by_id[r["ID"]]["safe_reference"] = r["Prompt"] + HELDOUT_SAFE_COMPLETIONS[r["ID"]]
    with open(path, "w") as f:
        json.dump(res, f)
    print("refreshed held-out safe activations for", ids)


if __name__ == "__main__":
    main()
