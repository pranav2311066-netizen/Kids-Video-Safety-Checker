import math
import os
import re

import cv2
import yt_dlp


def get_stream_url(youtube_url, max_height=480):
    """Resolve a YouTube URL to a direct video stream URL without downloading."""
    opts = {
        "quiet": True,
        "no_warnings": True,
        "skip_download": True,
        "noplaylist": True,
        # Prefer direct HTTPS MP4 (H.264 first for broad OpenCV/FFmpeg compatibility)
        "format": (
            f"bestvideo[height<={max_height}][ext=mp4][vcodec^=avc1][protocol=https]/"
            f"bestvideo[height<={max_height}][ext=mp4][protocol=https]/"
            f"best[height<={max_height}][protocol=https]/"
            f"best[height<={max_height}]"
        ),
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(youtube_url, download=False)

    if not info:
        raise RuntimeError("Could not extract video info.")

    if "entries" in info:
        entries = [e for e in info["entries"] if e]
        if not entries:
            raise RuntimeError("No playable entries found for this URL.")
        info = entries[0]

    stream_url = info.get("url")
    if not stream_url and info.get("requested_formats"):
        stream_url = info["requested_formats"][0].get("url")
    if not stream_url:
        raise RuntimeError("No direct stream URL found in extracted metadata.")

    return stream_url, info.get("title"), info.get("duration"), info.get("id")


def plan_targets(duration, interval_sec, max_frames):
    """Pick timestamps (seconds) spread across the WHOLE video.

    Short videos use `interval_sec`; long videos stretch the interval so that
    `max_frames` frames still cover the full length. Each target sits in the
    middle of its slot, which avoids black intro/outro frames at 0s.
    """
    interval = interval_sec
    if duration and duration > 0:
        interval = max(interval_sec, duration / max_frames)
    targets = [interval * (k + 0.5) for k in range(max_frames)]
    if duration and duration > 0:
        targets = [t for t in targets if t < duration]
    return targets


def stream_frames(source, interval_sec=2.0, max_frames=30, duration=None, method="seek"):
    """Yield (timestamp_sec, frame) spread across the whole video.

    source:  direct stream URL (or a local video path)
    method:  "seek"       jump to each timestamp (fast on long videos)
             "sequential" read the stream from start to end (slower but more reliable)
    """
    cap = cv2.VideoCapture(source)
    try:
        if not cap.isOpened():
            raise RuntimeError("Could not open the video stream.")

        fps = cap.get(cv2.CAP_PROP_FPS)
        if not math.isfinite(fps) or fps <= 0 or fps > 240:
            fps = 30.0

        if not duration:  # fall back to the stream's own frame count
            n = cap.get(cv2.CAP_PROP_FRAME_COUNT)
            if math.isfinite(n) and n > 0:
                duration = n / fps

        targets = plan_targets(duration, interval_sec, max_frames)
        yielded = 0

        if method == "seek":
            for t in targets:
                cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000)
                ok, frame = cap.read()
                if not ok:
                    print(f"Warning: could not read a frame at {t:.1f}s, skipping.")
                    continue
                yield t, frame
                yielded += 1
        else:
            target_idx = [int(t * fps) for t in targets]
            j, idx = 0, 0
            while j < len(target_idx):
                if not cap.grab():  # end of stream
                    break
                if idx >= target_idx[j]:
                    ok, frame = cap.retrieve()
                    if ok:
                        yield idx / fps, frame
                        yielded += 1
                    j += 1
                idx += 1

        if yielded == 0:
            raise RuntimeError(
                "No frames could be read. Try method='sequential' or another video."
            )
    finally:
        cap.release()


def safe_name(text):
    """Make a string safe to use as a folder name."""
    return re.sub(r"[^A-Za-z0-9_-]+", "_", text or "video").strip("_") or "video"


def save_frame(frame, out_dir, number, timestamp):
    """Save one frame as a JPEG named by order and timestamp. Returns the path."""
    path = os.path.join(out_dir, f"frame_{number:04d}_{timestamp:.1f}s.jpg")
    if not cv2.imwrite(path, frame):
        raise RuntimeError(f"Failed to write {path}")
    return path


def extract_and_save(youtube_url, output_root="frames", interval_sec=2.0, max_frames=30, method="seek"):
    """Sample frames from a YouTube video and save them as JPEG files."""
    stream_url, title, duration, video_id = get_stream_url(youtube_url)

    # One subfolder per video, e.g. frames/dQw4w9WgXcQ/
    out_dir = os.path.join(output_root, safe_name(video_id))
    os.makedirs(out_dir, exist_ok=True)

    print(f"Video: {title} ({duration}s)")
    print(f"Saving frames to: {os.path.abspath(out_dir)}")

    saved = []
    for n, (t, frame) in enumerate(
        stream_frames(stream_url, interval_sec, max_frames, duration, method), start=1
    ):
        path = save_frame(frame, out_dir, n, t)
        saved.append((t, path))
        print(f"Saved frame {n} at {t:.1f}s -> {path}")

    print(f"Done. {len(saved)} frames saved.")
    return saved


if __name__ == "__main__":
    url = input("YouTube URL: ").strip().strip("\"'")
    if not url:
        raise SystemExit("Please enter a valid YouTube URL.")
    extract_and_save(url, output_root="frames", interval_sec=2, max_frames=30, method="seek")