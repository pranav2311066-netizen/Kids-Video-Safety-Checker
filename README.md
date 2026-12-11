# Kids Video Safety Checker

Checks YouTube videos for child suitability. It samples frames across the video, extracts CLIP image embeddings (`openai/clip-vit-base-patch32`), and scores them across 8 harmful-content categories: alcohol, drugs, weapons, gambling, nudity, sexy, smoking and violence.

In the browser, videos are blurred and blocked until they are rated safe.

Includes:
- **FastAPI local server** (`api.py`) used by the browser extension
- **Streamlit web app** (`app.py`) for direct URL analysis
- **CLI runner** (`pipeline.py`)
- **Browser extension** (`extension/`) for Microsoft Edge and Chrome

## Requirements
- Python 3.x (tested with: [your version])
- Internet connection: the model is downloaded from Hugging Face on first run, and the server fetches video frames from YouTube
- [Add ffmpeg / other tools here if needed]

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

 **Tip:** If video checks start failing, update yt-dlp: `pip install -U yt-dlp`

## Usage

### Option 1: Browser extension + local server
1. Start the local server:
   ```bash
   python api.py
   ```
   Check that it runs at `http://127.0.0.1:8000/health`.
2. Edge: open `edge://extensions`. Chrome: open `chrome://extensions`.
3. Turn on **Developer mode**, click **Load unpacked**, and select the `extension` folder.
4. Open YouTube. The extension talks only to your local server (`127.0.0.1:8000`).

If the server is not running, videos stay blocked by design.

### Option 2: Streamlit web app
```bash
streamlit run app.py
```

### Option 3: Command line
```bash
python pipeline.py "https://www.youtube.com/watch?v=VIDEO_ID"
```

## Privacy
The extension sends video addresses only to your own computer. It does not send data to the developer or any third party. See [PRIVACY.md](PRIVACY.md).

## Disclaimer
AI ratings can be wrong. This tool is an extra layer of help, not a replacement for parental supervision. It is not affiliated with or endorsed by YouTube or Google.
