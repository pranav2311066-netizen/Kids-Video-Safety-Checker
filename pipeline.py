
"""
pipeline.py

YouTube URL / local video
    -> frame_extractor
    -> CLIP image embeddings
    -> trained multi-label classifier
    -> per-frame category scores
    -> video-level risk report

Run:
    python pipeline.py "https://www.youtube.com/watch?v=XXXX"
"""

from pathlib import Path
import sys
import json

import cv2
import joblib
import numpy as np
import torch

from PIL import Image
from transformers import CLIPModel, CLIPProcessor

from frame_extractor import get_stream_url, stream_frames


# ============================================================
# SETTINGS
# ============================================================

MODEL_PATH = (
    Path(__file__).resolve().parent
    / "harmful_contents_model_v3.joblib"
)

FRAME_THRESHOLD = 0.50
RISK_FLOOR = 0.30        # category risk below this counts as nothing
SPIKE_CONFIDENT = 0.85   # a single flagged frame counts alone only if it is this sure

SAFE_CUTOFF = 80
CAUTION_CUTOFF = 55

WEIGHTS = {
    "alcohol": 0.6,
    "drugs": 0.9,
    "weapons": 0.7,
    "gambling": 0.6,
    "nudity": 1.0,
    "sexy": 0.8,
    "smoking": 0.5,
    "violence": 0.9,
}


# ============================================================
# MODEL LOADING
# ============================================================

_state = {}


def _load():
    """Load CLIP and classifier once."""

    if _state:
        return _state

    if not MODEL_PATH.exists():
        raise FileNotFoundError(
            f"Model file not found: {MODEL_PATH}"
        )

    print(f"\nLoading classifier: {MODEL_PATH.resolve()}")

    bundle = joblib.load(MODEL_PATH)

    required_keys = ["classifier", "labels", "clip_name"]

    for key in required_keys:
        if key not in bundle:
            raise KeyError(
                f"Model bundle missing required key: {key}"
            )

    device = "cuda" if torch.cuda.is_available() else "cpu"

    print("Device:", device)
    print("CLIP model:", bundle["clip_name"])
    print("Classifier labels:", bundle["labels"])

    clip = (
        CLIPModel.from_pretrained(bundle["clip_name"])
        .to(device)
        .eval()
    )

    processor = CLIPProcessor.from_pretrained(
        bundle["clip_name"]
    )

    _state.update(
        classifier=bundle["classifier"],
        labels=list(bundle["labels"]),
        clip=clip,
        proc=processor,
        device=device,
        model_path=str(MODEL_PATH.resolve()),
    )

    return _state


# ============================================================
# IMAGE EMBEDDINGS
# ============================================================

@torch.no_grad()
def _embed(images, batch_size=16, on_batch=None):
    """Generate normalized CLIP image embeddings."""

    state = _load()

    if not images:
        raise ValueError("No images supplied for embedding.")

    output = []

    for i in range(0, len(images), batch_size):

        batch = images[i:i + batch_size]

        inputs = state["proc"](
            images=batch,
            return_tensors="pt"
        )

        pixel_values = inputs["pixel_values"].to(
            state["device"]
        )

        features = state["clip"].get_image_features(
            pixel_values=pixel_values
        )

        if hasattr(features, "pooler_output"):
            features = features.pooler_output

        features = features / features.norm(
            dim=-1,
            keepdim=True
        ).clamp(min=1e-12)

        output.append(features.cpu().numpy())

        if on_batch:
            processed = min(i + batch_size, len(images))
            on_batch(processed, len(images))

    return np.vstack(output)


# ============================================================
# SCORE NORMALIZATION
# ============================================================

def _normalize_scores(scores):
    """
    Convert classifier predictions into a 2D numeric array.

    Supports the usual sklearn OneVsRestClassifier
    predict_proba output.
    """

    if isinstance(scores, list):
        scores = np.asarray(scores)

    scores = np.asarray(scores, dtype=float)

    if scores.ndim != 2:
        raise ValueError(
            f"Expected 2D prediction array, got shape {scores.shape}"
        )

    if not np.isfinite(scores).all():
        raise ValueError(
            "Classifier returned NaN or infinite probabilities."
        )

    return np.clip(scores, 0.0, 1.0)


# ============================================================
# VIDEO AGGREGATION
# ============================================================

def _aggregate(scores, times, labels):
    """
    Aggregate frame probabilities into a video report.

    Important:
    A high score is a model prediction, not proof of
    harmful content. This scoring system must be validated
    using labelled videos before deployment.
    """

    scores = _normalize_scores(scores)

    if scores.shape[0] == 0:
        raise ValueError("Cannot assess a video with zero frames.")

    if scores.shape[1] != len(labels):
        raise ValueError(
            "Classifier output columns do not match label count. "
            f"Scores: {scores.shape[1]}, labels: {len(labels)}"
        )

    if len(times) != scores.shape[0]:
        raise ValueError(
            "Frame timestamps and prediction count do not match."
        )

    categories = {}
    risk = {}

    for j, category in enumerate(labels):

        values = scores[:, j]

        flagged = values >= FRAME_THRESHOLD

        mean_score = float(np.mean(values))
        p95_score = float(np.percentile(values, 95))
        max_score = float(np.max(values))

        flagged_fraction = float(np.mean(flagged))

        flagged_times = [
            round(float(t), 1)
            for t, is_flagged in zip(times, flagged)
            if is_flagged
        ]

        categories[category] = {
            "mean": round(mean_score, 3),
            "p95": round(p95_score, 3),
            "max": round(max_score, 3),
            "flagged_pct": round(
                flagged_fraction * 100, 1
            ),
            "flagged_times": flagged_times,
        }

        # Conservative diagnostic risk:
        # p95 represents sustained higher scores.
        # max_score contributes to isolated detections.
        # flagged_fraction represents frequency.
        flagged_count = int(np.sum(flagged))
        base_risk = max(p95_score, flagged_fraction)
        # one frame does not decide the verdict, unless it is very sure
        if flagged_count >= 2 or max_score >= SPIKE_CONFIDENT:
            base_risk = max(base_risk, max_score * 0.70)
        # weak signals count as nothing
        category_risk = max(0.0, (base_risk - RISK_FLOOR) / (1.0 - RISK_FLOOR))

        risk[category] = float(
            np.clip(category_risk, 0.0, 1.0)
        )

    # Weighted category risk.
    weighted_risks = {
        category: WEIGHTS.get(category, 0.7) * value
        for category, value in risk.items()
    }

    overall_risk = max(
        weighted_risks.values(),
        default=0.0
    )

    suitability = round(
        100 * (1 - min(overall_risk, 1.0)),
        1
    )

    # Verdict wording deliberately avoids guaranteeing safety.
    if suitability >= SAFE_CUTOFF:

        verdict = (
            "No concerning content detected "
            "in sampled frames"
        )

        level = "safe"

    elif suitability >= CAUTION_CUTOFF:

        verdict = (
            "Potential concerns detected - "
            "parental review recommended"
        )

        level = "caution"

    else:

        verdict = (
            "Concerning content may be present"
        )

        level = "unsafe"

    return (
        suitability,
        verdict,
        level,
        risk,
        categories,
    )


# ============================================================
# MAIN VIDEO ANALYSIS
# ============================================================

def analyze_video(
    source,
    interval_sec=2.0,
    max_frames=60,
    method="seek",
    progress=None,
):
    """
    Analyze a YouTube URL or local video path.

    Returns:
        title
        video_id
        duration
        frames_analyzed
        suitability_score
        verdict
        level
        category_risk
        categories
        frames
    """

    def report(fraction, message):
        if progress:
            progress(fraction, message)

    # --------------------------------------------------------
    # 1. Resolve video
    # --------------------------------------------------------

    report(0.02, "Finding video stream...")

    if str(source).startswith("http"):

        stream_url, title, duration, video_id = (
            get_stream_url(source)
        )

    else:

        stream_url = str(source)
        title = Path(source).name
        duration = None
        video_id = None

    # --------------------------------------------------------
    # 2. Extract frames
    # --------------------------------------------------------

    images = []
    thumbnails = []
    times = []

    for timestamp, frame_bgr in stream_frames(
        stream_url,
        interval_sec,
        max_frames,
        duration,
        method,
    ):

        rgb = Image.fromarray(
            cv2.cvtColor(
                frame_bgr,
                cv2.COLOR_BGR2RGB
            )
        )

        images.append(rgb)

        thumbnail = rgb.copy()
        thumbnail.thumbnail((320, 320))

        thumbnails.append(thumbnail)
        times.append(float(timestamp))

        report(
            0.05 + 0.35 * min(
                len(images) / max(max_frames, 1),
                1.0
            ),
            f"Extracting frames ({len(images)})...",
        )

    if not images:
        raise RuntimeError(
            "No frames were extracted from this video. "
            "The video cannot be assessed."
        )

    print("\nFrames extracted:", len(images))

    # --------------------------------------------------------
    # 3. Load model and embed
    # --------------------------------------------------------

    report(
        0.42,
        "Loading AI model...",
    )

    state = _load()

    X = _embed(
        images,
        on_batch=lambda done, total: report(
            0.45 + 0.45 * done / total,
            f"Analyzing frames ({done}/{total})...",
        ),
    )

    # --------------------------------------------------------
    # 4. Predict category probabilities
    # --------------------------------------------------------

    report(0.93, "Scoring video...")

    raw_scores = state["classifier"].predict_proba(X)

    scores = _normalize_scores(raw_scores)

    labels = state["labels"]

    if scores.shape[1] != len(labels):
        raise RuntimeError(
            "Model label mismatch. The number of predicted "
            "categories does not match the stored labels."
        )

    # --------------------------------------------------------
    # 5. Diagnostic output
    # --------------------------------------------------------

    print("\n========== MODEL DIAGNOSTICS ==========")

    print("Model file:", state["model_path"])
    print("Labels:", labels)
    print("Frames:", len(images))
    print("Prediction shape:", scores.shape)

    for j, label in enumerate(labels):

        values = scores[:, j]

        print(
            f"{label:12s} "
            f"max={values.max():.3f} "
            f"p95={np.percentile(values, 95):.3f} "
            f"mean={values.mean():.3f} "
            f"flagged={(values >= FRAME_THRESHOLD).mean():.1%}"
        )

    print("======================================\n")

    # --------------------------------------------------------
    # 6. Aggregate video risk
    # --------------------------------------------------------

    (
        suitability,
        verdict,
        level,
        risk,
        categories,
    ) = _aggregate(
        scores,
        times,
        labels,
    )

    # --------------------------------------------------------
    # 7. Frame-level report
    # --------------------------------------------------------

    frames = []

    for i, timestamp in enumerate(times):

        frame_scores = {
            category: float(scores[i, j])
            for j, category in enumerate(labels)
        }

        frames.append(
            {
                "time": round(timestamp, 1),
                "scores": frame_scores,
                "thumbnail": thumbnails[i],
            }
        )

    report(1.0, "Analysis complete.")

    # --------------------------------------------------------
    # 8. Return report
    # --------------------------------------------------------

    return {
        "title": title,
        "video_id": video_id,
        "duration": duration,
        "frames_analyzed": len(frames),

        "suitability_score": suitability,
        "verdict": verdict,
        "level": level,

        "category_risk": {
            category: round(value, 3)
            for category, value in risk.items()
        },

        "categories": categories,
        "frames": frames,
    }


# ============================================================
# JSON REPORT
# ============================================================

def report_to_json(result):
    """Remove thumbnails before JSON serialization."""

    output = dict(result)

    output["frames"] = [
        {
            key: value
            for key, value in frame.items()
            if key != "thumbnail"
        }
        for frame in result["frames"]
    ]

    return output


# ============================================================
# COMMAND LINE
# ============================================================

if __name__ == "__main__":

    url = (
        sys.argv[1]
        if len(sys.argv) > 1
        else input("YouTube URL: ").strip()
    )

    result = analyze_video(
        url,
        interval_sec=2.0,
        max_frames=60,
        method="seek",
        progress=lambda fraction, message: print(
            f"[{fraction:4.0%}] {message}"
        ),
    )

    print("\n========== VIDEO REPORT ==========")

    print("Title:", result["title"])
    print("Frames analyzed:", result["frames_analyzed"])

    print(
        "Suitability score:",
        result["suitability_score"],
        "/100",
    )

    print("Verdict:", result["verdict"])

    print("\nCategory report:")

    print(
        json.dumps(
            result["categories"],
            indent=2,
        )
    )

    with open(
        "analysis_report.json",
        "w",
        encoding="utf-8",
    ) as file:

        json.dump(
            report_to_json(result),
            file,
            indent=2,
        )

    print("\nReport saved to analysis_report.json")
