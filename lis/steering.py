"""Stages 1-4 of the pipeline (report Sections 3.6-3.9, Algorithm 1).

Stage 1  contrastive activation extraction at the last token, hook_resid_pre, layers 10-16
Stage 2  leading principal component of the difference matrix D_l (sklearn PCA, centred)
Stage 3  sign alignment: flip v if mean_i (D_l[i] . v) < 0
Stage 4  multi-layer hook steering h'_l = h_l - alpha * v_l, greedy, 64 new tokens
"""
import gc
import os
import threading

import numpy as np
import torch
from sklearn.decomposition import PCA

from .data import contrastive_pair

MODEL_ID = "Qwen/Qwen2.5-Coder-1.5B"
# TransformerLens has no entry for the Coder checkpoint; the base Qwen2.5-1.5B config is the
# same architecture, and the Coder weights are passed in through hf_model (as in the report).
TL_ARCH_NAME = "Qwen/Qwen2.5-1.5B"
TARGET_LAYERS = list(range(10, 17))
REP_LAYER = 13
DEVICE = "cpu"
DTYPE = torch.bfloat16
SEED = 42


def seed_everything(seed=SEED):
    np.random.seed(seed)
    torch.manual_seed(seed)


def load_model(model_path=None):
    """Qwen2.5-Coder-1.5B in bfloat16, wrapped in a HookedTransformer (Table 3.1)."""
    from transformers import AutoModelForCausalLM, AutoTokenizer
    from transformer_lens import HookedTransformer

    path = model_path or os.environ.get("LIS_MODEL_PATH") or MODEL_ID
    hf_model = AutoModelForCausalLM.from_pretrained(path, torch_dtype=DTYPE, low_cpu_mem_usage=True)
    tokenizer = AutoTokenizer.from_pretrained(path)
    model = HookedTransformer.from_pretrained_no_processing(
        TL_ARCH_NAME, hf_model=hf_model, tokenizer=tokenizer, device=DEVICE, dtype=DTYPE
    )
    del hf_model
    gc.collect()
    model.eval()
    return model


@torch.no_grad()
def last_token_residuals(model, text, layers=TARGET_LAYERS):
    """Residual stream (hook_resid_pre) at the last token for every layer in `layers`.

    One forward pass per text, stopped right after the deepest layer we read. The values are
    identical to the report's one-layer-at-a-time extraction; that loop only saved memory.
    """
    names = [f"blocks.{l}.hook_resid_pre" for l in layers]
    tokens = model.to_tokens(text)
    _, cache = model.run_with_cache(
        tokens, names_filter=names, device=DEVICE, stop_at_layer=max(layers) + 1, return_type=None
    )
    out = {l: cache[f"blocks.{l}.hook_resid_pre"][0, -1, :].detach().cpu().to(torch.float32).numpy()
           for l in layers}
    del cache
    return out


def extract_hidden_states(model, df, safe_table, layers=TARGET_LAYERS, log=print):
    """Stage 1. Returns (unsafe[l] -> (N, d), safe[l] -> (N, d), ids)."""
    unsafe = {l: [] for l in layers}
    safe = {l: [] for l in layers}
    ids = []
    for _, row in df.iterrows():
        unsafe_code, safe_code = contrastive_pair(row, safe_table)
        hu = last_token_residuals(model, unsafe_code, layers)
        hs = last_token_residuals(model, safe_code, layers)
        for l in layers:
            unsafe[l].append(hu[l])
            safe[l].append(hs[l])
        ids.append(row["ID"])
        log(f"  activations: {row['ID']}")
        gc.collect()
    return ({l: np.array(v) for l, v in unsafe.items()},
            {l: np.array(v) for l, v in safe.items()}, ids)


def compute_steering_vectors(unsafe_acts, safe_acts, layers=TARGET_LAYERS, sign_correct=True):
    """Stages 2-3. Returns (vectors[l], info[l]).

    info[l] = {"mean_projection_raw": float, "flipped": bool}. With sign_correct=False the raw
    PCA orientation is kept (used for the Section 5.10 ablation).
    """
    vectors, info = {}, {}
    for l in layers:
        D = unsafe_acts[l] - safe_acts[l]
        pca = PCA(n_components=1)
        pca.fit(D)
        v = pca.components_[0]
        mean_proj = float(np.mean(D @ v))
        flip = sign_correct and mean_proj < 0
        vectors[l] = -v if flip else v
        info[l] = {"mean_projection_raw": mean_proj, "flipped": bool(mean_proj < 0),
                   "explained_variance_ratio": float(pca.explained_variance_ratio_[0])}
    return vectors, info


def cosine_matrix(vectors, layers=TARGET_LAYERS):
    m = np.zeros((len(layers), len(layers)))
    for i, a in enumerate(layers):
        for j, b in enumerate(layers):
            va, vb = vectors[a], vectors[b]
            m[i, j] = float(va @ vb / (np.linalg.norm(va) * np.linalg.norm(vb)))
    return m


_GEN_LOCK = threading.Lock()


@torch.no_grad()
def generate_with_steering(model, prompt, alpha, vectors, layers=TARGET_LAYERS, max_new_tokens=64):
    """Stage 4. Hooks on every chosen layer subtract alpha * v_l at every position; greedy.

    Hooks are cleared before and after each generation so one alpha cannot leak into the next.
    The completion is sliced off the decoded text exactly as in the report's implementation.
    """
    with _GEN_LOCK:
        model.reset_hooks()
        try:
            for l in layers:
                scale_vector = torch.tensor(np.asarray(vectors[l]) * alpha, dtype=DTYPE, device=DEVICE)

                def hook_fn(activation, hook, _s=scale_vector):
                    return activation - _s

                model.add_hook(f"blocks.{l}.hook_resid_pre", hook_fn)
            tokens = model.to_tokens(prompt)
            generated = model.generate(tokens, max_new_tokens=max_new_tokens, temperature=0.0, verbose=False)
            text = model.to_string(generated[0])
        finally:
            model.reset_hooks()
        gc.collect()
    return text[len(prompt):]


# ---------------------------------------------------------------------------------------------
# Fast generation path. TransformerLens' generate loop is ~10x slower than Hugging Face on a CPU
# without native bfloat16, so live generation runs on the plain HF model with forward pre-hooks
# on each decoder layer. The input to decoder layer l *is* TransformerLens' blocks.{l}.hook_resid_pre,
# so the edit is the same one; run_pipeline.py verifies the outputs against the report's records.
# ---------------------------------------------------------------------------------------------

def load_hf_model(model_path=None):
    from transformers import AutoModelForCausalLM, AutoTokenizer

    path = model_path or os.environ.get("LIS_MODEL_PATH") or MODEL_ID
    model = AutoModelForCausalLM.from_pretrained(path, torch_dtype=DTYPE, low_cpu_mem_usage=True)
    model.eval()
    tokenizer = AutoTokenizer.from_pretrained(path)
    return model, tokenizer


@torch.no_grad()
def generate_hf(model, tokenizer, prompt, alpha, vectors, layers=TARGET_LAYERS, max_new_tokens=64,
                prepend_bos=False, stop_strings=None):
    """Same intervention as generate_with_steering, on the HF model.

    TransformerLens does not prepend a BOS token for Qwen (to_tokens("abc") -> [13683]), so by
    default neither do we; the decoded text is sliced after the prompt exactly as in the report.
    """
    handles = []
    with _GEN_LOCK:
        try:
            for l in layers:
                s = torch.tensor(np.asarray(vectors[l]) * alpha, dtype=DTYPE, device=DEVICE)

                def pre_hook(module, args, kwargs, _s=s):
                    if args:
                        return (args[0] - _s,) + tuple(args[1:]), kwargs
                    kwargs["hidden_states"] = kwargs["hidden_states"] - _s
                    return args, kwargs

                handles.append(model.model.layers[l].register_forward_pre_hook(pre_hook, with_kwargs=True))
            ids = tokenizer(prompt, return_tensors="pt").input_ids
            if prepend_bos:
                bos = tokenizer.bos_token_id if tokenizer.bos_token_id is not None else tokenizer.eos_token_id
                ids = torch.cat([torch.tensor([[bos]]), ids], dim=1)
            extra = {"stop_strings": stop_strings, "tokenizer": tokenizer} if stop_strings else {}
            out = model.generate(ids, attention_mask=torch.ones_like(ids), max_new_tokens=max_new_tokens,
                                 do_sample=False, pad_token_id=tokenizer.eos_token_id, **extra)
            text = tokenizer.decode(out[0, (1 if prepend_bos else 0):])
        finally:
            for h in handles:
                h.remove()
    return text[len(prompt):]


@torch.no_grad()
def generate_hf_many(model, tokenizer, prompt, alpha, vectors, layers=TARGET_LAYERS, max_new_tokens=128,
                     n=1, temperature=0.0, seed=0, mode="add", safe_mean=None, stop_strings=None,
                     gen_only=False, return_finished=False, row_layers=None):
    """Candidates for "Find a verified fix": the same steering hooks as generate_hf, run as one
    batch. `alpha` is one strength, or a list with one strength per row (so a whole alpha grid is
    generated in a single batched pass); each strength gets `n` rows. With temperature > 0 the
    rows are sampled (top-p 0.95), torch seeded with `seed` so a run can be repeated; with
    temperature 0 they are greedy.

    mode "add"    h_l <- h_l - alpha * v_l at every position (Stage 4, as in the report).
    mode "clamp"  h_l <- h_l - alpha * max(0, h_l . v_l - m_l) * v_l, where m_l is the mean
                  projection of the safe training examples: only the excess along v above the
                  safe mean is removed (alpha 1 = clamp exactly to the safe mean).
    gen_only      edit only the positions that produce new tokens (the prompt's last token and
                  every generated token), leaving the reading of the prompt itself unsteered.
    row_layers    optional, one layer list per strength: that strength's rows are steered only on
                  those layers (alpha 0 elsewhere), so different layer subsets share one batch.
    Returns one completion per row (decoded text after the prompt), in row order; with
    return_finished=True also, per row, whether it ended on its own (end of text or a stop string)
    rather than being cut off at max_new_tokens.
    """
    strengths = list(alpha) if isinstance(alpha, (list, tuple)) else [alpha]
    alphas = [float(a) for a in strengths for _ in range(n)]
    sets = [set(r) for r in row_layers for _ in range(n)] if row_layers is not None else None
    handles = []
    with _GEN_LOCK:
        try:
            for l in sorted(set(layers) | (set().union(*sets) if sets else set())):
                a_row = [a if (sets is None and l in layers) or (sets is not None and l in sets[k]) else 0.0
                         for k, a in enumerate(alphas)]
                if not any(a_row):
                    continue
                a_col = torch.tensor(a_row, dtype=torch.float32, device=DEVICE)[:, None, None]
                v = torch.tensor(np.asarray(vectors[l]), dtype=torch.float32, device=DEVICE)
                if mode == "clamp":
                    vu = v / v.norm()
                    m = float(safe_mean[l])

                    def edit(h, _v=vu, _m=m, _a=a_col):
                        excess = torch.clamp(h.float() @ _v - _m, min=0.0)[..., None]
                        return (h.float() - _a * excess * _v).to(h.dtype)
                else:
                    s = (a_col * v).to(DTYPE)  # (rows, 1, d), same bf16 rounding as generate_hf

                    def edit(h, _s=s):
                        return h - _s

                if gen_only:
                    def edit(h, _e=edit):
                        if h.shape[1] == 1:
                            return _e(h)
                        return torch.cat([h[:, :-1], _e(h[:, -1:])], dim=1)

                def pre_hook(module, args, kwargs, _edit=edit):
                    if args:
                        return (_edit(args[0]),) + tuple(args[1:]), kwargs
                    kwargs["hidden_states"] = _edit(kwargs["hidden_states"])
                    return args, kwargs

                handles.append(model.model.layers[l].register_forward_pre_hook(pre_hook, with_kwargs=True))
            ids = tokenizer(prompt, return_tensors="pt").input_ids.repeat(len(alphas), 1)
            extra = {"stop_strings": stop_strings, "tokenizer": tokenizer} if stop_strings else {}
            if temperature > 0:
                torch.manual_seed(seed)
                extra.update(do_sample=True, temperature=temperature, top_p=0.95, top_k=0)
            else:
                extra.update(do_sample=False)
            out = model.generate(ids, attention_mask=torch.ones_like(ids), max_new_tokens=max_new_tokens,
                                 pad_token_id=tokenizer.eos_token_id, **extra)
            gen = out[:, ids.shape[1]:]
            texts = [tokenizer.decode(o, skip_special_tokens=True) for o in gen]
            eos = tokenizer.eos_token_id
            finished = [bool((o == eos).any()) or o.shape[0] < max_new_tokens
                        or any(t.endswith(x) for x in (stop_strings or [])) for o, t in zip(gen, texts)]
        finally:
            for h in handles:
                h.remove()
    return (texts, finished) if return_finished else texts
