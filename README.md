# Latent Immune System

**Multi-layer PCA representation engineering for vulnerability mitigation in code language models.**
Summer training project, Satvik Pathak (CO23358), CSE, CCET (Degree Wing), Chandigarh. Supervisor: Dr. R.B. Patel.

The pipeline treats code insecurity as a direction in the residual stream of
`Qwen2.5-Coder-1.5B`, estimates it from the model's own activations, and subtracts it while the
model writes code. No weights change. One coefficient α controls seven layers at once.

## Run the demo

```bash
./demo.sh            # live model + public https://*.trycloudflare.com link
./demo.sh --local    # live model on http://127.0.0.1:7860 only
```

The first run creates `.venv`, installs CPU PyTorch and the rest, and downloads the model (~3 GB).
The fitted vectors and results are already in the repo, so the page opens straight away and the model
loads in the background. The status pill turns to **Live model ready** once it can generate.

For an always-on host (a server or devbox), run `deploy/serve.sh` and `deploy/tunnel.sh` in two
`tmux` sessions; both restart themselves if they exit, and the public URL is printed in `tunnel.log`.

**Recorded version (no install):** the same page with the recorded results is on GitHub Pages:
<https://satvikpathak.github.io/Latent-Immune-System/>. Live generation needs the server; the
"edit and re-score" panel still works there, because it runs the real Python detector in the browser
through Pyodide.

## Presenting it

1. **Landing.** The title sits top-left like a paper's masthead; the figure next to it is the model's own
   activations at layer 13 (safe vs unsafe, training vs held-out) on the insecurity axis *v*. Drag α and the
   held-out unsafe programs move by -α·v (direct additions, a schematic). Below it, the key results strip.
2. **The story, in chapters.** 01 the problem (one held-out task at α 0 and at its first genuine repair,
   both from the report's record), 02 the idea (the residual stream with the push on layers 10-16, following
   the same dial), 03 the method (the walkthrough below), 04 the test bench (the 8 tasks on a ring), 05 the
   results (the sweep, the three regimes, the sign-alignment ablation, PCA vs mean difference, the price),
   06 the lab.
3. **Guided walkthrough (10 steps, Back / Next or the arrow keys).** One idea per step, each with the
   real numbers from this run:
   problem → contrastive extraction (activation vectors of a real pair) → PCA (the actual difference
   matrix and its spectrum) → sign alignment (every D_i·v, the mean and the flip, per layer) →
   multi-layer steering (the cumulative push per layer) → evaluation (recorded or live generation with
   the detector trace) → fix my code → results (the alignment tax) → what is new.
4. **The full lab** (opens on demand, or straight from a link such as `#inspector`): every figure and table from Chapters 5-6, the live model
   controls, PCA vs mean difference, the 2D latent map, the cosine heatmap and the ablation.

| Report | Where |
|---|---|
| Algorithm 1, Ch. 3 | Walkthrough steps 2-5 |
| Table 5.1, Fig. 5.1 / 5.2 | Walkthrough step 7, lab: alignment tax + sweep table |
| Fig. 5.3 | Regime label on the α slider |
| Table 5.3, Fig. 5.4 | Lab: vulnerable generations by CWE |
| Tables 5.4-5.7, Fig. 5.5, Table 6.1 | Lab: per-prompt outcome matrix (click a cell to read the code) |
| Ch. 6 | Walkthrough step 6, lab: code inspector |
| Table 5.8, Fig. 5.6 | Lab: content collapse |
| Fig. 5.7 / 5.8 | Lab: projection strip plot, KDE, 2D latent map |
| Table 5.9, Fig. 5.9 | Lab: cosine heatmap |
| Section 5.10 | Walkthrough step 8, lab: sign-alignment ablation, run for real |

**Live controls:** α, which layers to steer, sign alignment on or off, engine (*Exact* =
TransformerLens as in the report; *Fast* = the same hooks on plain Hugging Face, seconds instead of a
minute but not token-identical), one prompt, a full live sweep, or your own prompt.

**Data sources:** *Report record* (the 32 generations printed in Appendix D, the default),
*Fresh reproduction* (a rerun, α from 0 to 5 in steps of 0.5) and *Live sweep*.

## Reproduce from scratch

```bash
export ONEDNN_MAX_CPU_ISA=AVX2 ATEN_CPU_CAPABILITY=avx2   # same bf16 kernels as an AVX2 laptop
.venv/bin/python run_pipeline.py --workers 16 --threads 4  # fit + dense sweep + ablation
.venv/bin/python run_extras.py --workers 16 --threads 4    # PCA vs mean difference, 2D map
.venv/bin/python export_calc.py                            # numbers for the walkthrough
```

How close the rerun is: the fit gives the same sign flips as the report's machine (layers 10, 13, 15),
the α = 0 baseline matches outcome for outcome, and 23 of the 32 generations at the report's α values
are token-identical. The rest differ through bf16 rounding and library versions; that moves one
prompt at α = 1.5 (5/8 vulnerable vs 4/8) and one at α = 3.0 (0/8 vs 1/8). Same trend, same regimes.

## New experiments (not in the report)

- **Sign-alignment ablation, measured.** With the raw PCA signs the vulnerability rate stays at 6/8 at
  every α: the method does nothing without the projection test.
- **PCA vs mean difference (CAA).** Both directions unit length, same layers, same α. The mean
  difference separates held-out activations slightly better and is slightly more stable when a
  training pair is dropped, but as a steering direction the principal component is far stronger:
  0/8 vulnerable at α = 3.0 against 6/8 for the mean.

## Find a verified fix (Fix my code, not in the report)

Still activation steering only, with verification at inference time; no weights change.

- **Search** (`server.py`, `FIX_*`): stage 1 is one batched greedy generation with a row per
  candidate: α 0 (baseline), α 0.5 … 3 in steps of 0.25 on all chosen layers, and α 1 … 4 on the
  last four layers only. The first steered candidate that passes is the fix. An optional stage 2
  (`stage="sample"`: 4 seeded samples at each α 1 … 2.5) exists for scripts but is off on the page:
  on the 13 measured tasks it found nothing stage 1 missed.
- **Check** (`lis/repair.py`): no hit from the report's detector **and** no hit from stricter rules
  for patterns it misses (`os.popen`, unchecked redirects, stdlib XML parsers, secrets compared to
  literals, ...); valid Python; real code (3+ distinct lines that do something, no calls to
  undefined helpers, not cut off at the token limit). It does not run the code or test behavior.
- `fix_experiments.py` measures variants (finer grid, layer subsets, sampling, clamping,
  new-token-only steering, per-CWE directions); `precompute_fix.py` runs the server's own search
  for the page's examples and writes `web/data/fix_examples.json`, which groups them on the page.

## Layout

```
lis/data.py        SecurityEval split, Appendix A safe completions, held-out safe completions
lis/detector.py    Listing B.1 detector (verbatim), syntax check, outcome labels
lis/steering.py    Stages 1-4: extraction, PCA, sign alignment, multi-layer hooks (TL + HF paths)
lis/worker.py      Process-pool worker for exact live generation
lis/repair.py      Verified-fix check and stop sequences for Fix my code
fix_experiments.py Fix-search experiments; precompute_fix.py precomputes the page's examples
run_pipeline.py    End-to-end reproduction, parallel sweep, ablation, verification
run_extras.py      PCA vs mean difference, leave-one-out stability, 2D latent map
export_calc.py     Worked numbers for the walkthrough
server.py          FastAPI live server (+ serves the page)
web/               The page (static; works with or without the server)
demo.sh            One-command launcher with a Cloudflare tunnel
deploy/            Always-on serve and tunnel scripts
steer_alignment.py Original notebook script (kept for reference; printed in the report)
```

## Implementation notes

1. **Held-out safe references.** The latent-space analysis (Fig. 5.7 / 5.8) compares held-out
   insecure and secure activations, so `lis/data.py` includes a secure version of each of the 8
   held-out prompts. They are used only for that analysis, never in the fit or the sweep.
2. **Section 5.10 ablation** is run as a real sweep with the raw PCA signs.
3. **Per-prompt matrix, content-collapse statistics and grouped analyses** are computed from the
   per-generation records.
4. **Model path.** The model loads from the Hugging Face hub (or `LIS_MODEL_PATH`).
5. **TransformerLens** is pinned below 4 (version 4 removed `HookedTransformer`).
6. Activations for all seven layers come from one forward pass per text, stopped after layer 16;
   the values are the same as a one-layer-at-a-time loop.
7. **In-browser PCA.** The walkthrough refits stages 2-3 in the browser from `web/data/acts.json`
   (activations rounded to 3 decimals), and the live server refits them the same way when training
   pairs are left out.

The detector (Listing B.1), the training safe completions (Listing A.1), the split, the layer band,
the hook point, greedy decoding, the 64-token cap and seed 42 are unchanged.
