# Child Safety Video Checker

Evaluates YouTube videos for child suitability by sampling frames across the video, extracting CLIP image embeddings (`openai/clip-vit-base-patch32`), and scoring them across 8 harmful-content categories (`alcohol`, `drugs`, `weapons`, `gambling`, `nudity`, `sexy`, `smoking`, `violence`).

Includes:
- **FastAPI local server** (`api.py`) for the Chrome extension
- **Streamlit web app** (`app.py`) for direct URL analysis
- **CLI runner** (`pipeline.py`)
- **Chrome Extension** (`extension/`) for blurring/gating YouTube videos locally

## Setup

1. Create and activate a virtual environment:
   ```bash
   python -m venv venv
   # Windows
   venv\Scripts\activate
   # macOS / Linux
   source venv/bin/activate
   ```

2. Install dependencies:
   ```bash
   pip install -r requirements.txt
   ```

> **Note:** On first run, `transformers` downloads `openai/clip-vit-base-patch32` from Hugging Face.

## Usage

### Option 1: Chrome Extension + Local API Server
1. Start the local FastAPI server:
   ```bash
   python api.py
   ```
   Verify it is running at `http://127.0.0.1:8000/health`.
2. Open Chrome and go to `chrome://extensions`.
3. Enable **Developer mode**, click **Load unpacked**, and select the `extension` folder.
4. Open YouTube — the extension communicates only with your local server (`127.0.0.1:8000`).

### Option 2: Streamlit Web App
```bash
streamlit run app.py
```

### Option 3: Command Line
```bash
python pipeline.py "https://www.youtube.com/watch?v=VIDEO_ID"
```
