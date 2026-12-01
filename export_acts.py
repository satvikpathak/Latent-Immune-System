"""Export the activations the page needs to recompute PCA in the browser.

    python export_acts.py

Writes web/data/acts.json: for each steered layer, the 8 training difference vectors
D = h_unsafe - h_safe and the held-out unsafe / safe activations, rounded to 3 decimals.
The browser redoes stages 2-3 (PCA + sign alignment) on these when the viewer drops
training pairs or turns the sign test off.
"""
import json
import os

import numpy as np

from lis.steering import TARGET_LAYERS

ROOT = os.path.dirname(os.path.abspath(__file__))


def r3(a):
    return np.round(a.astype(np.float64), 3).tolist()


def main():
    z = np.load(os.path.join(ROOT, "artifacts", "steering_state.npz"))
    out = {"layers": TARGET_LAYERS, "data": {}}
    for l in TARGET_LAYERS:
        out["data"][str(l)] = {
            "D": r3(z[f"train_unsafe_{l}"] - z[f"train_safe_{l}"]),
            "train_unsafe": r3(z[f"train_unsafe_{l}"]),
            "train_safe": r3(z[f"train_safe_{l}"]),
            "test_unsafe": r3(z[f"test_unsafe_{l}"]),
            "test_safe": r3(z[f"test_safe_{l}"]),
        }
    path = os.path.join(ROOT, "web", "data", "acts.json")
    with open(path, "w") as f:
        json.dump(out, f, separators=(",", ":"))
    print(path, round(os.path.getsize(path) / 1e6, 2), "MB")


if __name__ == "__main__":
    main()
