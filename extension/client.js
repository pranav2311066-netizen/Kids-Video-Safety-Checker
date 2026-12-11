// client.js - shared by popup.js and content.js.
const CSC = {
  call(path, method, body) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: "api", path, method, body }, (res) => {
        const err = chrome.runtime.lastError;
        if (err || !res) resolve({ ok: false, error: err ? err.message : "No response" });
        else resolve(res);
      });
    });
  },

  // Returns the cached report for this video, or null. Never throws.
  async cached(url) {
    const res = await this.call("/cached?url=" + encodeURIComponent(url));
    return res.ok && res.data.found ? res.data.result : null;
  },

  // Starts (or reuses) an analysis and polls until it finishes.
  async analyze(url, onProgress) {
    const health = await this.call("/health");
    if (!health.ok) {
      throw new Error("Local server is not running. Start it with: python api.py");
    }
    const start = await this.call("/analyze", "POST", { url });
    if (!start.ok) throw new Error(start.error);

    const jobId = start.data.job_id;
    while (true) {
      await new Promise((r) => setTimeout(r, 1500));
      const st = await this.call("/status/" + jobId);
      if (!st.ok) throw new Error(st.error);
      const job = st.data;
      if (onProgress) onProgress(job.progress, job.message);
      if (job.status === "done") return job.result;
      if (job.status === "error") throw new Error(job.error || "Analysis failed");
    }
  },

  fmtTime(sec) {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return m + ":" + String(s).padStart(2, "0");
  },
};