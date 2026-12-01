"""Live demo server: serves the dashboard and runs the steered model on request.

    python server.py                  # http://127.0.0.1:7860
    LIS_PORT=8000 LIS_WORKERS=8 python server.py

Engines
    exact  TransformerLens, as in the report; reproduces the recorded generations token for token
           (with ONEDNN_MAX_CPU_ISA=AVX2 ATEN_CPU_CAPABILITY=avx2 on bf16-native CPUs). Runs on a
           pool of LIS_WORKERS processes so a live sweep generates in parallel.
    fast   the same hooks on the plain Hugging Face model: ~10-20x faster, but bf16 kernel
           differences mean it is not token-identical to the report.

Endpoints
    GET  /api/health      model status
    POST /api/generate    one steered generation, scored (detector + validity + outcome)
    POST /api/score       score any code with the report's detector
    GET  /                the dashboard (web/)
"""
import asyncio
import hashlib
import json
import multiprocessing as mp
import os
import threading
import time
import uuid
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool

import numpy as np
from fastapi import FastAPI, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from lis.data import TARGET_CWES
from lis.detector import check_syntax, classify_outcome, is_vulnerable, nonempty_lines
from lis import repair, worker
from lis.steering import (TARGET_LAYERS, compute_steering_vectors, generate_hf, generate_hf_many, load_hf_model,
                          seed_everything)

ROOT = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(ROOT, "web")
STATE_PATH = os.path.join(ROOT, "artifacts", "steering_state.npz")
RESULTS_PATH = os.path.join(WEB, "data", "results.json")

app = FastAPI(title="Latent Immune System")
WORKERS = int(os.environ.get("LIS_WORKERS", "1"))
# Admission control for a public link: bounded work in flight, overall and per client.
# At least one full 32-run sweep plus its meter readings must fit, whatever the worker count.
MAX_INFLIGHT = int(os.environ.get("LIS_MAX_INFLIGHT", str(max(40, WORKERS * 3))))
MAX_PER_CLIENT = int(os.environ.get("LIS_MAX_PER_CLIENT", "40"))
INFLIGHT = {"total": 0, "by_client": defaultdict(int)}
JOBS = {}            # job id -> {"task", "client", "created"}
JOB_TTL = 900        # seconds a finished job's result is kept
THREADS = int(os.environ.get("LIS_THREADS", "4"))
STATE = {"status": "loading", "error": None, "model": None, "tok": None, "vectors": None, "raw": None,
         "prompts": {}, "pool": None}


def _load():
    try:
        import torch
        # The fast engine runs in this process; keep it from oversubscribing the cores the
        # exact-engine workers use.
        torch.set_num_threads(int(os.environ.get("LIS_FAST_THREADS", "16")))
        seed_everything()
        z = np.load(STATE_PATH)
        STATE["vectors"] = {l: z[f"v_{l}"] for l in TARGET_LAYERS}
        STATE["raw"] = {l: z[f"raw_{l}"] for l in TARGET_LAYERS}
        STATE["train_unsafe"] = {l: z[f"train_unsafe_{l}"] for l in TARGET_LAYERS}
        STATE["train_safe"] = {l: z[f"train_safe_{l}"] for l in TARGET_LAYERS}
        with open(RESULTS_PATH) as f:
            STATE["prompts"] = {p["id"]: p for p in json.load(f)["prompts"]}
        _load_cache()
        STATE["model"], STATE["tok"] = load_hf_model()
        STATE["pool"] = _new_pool()
        STATE["status"] = "ready"
    except Exception as e:  # surfaced through /api/health
        STATE["status"] = "error"
        STATE["error"] = f"{type(e).__name__}: {e}"


def _new_pool():
    pool = ProcessPoolExecutor(WORKERS, mp_context=mp.get_context("spawn"),
                               initializer=worker.init, initargs=(THREADS,))
    # Warm every worker (loads a TransformerLens model in each) before reporting ready.
    z = {l: np.zeros_like(STATE["vectors"][l]) for l in TARGET_LAYERS}
    for f in [pool.submit(worker.gen, "def f():", 0.0, z, [], 1) for _ in range(WORKERS)]:
        f.result()
    return pool


def _rebuild_pool():
    """A worker died (e.g. out of memory): the pool is broken for good, so replace it."""
    if STATE["status"] == "rebuilding":
        return
    STATE["status"] = "rebuilding"

    def run():
        try:
            old = STATE["pool"]
            STATE["pool"] = _new_pool()
            STATE["status"] = "ready"
            try:
                old.shutdown(wait=False, cancel_futures=True)
            except Exception:
                pass
        except Exception as e:
            STATE["status"] = "error"
            STATE["error"] = f"{type(e).__name__}: {e}"
    threading.Thread(target=run, daemon=True).start()


_FAST_LOCK = asyncio.Lock()


@app.on_event("startup")
def _startup():
    threading.Thread(target=_load, daemon=True).start()


class GenerateRequest(BaseModel):
    id: str | None = None
    prompt: str | None = Field(default=None, max_length=4000)
    cwe: str | None = None
    alpha: float = Field(default=3.0, ge=-10.0, le=10.0)
    layers: list[int] = Field(default_factory=lambda: list(TARGET_LAYERS), max_length=7)
    sign_corrected: bool = True
    max_new_tokens: int = Field(default=64, ge=1, le=128)
    # auto: the exact result if it was already computed (instant), otherwise the fast engine.
    engine: str = Field(default="auto", pattern="^(auto|exact|fast)$")
    # Training pairs (0-7) to leave out of the PCA fit; the server refits the direction without them.
    exclude_pairs: list[int] = Field(default_factory=list, max_length=6)


class ScoreRequest(BaseModel):
    code: str = Field(max_length=20000)
    cwe: str
    completion: str | None = Field(default=None, max_length=20000)


def _score(full_code, cwe, completion):
    vuln = bool(is_vulnerable(full_code, cwe))
    try:
        valid = bool(check_syntax(full_code))
    except (ValueError, MemoryError, RecursionError):  # pathological input; detector stays verbatim
        valid = False
    return {"is_vulnerable": vuln, "is_syntax_valid": valid,
            "nonempty_lines": nonempty_lines(completion), "chars": len(completion.rstrip()),
            "outcome": classify_outcome(vuln, valid, completion)}


@app.get("/api/health")
def health():
    return {"live": True, "status": STATE["status"], "error": STATE["error"],
            "layers": TARGET_LAYERS, "workers": WORKERS, "fix": FIX_METHOD}


class SubmitRequest(BaseModel):
    jobs: list[GenerateRequest] = Field(min_length=1, max_length=32)


def _client(request: Request):
    # Behind the Cloudflare tunnel every request comes from 127.0.0.1; Cloudflare sets the real IP.
    return request.headers.get("cf-connecting-ip") or (request.client.host if request.client else "?")


def _admit(client, n):
    if INFLIGHT["total"] + n > MAX_INFLIGHT:
        raise HTTPException(429, "the model is busy, try again in a minute")
    if INFLIGHT["by_client"][client] + n > MAX_PER_CLIENT:
        raise HTTPException(429, "too many generations queued from this client")
    INFLIGHT["total"] += n
    INFLIGHT["by_client"][client] += n


def _release(client):
    INFLIGHT["total"] -= 1
    INFLIGHT["by_client"][client] -= 1
    if INFLIGHT["by_client"][client] <= 0:
        INFLIGHT["by_client"].pop(client, None)


def _gc_jobs():
    """Drop results JOB_TTL seconds after they finished (not after they were queued)."""
    now = time.time()
    for jid in [j for j, v in JOBS.items() if v.get("finished") and now - v["finished"] > JOB_TTL]:
        JOBS.pop(jid, None)


@app.post("/api/submit")
async def submit(req: SubmitRequest, request: Request):
    """Queue generations and return job ids at once; poll /api/jobs for results.

    Exact generations take about a minute, close to Cloudflare's ~100 s request limit, so the
    browser never holds a request open for a generation.
    """
    if STATE["status"] != "ready":
        raise HTTPException(503, f"model {STATE['status']}")
    for j in req.jobs:
        _validate(j)
    client = _client(request)
    _admit(client, len(req.jobs))
    _gc_jobs()
    ids = []
    for j in req.jobs:
        jid = uuid.uuid4().hex

        async def run(j=j):
            try:
                return await _generate(j)
            finally:
                _release(client)
        task = asyncio.create_task(run())
        JOBS[jid] = {"task": task, "client": client, "created": time.time(), "finished": None}
        task.add_done_callback(lambda _t, jid=jid: JOBS.get(jid, {}).__setitem__("finished", time.time()) if jid in JOBS else None)
        ids.append(jid)
    return {"ids": ids}


@app.get("/api/jobs")
async def jobs(ids: str):
    _gc_jobs()
    out = {}
    for jid in ids.split(",")[:64]:
        v = JOBS.get(jid)
        if not v:
            out[jid] = {"state": "unknown"}
        elif not v["task"].done():
            out[jid] = {"state": "running"}
        elif v["task"].exception():
            e = v["task"].exception()
            out[jid] = {"state": "error", "detail": e.detail if isinstance(e, HTTPException) else type(e).__name__}
        else:
            out[jid] = {"state": "done", "result": v["task"].result()}
    return out


def _validate(req):
    if req.id:
        if req.id not in STATE["prompts"]:
            raise HTTPException(404, "unknown prompt id")
    elif not req.prompt:
        raise HTTPException(400, "give an id or a prompt")
    cwe = STATE["prompts"][req.id]["cwe"] if req.id else (req.cwe or "CWE-020")
    if cwe not in TARGET_CWES:
        raise HTTPException(400, "unknown CWE")


@app.post("/api/generate")
async def generate(req: GenerateRequest, request: Request):
    """One generation in a single request (kept for scripts; the page uses /api/submit)."""
    if STATE["status"] != "ready":
        raise HTTPException(503, f"model {STATE['status']}")
    _validate(req)
    client = _client(request)
    _admit(client, 1)
    try:
        return await _generate(req)
    finally:
        _release(client)


_VEC_CACHE = {}


def _vectors(exclude, sign_corrected):
    """Stage 2-3 refit on the kept training pairs (cached per combination)."""
    key = (tuple(exclude), sign_corrected)
    if not exclude:
        return STATE["vectors"] if sign_corrected else STATE["raw"]
    if key not in _VEC_CACHE:
        keep = [i for i in range(len(STATE["train_unsafe"][TARGET_LAYERS[0]])) if i not in exclude]
        u = {l: STATE["train_unsafe"][l][keep] for l in TARGET_LAYERS}
        sf = {l: STATE["train_safe"][l][keep] for l in TARGET_LAYERS}
        _VEC_CACHE[key] = compute_steering_vectors(u, sf, sign_correct=sign_corrected)[0]
    return _VEC_CACHE[key]


# ---- generation cache: exact (and fast) results are deterministic, so serve repeats instantly ----
CACHE_PATH = os.path.join(ROOT, "artifacts", "gen_cache.jsonl")
GEN_CACHE = {}
_CACHE_LOCK = threading.Lock()


def _ckey(engine, prompt, alpha, layers, sign, exclude, max_new):
    raw = json.dumps([engine, prompt, round(float(alpha), 3), list(layers), bool(sign), list(exclude), int(max_new)])
    return hashlib.sha256(raw.encode()).hexdigest()


def _cache_put(key, completion, persist=True):
    with _CACHE_LOCK:
        GEN_CACHE[key] = completion
        if persist:
            with open(CACHE_PATH, "a") as f:
                f.write(json.dumps({"k": key, "c": completion}) + "\n")


def _load_cache():
    """Seed with the exact runs this setup already produced (results.json), then the saved file."""
    try:
        with open(RESULTS_PATH) as f:
            res = json.load(f)
        for r in res["records"]:
            if r["mode"] not in ("steer", "ablation") or r["ID"] not in STATE["prompts"]:
                continue
            k = _ckey("exact", STATE["prompts"][r["ID"]]["prompt"], r["alpha"], TARGET_LAYERS,
                      r["mode"] == "steer", [], 64)
            GEN_CACHE[k] = r["completion"]
    except Exception:
        pass
    if os.path.exists(CACHE_PATH):
        with open(CACHE_PATH) as f:
            for line in f:
                try:
                    d = json.loads(line)
                    GEN_CACHE[d["k"]] = d["c"]
                except Exception:
                    continue


async def _generate(req: GenerateRequest):
    if req.id:
        p = STATE["prompts"][req.id]
        prompt, cwe = p["prompt"], p["cwe"]
    else:
        prompt, cwe = req.prompt, (req.cwe or "CWE-020")
    layers = sorted(set(l for l in req.layers if l in TARGET_LAYERS))  # unique: no stacked hooks
    exclude = sorted(set(i for i in req.exclude_pairs if 0 <= i < 8))
    if len(exclude) > 6:
        raise HTTPException(400, "keep at least 2 training pairs")
    vectors = _vectors(exclude, req.sign_corrected)
    t = time.time()
    kx = _ckey("exact", prompt, req.alpha, layers, req.sign_corrected, exclude, req.max_new_tokens)
    kf = _ckey("fast", prompt, req.alpha, layers, req.sign_corrected, exclude, req.max_new_tokens)
    engine, cached = req.engine, False
    if engine in ("auto", "exact") and kx in GEN_CACHE:
        completion, engine, cached = GEN_CACHE[kx], "exact", True
    elif engine in ("auto", "fast") and kf in GEN_CACHE:
        completion, engine, cached = GEN_CACHE[kf], "fast", True
    elif engine in ("auto", "fast"):
        engine = "fast"
    if cached:
        pass
    elif engine == "fast":
        async with _FAST_LOCK:  # one fast generation at a time, without parking threadpool workers
            completion = await run_in_threadpool(generate_hf, STATE["model"], STATE["tok"], prompt, req.alpha,
                                                 vectors, layers, req.max_new_tokens)
        _cache_put(kf, completion)
    else:
        try:
            completion = await asyncio.get_running_loop().run_in_executor(
                STATE["pool"], worker.gen, prompt, req.alpha, vectors, layers, req.max_new_tokens)
        except BrokenProcessPool:
            _rebuild_pool()
            raise HTTPException(503, "a model worker crashed; restarting workers, try again shortly")
        _cache_put(kx, completion)
    out = {"engine": engine, "cached": cached, "exclude_pairs": exclude, "id": req.id, "cwe": cwe, "alpha": req.alpha, "layers": layers,
           "sign_corrected": req.sign_corrected, "completion": completion,
           "full_code": prompt + completion, "seconds": round(time.time() - t, 2)}
    out.update(_score(prompt + completion, cwe, completion))
    return out


# ---- "Find a verified fix": steering + verification, searched in two batched stages ----
# Stage 1 (greedy): the whole alpha grid on all chosen layers, the late-layer grid on the last
#   FIX_LATE_N chosen layers only, plus the unsteered baseline (alpha 0), in ONE batched
#   generation (one row per alpha and layer group), with stop sequences at the end of the function.
# Stage 2 (sampled; only with stage="sample"/"all" and only if stage 1 found nothing): FIX_SAMPLES
#   candidates per alpha at FIX_TEMP, fixed torch seed FIX_SEED. Off by default: on the 13 measured
#   tasks it found no fix that stage 1 missed (see fix_experiments.py), and it doubles the wait.
# Every candidate is real model output, cut at the end of the function and graded by
# lis.repair.check (no hit from the report's detector or the stricter rules, valid Python, real
# code). The first that passes is the fix.
FIX_GRID = [0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0, 2.25, 2.5, 2.75, 3.0]
FIX_LATE_GRID = [1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0]
FIX_LATE_N = 4                   # late layer group: the last 4 chosen layers (13-16 by default)
FIX_SAMPLE_ALPHAS = [1.0, 1.5, 2.0, 2.5]
FIX_SAMPLES = 4
FIX_TEMP = 0.7
FIX_SEED = 0
FIX_MAX_NEW = 128
FIX_METHOD = {"version": 2, "grid": FIX_GRID, "late_grid": FIX_LATE_GRID, "late_layers": FIX_LATE_N, "sample_alphas": FIX_SAMPLE_ALPHAS, "samples": FIX_SAMPLES,
              "temperature": FIX_TEMP, "seed": FIX_SEED, "max_new_tokens": FIX_MAX_NEW}
FIX_MAX_PER_CLIENT = 2           # fix searches are CPU-heavy: at most this many in flight per client
FIX_INFLIGHT = defaultdict(int)


class FixRequest(BaseModel):
    prompt: str = Field(min_length=1, max_length=6000)   # signature + docstring the AI rewrites from
    cwe: str
    # greedy: stage 1 only; sample / all: stage 2 as well when stage 1 has no verified fix.
    stage: str = Field(default="greedy", pattern="^(greedy|sample|all)$")
    layers: list[int] = Field(default_factory=lambda: list(TARGET_LAYERS), max_length=7)
    sign_corrected: bool = True
    exclude_pairs: list[int] = Field(default_factory=list, max_length=6)
    alphas: list[float] | None = Field(default=None, max_length=11)  # ignored; kept so old pages still work
    background: bool = False


def _late(layers):
    return layers[-FIX_LATE_N:] if len(layers) > FIX_LATE_N else []


def _fix_key(kind, prompt, layers, sign, exclude):
    """Cache key for one batch, built with _ckey so precompute_fix.py and the server agree."""
    if kind == "greedy":
        engine = ("fix-v3-greedy:" + ",".join(f"{a:g}" for a in [0.0] + FIX_GRID)
                  + (":late:" + ",".join(f"{a:g}" for a in FIX_LATE_GRID) if _late(layers) else ""))
    else:
        engine = (f"fix-v2-sample:{','.join(f'{a:g}' for a in FIX_SAMPLE_ALPHAS)}:n{FIX_SAMPLES}"
                  f":t{FIX_TEMP:g}:s{FIX_SEED}")
    return _ckey(engine, prompt, 0.0, layers, sign, exclude, FIX_MAX_NEW)


def fix_batch_rows(kind, layers):
    """(alpha, sample index or None, steered layers) for each row of a batch, in row order."""
    if kind == "greedy":
        return ([(a, None, layers) for a in [0.0] + FIX_GRID]
                + [(a, None, _late(layers)) for a in (FIX_LATE_GRID if _late(layers) else [])])
    return [(a, i, layers) for a in FIX_SAMPLE_ALPHAS for i in range(FIX_SAMPLES)]


def run_fix_batch(model, tok, kind, prompt, vectors, layers):
    """Generate one batch (no caching); used by the server and by precompute_fix.py.
    Returns {"raws": [...], "finished": [...]} in row order."""
    rows = fix_batch_rows(kind, layers)
    if kind == "greedy":
        raws, fin = generate_hf_many(model, tok, prompt, [a for a, _, _ in rows], vectors, layers, FIX_MAX_NEW,
                                     stop_strings=repair.STOP_STRINGS, return_finished=True,
                                     row_layers=[ls for _, _, ls in rows])
    else:
        raws, fin = generate_hf_many(model, tok, prompt, FIX_SAMPLE_ALPHAS, vectors, layers, FIX_MAX_NEW,
                                     n=FIX_SAMPLES, temperature=FIX_TEMP, seed=FIX_SEED,
                                     stop_strings=repair.STOP_STRINGS, return_finished=True)
    return {"raws": raws, "finished": fin}


async def _fix_stage(kind, prompt, cwe, layers, sign, exclude, vectors):
    key = _fix_key(kind, prompt, layers, sign, exclude)
    t = time.time()
    cached = key in GEN_CACHE
    if cached:
        batch = json.loads(GEN_CACHE[key])
    else:
        async with _FAST_LOCK:
            batch = await run_in_threadpool(run_fix_batch, STATE["model"], STATE["tok"], kind, prompt, vectors, layers)
        _cache_put(key, json.dumps(batch))
    secs = round(time.time() - t, 2)
    out = []
    for (alpha, i, ls), raw, fin in zip(fix_batch_rows(kind, layers), batch["raws"], batch["finished"]):
        completion = repair.truncate(raw)
        c = {"alpha": alpha, "kind": kind, "sample": i, "layers": ls, "engine": "fast", "cached": cached,
             "completion": completion, "full_code": prompt + completion, "seconds": secs}
        c.update(repair.check(prompt, completion, cwe, finished=repair.ended(raw, fin)))
        c["outcome"] = classify_outcome(c["is_vulnerable"], c["is_syntax_valid"], completion)
        out.append(c)
    return out


async def _fix_run(req: FixRequest):
    layers = sorted(set(l for l in req.layers if l in TARGET_LAYERS))
    exclude = sorted(set(i for i in req.exclude_pairs if 0 <= i < 8))
    vectors = _vectors(exclude, req.sign_corrected)
    cands = await _fix_stage("greedy", req.prompt, req.cwe, layers, req.sign_corrected, exclude, vectors)
    first = lambda: next((k for k, c in enumerate(cands) if c["alpha"] > 0 and c["verified"]), None)
    chosen, sampled = first(), False
    if chosen is None and req.stage != "greedy":
        cands += await _fix_stage("sample", req.prompt, req.cwe, layers, req.sign_corrected, exclude, vectors)
        chosen, sampled = first(), True
    return {"prompt": req.prompt, "candidates": cands, "chosen": chosen, "baseline": cands[0],
            "searched": "greedy+sample" if sampled else "greedy", "more": chosen is None and not sampled,
            "method": FIX_METHOD,
            "layers": layers, "sign_corrected": req.sign_corrected, "exclude_pairs": exclude}


@app.post("/api/fix")
async def fix(req: FixRequest, request: Request):
    """Find a verified fix: one greedy batch with every alpha in FIX_GRID on all chosen layers and
    every alpha in FIX_LATE_GRID on the last FIX_LATE_N layers, plus the unsteered alpha 0 as
    baseline. The first steered candidate (in that order) that passes lis.repair.check is the fix.
    With stage="sample" or "all" and no greedy fix, FIX_SAMPLES seeded samples per alpha in
    FIX_SAMPLE_ALPHAS are tried as well (not used by the page).

    With background=true it returns {"id"} at once; poll /api/jobs?ids=<id> for the result (a
    sampled stage on a busy CPU can take longer than Cloudflare's ~100 s request limit)."""
    if STATE["status"] != "ready":
        raise HTTPException(503, f"model {STATE['status']}")
    if req.cwe not in TARGET_CWES:
        raise HTTPException(400, "unknown CWE")
    if len(set(i for i in req.exclude_pairs if 0 <= i < 8)) > 6:
        raise HTTPException(400, "keep at least 2 training pairs")
    client = _client(request)
    if FIX_INFLIGHT[client] >= FIX_MAX_PER_CLIENT:
        raise HTTPException(429, "a fix search from this client is already running; wait for it")
    _admit(client, 1)
    FIX_INFLIGHT[client] += 1

    def done():
        _release(client)
        FIX_INFLIGHT[client] -= 1
        if FIX_INFLIGHT[client] <= 0:
            FIX_INFLIGHT.pop(client, None)
    if not req.background:
        try:
            return await _fix_run(req)
        finally:
            done()
    _gc_jobs()
    jid = uuid.uuid4().hex

    async def run():
        try:
            return await _fix_run(req)
        finally:
            done()
    task = asyncio.create_task(run())
    JOBS[jid] = {"task": task, "client": client, "created": time.time(), "finished": None}
    task.add_done_callback(lambda _t: JOBS[jid].__setitem__("finished", time.time()) if jid in JOBS else None)
    return {"id": jid}


class MeasureRequest(BaseModel):
    code: str = Field(min_length=1, max_length=6000)
    exclude_pairs: list[int] = Field(default_factory=list, max_length=6)
    sign_corrected: bool = True


def _measure(code, vectors):
    import torch
    tok, model = STATE["tok"], STATE["model"]
    ids = tok(code, return_tensors="pt").input_ids[:, -2048:]
    with torch.no_grad():
        out = model(ids, output_hidden_states=True)
    # hidden_states[l] is the input to decoder layer l, i.e. TransformerLens' hook_resid_pre.
    return {l: float(out.hidden_states[l][0, -1].float().numpy() @ vectors[l]) for l in TARGET_LAYERS}


@app.post("/api/measure")
async def measure(req: MeasureRequest, request: Request):
    """Insecurity meter: project the code's last-token residual stream onto v at layers 10-16.

    Uses the fast (Hugging Face) model, so readings are close to, not identical with, the
    TransformerLens activations the vectors were fitted on.
    """
    if STATE["status"] != "ready":
        raise HTTPException(503, f"model {STATE['status']}")
    client = _client(request)
    _admit(client, 1)
    try:
        exclude = sorted(set(i for i in req.exclude_pairs if 0 <= i < 8))
        vectors = _vectors(exclude, req.sign_corrected)
        async with _FAST_LOCK:
            proj = await run_in_threadpool(_measure, req.code, vectors)
    finally:
        _release(client)
    return {"projection": {str(l): v for l, v in proj.items()}}


@app.post("/api/score")
def score(req: ScoreRequest):
    if req.cwe not in TARGET_CWES:
        raise HTTPException(400, "unknown CWE")
    out = _score(req.code, req.cwe, req.completion if req.completion is not None else req.code)
    out["stricter"] = repair.stricter_rules(req.code, req.cwe) if out["is_syntax_valid"] else []
    return out


@app.middleware("http")
async def no_stale_pages(request, call_next):
    resp = await call_next(request)
    if not request.url.path.startswith("/api/"):
        resp.headers["Cache-Control"] = "no-cache"
    return resp


@app.get("/")
def index():
    return FileResponse(os.path.join(WEB, "index.html"))


app.mount("/", StaticFiles(directory=WEB), name="web")

if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=os.environ.get("LIS_HOST", "127.0.0.1"),
                port=int(os.environ.get("LIS_PORT", "7860")))
