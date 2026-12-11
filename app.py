"""
app.py - the website (Streamlit).
Run with:  streamlit run app.py
"""
import json

import pandas as pd
import streamlit as st

import pipeline

st.set_page_config(page_title="Child Safety Video Checker", page_icon="🛡️",
                   layout="wide")

st.title("🛡️ Child Safety Video Checker")
st.caption("Paste a YouTube link. The AI samples frames across the video and "
           "scores them for 8 types of harmful content.")

# ---------------------------------------------------------------- sidebar
with st.sidebar:
    st.header("Settings")
    max_frames = st.slider("Frames to analyze", 10, 60, 30, step=5,
                           help="More frames = more thorough but slower.")
    interval = st.slider("Minimum seconds between frames", 1.0, 10.0, 2.0, step=0.5)
    pipeline.FRAME_THRESHOLD = st.slider(
        "Flag threshold", 0.1, 0.9, pipeline.FRAME_THRESHOLD, step=0.05,
        help="A frame is flagged for a category when its score is above this.")
    method = st.radio("Frame reading method", ["seek", "sequential"],
                      help="Use 'sequential' if 'seek' fails on a video.")

# ---------------------------------------------------------------- input
url = st.text_input("YouTube URL", placeholder="https://www.youtube.com/watch?v=...")
go = st.button("Analyze video", type="primary", disabled=not url.strip())

if go:
    bar = st.progress(0.0, text="Starting...")
    try:
        result = pipeline.analyze_video(
            url.strip(), interval_sec=interval, max_frames=max_frames,
            method=method,
            progress=lambda f, m: bar.progress(min(f, 1.0), text=m),
        )
        st.session_state["result"] = result
    except Exception as e:  # show a readable message instead of a crash
        st.session_state.pop("result", None)
        st.error(f"Could not analyze this video: {e}")
    finally:
        bar.empty()

# ---------------------------------------------------------------- results
result = st.session_state.get("result")
if result:
    st.divider()
    st.subheader(result["title"] or "Video")

    # Verdict banner + headline numbers
    banner = {"safe": st.success, "caution": st.warning, "unsafe": st.error}
    banner[result["level"]](f"**{result['verdict']}**")

    c1, c2, c3 = st.columns(3)
    c1.metric("Suitability score", f"{result['suitability_score']} / 100")
    c2.metric("Frames analyzed", result["frames_analyzed"])
    if result["duration"]:
        c3.metric("Video length", f"{int(result['duration'] // 60)}m "
                                  f"{int(result['duration'] % 60)}s")

    # Per-category risk
    st.subheader("Risk by category")
    left, right = st.columns(2)
    cats = list(result["category_risk"])
    for i, cat in enumerate(cats):
        info = result["categories"][cat]
        col = left if i % 2 == 0 else right
        with col:
            st.write(f"**{cat.capitalize()}** - risk "
                     f"{result['category_risk'][cat]:.0%}, flagged in "
                     f"{info['flagged_pct']}% of frames")
            st.progress(min(result["category_risk"][cat], 1.0))

    # Timeline
    st.subheader("Timeline")
    df = pd.DataFrame(
        [f["scores"] for f in result["frames"]],
        index=[f["time"] for f in result["frames"]],
    )
    df.index.name = "seconds"
    st.line_chart(df)

    # Flagged frames
    st.subheader("Flagged moments")
    flagged = []
    for f in result["frames"]:
        hits = [c for c, s in f["scores"].items() if s >= pipeline.FRAME_THRESHOLD]
        if hits:
            flagged.append((f, hits))

    if not flagged:
        st.info("No frames crossed the flag threshold.")
    else:
        # Show the most serious frames first
        flagged.sort(key=lambda x: max(x[0]["scores"].values()), reverse=True)
        cols = st.columns(4)
        for i, (f, hits) in enumerate(flagged[:12]):
            with cols[i % 4]:
                st.image(f["thumbnail"],
                         caption=f"{f['time']}s - {', '.join(hits)}")

    # Download
    st.download_button(
        "Download full report (JSON)",
        data=json.dumps(pipeline.report_to_json(result), indent=2),
        file_name="video_report.json", mime="application/json",
    )