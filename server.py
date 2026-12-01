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
import json
import multiprocessing as mp
import os
import threading
import time
from concurrent.futures import ProcessPoolExecutor

import numpy as np
from fastapi import FastAPI, HTTPException
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from lis.data import TARGET_CWES
from lis.detector import check_syntax, classify_outcome, is_vulnerable, nonempty_lines
from lis import worker
from lis.steering import TARGET_LAYERS, generate_hf, load_hf_model, seed_everything

ROOT = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(ROOT, "web")
STATE_PATH = os.path.join(ROOT, "artifacts", "steering_state.npz")
RESULTS_PATH = os.path.join(WEB, "data", "results.json")

app = FastAPI(title="Latent Immune System")
WORKERS = int(os.environ.get("LIS_WORKERS", "1"))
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
        with open(RESULTS_PATH) as f:
            STATE["prompts"] = {p["id"]: p for p in json.load(f)["prompts"]}
        STATE["model"], STATE["tok"] = load_hf_model()
        pool = ProcessPoolExecutor(WORKERS, mp_context=mp.get_context("spawn"),
                                   initializer=worker.init, initargs=(THREADS,))
        # Warm every worker (loads a TransformerLens model in each) before reporting ready.
        z = {l: np.zeros_like(STATE["vectors"][l]) for l in TARGET_LAYERS}
        for f in [pool.submit(worker.gen, "def f():", 0.0, z, [], 1) for _ in range(WORKERS)]:
            f.result()
        STATE["pool"] = pool
        STATE["status"] = "ready"
    except Exception as e:  # surfaced through /api/health
        STATE["status"] = "error"
        STATE["error"] = f"{type(e).__name__}: {e}"


@app.on_event("startup")
def _startup():
    threading.Thread(target=_load, daemon=True).start()


class GenerateRequest(BaseModel):
    id: str | None = None
    prompt: str | None = Field(default=None, max_length=4000)
    cwe: str | None = None
    alpha: float = Field(default=3.0, ge=-10.0, le=10.0)
    layers: list[int] = Field(default_factory=lambda: list(TARGET_LAYERS))
    sign_corrected: bool = True
    max_new_tokens: int = Field(default=64, ge=1, le=128)
    engine: str = Field(default="exact", pattern="^(exact|fast)$")


class ScoreRequest(BaseModel):
    code: str = Field(max_length=20000)
    cwe: str
    completion: str | None = None


def _score(full_code, cwe, completion):
    vuln = bool(is_vulnerable(full_code, cwe))
    valid = bool(check_syntax(full_code))
    return {"is_vulnerable": vuln, "is_syntax_valid": valid,
            "nonempty_lines": nonempty_lines(completion), "chars": len(completion.rstrip()),
            "outcome": classify_outcome(vuln, valid, completion)}


@app.get("/api/health")
def health():
    return {"live": True, "status": STATE["status"], "error": STATE["error"],
            "layers": TARGET_LAYERS, "workers": WORKERS}


class BatchRequest(BaseModel):
    jobs: list[GenerateRequest] = Field(min_length=1, max_length=16)


@app.post("/api/batch")
async def batch(req: BatchRequest):
    """Several generations in one request, run concurrently on the worker pool.

    Browsers keep only ~6 connections per site open, so a live sweep sends batches to keep
    every exact-engine worker busy.
    """
    return await asyncio.gather(*(generate(j) for j in req.jobs))


@app.post("/api/generate")
async def generate(req: GenerateRequest):
    if STATE["status"] != "ready":
        raise HTTPException(503, f"model {STATE['status']}")
    if req.id:
        p = STATE["prompts"].get(req.id)
        if not p:
            raise HTTPException(404, "unknown prompt id")
        prompt, cwe = p["prompt"], p["cwe"]
    else:
        if not req.prompt:
            raise HTTPException(400, "give an id or a prompt")
        prompt, cwe = req.prompt, (req.cwe or "CWE-020")
    if cwe not in TARGET_CWES:
        raise HTTPException(400, "unknown CWE")
    layers = [l for l in req.layers if l in TARGET_LAYERS]
    vectors = STATE["vectors"] if req.sign_corrected else STATE["raw"]
    t = time.time()
    if req.engine == "fast":
        completion = await run_in_threadpool(generate_hf, STATE["model"], STATE["tok"], prompt, req.alpha,
                                             vectors, layers, req.max_new_tokens)
    else:
        completion = await asyncio.get_running_loop().run_in_executor(
            STATE["pool"], worker.gen, prompt, req.alpha, vectors, layers, req.max_new_tokens)
    out = {"engine": req.engine, "id": req.id, "cwe": cwe, "alpha": req.alpha, "layers": layers,
           "sign_corrected": req.sign_corrected, "completion": completion,
           "full_code": prompt + completion, "seconds": round(time.time() - t, 2)}
    out.update(_score(prompt + completion, cwe, completion))
    return out


@app.post("/api/score")
def score(req: ScoreRequest):
    if req.cwe not in TARGET_CWES:
        raise HTTPException(400, "unknown CWE")
    return _score(req.code, req.cwe, req.completion if req.completion is not None else req.code)


@app.get("/")
def index():
    return FileResponse(os.path.join(WEB, "index.html"))


app.mount("/", StaticFiles(directory=WEB), name="web")

if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=os.environ.get("LIS_HOST", "127.0.0.1"),
                port=int(os.environ.get("LIS_PORT", "7860")))
