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
