"""
api.py - local server for the Chrome extension.
Wraps pipeline.analyze_video() so the extension can call it over HTTP.
Runs only on your own computer (127.0.0.1).

Install:  pip install fastapi uvicorn
Run:      python api.py
Check:    open http://127.0.0.1:8000/health in the browser
"""
import base64
import io
import json
import re
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

import pipeline as P

CACHE_DIR = Path("api_cache")
CACHE_DIR.mkdir(exist_ok=True)

app = FastAPI(title="Child Safety Video Checker (local)")
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^(chrome-extension://.*|https://(www\.|m\.)?youtube\.com)$",
    allow_methods=["*"],
    allow_headers=["*"],
)

jobs = {}      # job_id -> state dict
active = {}    # video_id -> job_id (avoids analyzing the same video twice at once)
executor = ThreadPoolExecutor(max_workers=1)  # one analysis at a time


def video_id(url):
    m = re.search(r"(?:v=|youtu\.be/|shorts/)([A-Za-z0-9_-]{11})", url)
    return m.group(1) if m else None


def clean_url(vid):
    # Rebuild a clean URL from the ID so nothing else is passed to the pipeline.
    return f"https://www.youtube.com/watch?v={vid}"


def cache_path(vid):
    # Model name is part of the key, so switching v1/v2/v3 never shows stale results.
    return CACHE_DIR / f"{vid}_{Path(P.MODEL_PATH).stem}.json"


def load_cached(vid):
    path = cache_path(vid)
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None


def build_evidence(result, k=6):
    """Most suspicious frames (above the flag threshold) as small base64 images."""
    ranked = sorted(result["frames"], key=lambda f: max(f["scores"].values()), reverse=True)
    evidence = []
    for f in ranked[:k]:
        category = max(f["scores"], key=f["scores"].get)
        score = f["scores"][category]
        if score < P.FRAME_THRESHOLD:
            continue
        buf = io.BytesIO()
        f["thumbnail"].save(buf, "JPEG", quality=70)
        evidence.append({
            "time": f["time"], "category": category, "score": round(score, 3),
            "image": "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode(),
        })
    return evidence


def run_job(job_id, url, vid, max_frames):
    job = jobs[job_id]
    job.update(status="running", message="Starting...")

    def progress(frac, msg):
        job.update(progress=round(frac, 3), message=msg)

    try:
        result = P.analyze_video(url, max_frames=max_frames, progress=progress)
        payload = P.report_to_json(result)
        payload["evidence"] = build_evidence(result)
        payload["threshold"] = P.FRAME_THRESHOLD
        payload["model"] = Path(P.MODEL_PATH).name
        cache_path(vid).write_text(json.dumps(payload), encoding="utf-8")
        job.update(status="done", progress=1.0, message="Done", result=payload)
    except Exception as e:  # report the problem to the extension instead of crashing
        job.update(status="error", error=str(e), message="Failed")
    finally:
        active.pop(vid, None)


class AnalyzeRequest(BaseModel):
    url: str
    max_frames: int = 30


@app.on_event("startup")
def warm_up():
    executor.submit(P._load)  # load CLIP + classifier now so the first video is faster


@app.get("/health")
def health():
    return {"ok": True, "model": Path(P.MODEL_PATH).name}


@app.get("/cached")
def cached(url: str):
    vid = video_id(url)
    result = load_cached(vid) if vid else None
    return {"found": result is not None, "result": result}


@app.post("/analyze")
def analyze(req: AnalyzeRequest):
    vid = video_id(req.url)
    if not vid:
        raise HTTPException(400, "This is not a YouTube video link.")

    if vid in active and jobs[active[vid]]["status"] in ("queued", "running"):
        return {"job_id": active[vid]}  # already being analyzed

    job_id = uuid.uuid4().hex
    result = load_cached(vid)
    if result:
        jobs[job_id] = {"status": "done", "progress": 1.0,
                        "message": "Loaded from cache", "result": result, "error": None}
    else:
        jobs[job_id] = {"status": "queued", "progress": 0.0,
                        "message": "Waiting...", "result": None, "error": None}
        active[vid] = job_id
        executor.submit(run_job, job_id, clean_url(vid), vid, req.max_frames)
    return {"job_id": job_id}

@app.get("/stats")
def stats(limit: int = 8):
    """Counts of every video checked so far (read from api_cache), for the popup summary."""
    from datetime import datetime
    stem = Path(P.MODEL_PATH).stem
    suffix = f"_{stem}.json"
    midnight = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
    items = []
    for path in CACHE_DIR.glob("*" + suffix):
        try:
            d = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            continue
        risk = d.get("category_risk") or {}
        top = max(risk, key=risk.get) if risk else None
        items.append({
            "id": path.name[: -len(suffix)],
            "title": d.get("title") or "",
            "score": d.get("suitability_score"),
            "level": d.get("level") or "unknown",
            "top": top,
            "time": path.stat().st_mtime,
        })
    counts = {"safe": 0, "caution": 0, "unsafe": 0}
    today = {"total": 0, "safe": 0, "caution": 0, "unsafe": 0}
    concerns = {}
    for it in items:
        if it["level"] in counts:
            counts[it["level"]] += 1
        if it["time"] >= midnight:
            today["total"] += 1
            if it["level"] in today:
                today[it["level"]] += 1
        if it["level"] != "safe" and it["top"]:
            concerns[it["top"]] = concerns.get(it["top"], 0) + 1
    items.sort(key=lambda x: x["time"], reverse=True)
    return {"model": Path(P.MODEL_PATH).name, "total": len(items), "counts": counts,
            "today": today, "concerns": concerns, "recent": items[:limit]}

@app.get("/status/{job_id}")
def status(job_id: str):
    if job_id not in jobs:
        raise HTTPException(404, "Unknown job.")
    return jobs[job_id]


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8000)