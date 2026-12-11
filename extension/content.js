// content.js - runs on YouTube pages.
//
// LIST pages (home / search / channel):
//   - thumbnails start BLURRED, hover previews are off, clicking a video does nothing
//   - the videos visible on screen are checked
//   - a video is unblurred and can be opened only when it is rated "safe"
//
// VIDEO pages (/watch and /shorts):
//   - a full-screen block covers the page and the video is paused until the
//     video is rated "safe". Unsafe, caution and unchecked videos stay blocked.
(() => {
  // Most videos checked at once on one screen (safety limit)
  const MAX_VISIBLE = 8;
  // true = on a watch page, also blur + block the recommended videos
  const INCLUDE_WATCH_SIDEBAR = false;
  // true  = flagged videos can be shown with a click ("Show anyway" / badge click)
  // false = a flagged video can never be uncovered (strict)
  const ALLOW_REVEAL = false;
  // true = block the video page until a safe score is known
  const GATE_WATCH_PAGE = true;

  const CARD_SELECTOR = [
    "ytd-rich-item-renderer",
    "ytd-video-renderer",
    "ytd-grid-video-renderer",
    "ytd-compact-video-renderer",
    "ytd-reel-item-renderer",
    "yt-lockup-view-model",
  ].join(",");
  const VIDEO_LINK = 'a[href*="/watch?v="], a[href*="/shorts/"]';

  const LABEL = { safe: "Safe", caution: "Caution", unsafe: "Unsafe" };

  let lastUrl = "";
  let busyUrl = null;     // URL of the watch-page video being checked
  let report = null;
  let generation = 0;     // increases on every page change, cancels old work
  let cards = [];
  let chain = Promise.resolve();   // runs card checks one after another
  let scanning = false;
  const autoCheck = true;   // checking always starts by itself
  let gateActive = false;
  let gateProgress = null;

  function mk(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  // ---------- watch-page badge ----------
  const badge = mk("div");
  badge.id = "csc-badge";
  badge.hidden = true;
  const panel = mk("div");
  panel.id = "csc-panel";
  panel.hidden = true;
  const gate = mk("div");
  gate.id = "csc-gate";
  gate.hidden = true;
  document.body.append(badge, panel, gate);

  const isVideoPage = () =>
    location.pathname === "/watch" || location.pathname.startsWith("/shorts/");

  function shouldScan() {
    return !isVideoPage() || INCLUDE_WATCH_SIDEBAR;
  }

  // Blur mode: while "csc-blur-on" is on the body, the CSS file blurs every
  // video thumbnail and hides hover previews, except cards marked "csc-ok".
  function updateBlurMode() {
    document.body.classList.toggle("csc-blur-on", shouldScan());
  }

  function setBadge(text, level) {
    badge.textContent = text;
    badge.className = level ? "csc-" + level : "";
  }

  function renderPanel(r) {
    panel.replaceChildren();
    panel.append(mk("div", "csc-title", r.verdict + " (" + r.suitability_score + "/100)"));
    Object.entries(r.category_risk)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .forEach(([name, risk]) => {
        panel.append(mk("div", "", name + ": " + Math.round(risk * 100) + "%"));
      });
    panel.append(mk("div", "csc-hint", "Click the extension icon for the full report."));
  }

  function showResult(r) {
    report = r;
    setBadge(r.verdict + " · " + r.suitability_score, r.level);
    renderPanel(r);
    applyGate(r);
  }

  // ---------- full-screen block on video pages ----------
  function pauseAllVideos() {
    document.querySelectorAll("video").forEach((v) => { if (!v.paused) v.pause(); });
  }

  function gateButton(label, fn) {
    const b = mk("button", "", label);
    b.onclick = fn;
    return b;
  }

  function showGate(kind, data) {
    if (!GATE_WATCH_PAGE) return;
    gateActive = true;
    gate.hidden = false;
    gate.replaceChildren();
    gateProgress = null;

    const box = mk("div", "csc-gate-box");
    box.append(mk("div", "csc-gate-icon", kind === "blocked" || kind === "error" ? "⛔" : "🛡"));
    const buttons = mk("div", "csc-gate-buttons");

    if (kind === "checking") {
      box.append(mk("h2", "", "Checking this video…"));
      box.append(mk("p", "", "It plays only if it is rated safe."));
      gateProgress = mk("p", "csc-gate-detail", "Starting…");
      box.append(gateProgress);
    } else if (kind === "idle") {
      box.append(mk("h2", "", "This video has not been checked"));
      box.append(mk("p", "", "It plays only if it is rated safe."));
      buttons.append(gateButton("Check this video", () => runCheck()));
    } else if (kind === "blocked") {
      box.append(mk("h2", "", "Video blocked"));
      box.append(mk("p", "", data.verdict + " (score " + data.suitability_score + "/100)"));
      const top = Object.entries(data.category_risk)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([n, r]) => n + " " + Math.round(r * 100) + "%")
        .join(" · ");
      box.append(mk("p", "csc-gate-detail", top));
      if (ALLOW_REVEAL) buttons.append(gateButton("Show anyway", () => hideGate(true)));
    } else if (kind === "error") {
      box.append(mk("h2", "", "Could not check this video"));
      box.append(mk("p", "", "It stays blocked until it has been checked."));
      box.append(mk("p", "csc-gate-detail", data || ""));
      buttons.append(gateButton("Try again", () => runCheck()));
    }
    buttons.append(gateButton("Go back", () => history.back()));
    buttons.append(gateButton("YouTube home", () => { location.href = "https://www.youtube.com/"; }));
    box.append(buttons);
    gate.append(box);
    pauseAllVideos();
  }

  function hideGate(resume) {
    gateActive = false;
    gate.hidden = true;
    if (resume) {
      const v = document.querySelector("#movie_player video") || document.querySelector("video");
      if (v) v.play().catch(() => {});
    }
  }

  function applyGate(r) {
    if (r.level === "safe") hideGate(true);
    else showGate("blocked", r);
  }

  async function runCheck() {
    const url = location.href;
    if (busyUrl === url) return;
    busyUrl = url;
    panel.hidden = true;
    setBadge("Checking… 0%", "busy");
    showGate("checking");
    try {
      const r = await CSC.analyze(url, (frac) => {
        if (location.href === url) {
          const pct = Math.round(frac * 100);
          setBadge("Checking… " + pct + "%", "busy");
          if (gateProgress) gateProgress.textContent = "Checking… " + pct + "%";
        }
      });
      if (location.href === url) showResult(r);
    } catch (e) {
      if (location.href === url) {
        report = null;
        setBadge("Check failed (click to retry)", "error");
        panel.textContent = e.message;
        panel.hidden = false;
        showGate("error", e.message);
      }
    } finally {
      if (busyUrl === url) busyUrl = null;
    }
  }

  badge.onclick = () => {
    if (busyUrl === location.href) return;
    if (report) panel.hidden = !panel.hidden;
    else runCheck();
  };

  // ---------- badges on video cards ----------
  function videoIdFromHref(href) {
    const m =
      /[?&]v=([A-Za-z0-9_-]{11})/.exec(href) ||
      /\/shorts\/([A-Za-z0-9_-]{11})/.exec(href);
    return m ? m[1] : null;
  }

  // true when at least half of the card is inside the visible window
  function isOnScreen(el) {
    if (!el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 80 || r.height < 40) return false;
    const shown = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0);
    return shown >= r.height * 0.5;
  }

  // Video cards that are on the screen now, top to bottom, left to right.
  function findVisibleCards() {
    const out = [];
    const seenIds = new Set();
    const seenEls = new Set();
    const currentId = videoIdFromHref(location.href);
    for (const a of document.querySelectorAll(VIDEO_LINK)) {
      const el = a.closest(CARD_SELECTOR);
      if (!el || seenEls.has(el)) continue;
      const id = videoIdFromHref(a.getAttribute("href") || "");
      if (!id || id === currentId || seenIds.has(id)) continue;
      if (!isOnScreen(el)) continue;
      const r = el.getBoundingClientRect();
      seenEls.add(el);
      seenIds.add(id);
      out.push({ el, id, top: r.top, left: r.left });
    }
    out.sort((a, b) =>
      Math.abs(a.top - b.top) < 20 ? a.left - b.left : a.top - b.top);
    return out.slice(0, MAX_VISIBLE);
  }

  function makeCard({ el, id }) {
    if (getComputedStyle(el).position === "static") el.style.position = "relative";
    const b = mk("div", "csc-card-badge");
    const c = {
      el, id, badge: b, state: "idle", result: null,
      url: "https://www.youtube.com/watch?v=" + id,
    };
    b.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (c.state === "idle" || c.state === "error") {
        enqueue(c, generation);
      } else if (c.state === "done" && ALLOW_REVEAL && c.result.level !== "safe") {
        const shown = c.el.classList.toggle("csc-ok");   // show or hide a flagged thumbnail
        b.textContent = doneText(c.result) + (shown ? " · shown" : "");
      }
    }, true);
    el.append(b);
    setCard(c, "idle");
    return c;
  }

  function doneText(r) {
    return (LABEL[r.level] || r.level) + " · " + Math.round(r.suitability_score);
  }

  function setCard(c, state, data) {
    c.state = state;
    const b = c.badge;
    b.className = "csc-card-badge";
    b.title = "";
    // Blocked by default. Only a "safe" result unblurs and unlocks the card.
    if (state !== "done") c.el.classList.remove("csc-ok");

    if (state === "idle") {
      b.textContent = "🛡 Check";
      b.classList.add("csc-idle");
    } else if (state === "queued") {
      b.textContent = "⏳ Waiting…";
      b.classList.add("csc-queued");
    } else if (state === "busy") {
      b.textContent = "Checking… " + Math.round((data || 0) * 100) + "%";
      b.classList.add("csc-busy");
    } else if (state === "done") {
      c.result = data;
      b.textContent = doneText(data);
      b.classList.add("csc-" + data.level);
      c.el.classList.toggle("csc-ok", data.level === "safe");
      const top = Object.entries(data.category_risk)
        .sort((p, q) => q[1] - p[1])
        .slice(0, 3)
        .map(([n, r]) => n + ": " + Math.round(r * 100) + "%")
        .join("\n");
      b.title = data.verdict + "\n" + top +
        (ALLOW_REVEAL && data.level !== "safe"
          ? "\n(Click to show or hide the thumbnail)" : "");
    } else if (state === "error") {
      b.textContent = "Failed (click to retry)";
      b.classList.add("csc-error");
      b.title = data || "";
    }
  }

  function enqueue(c, gen) {
    setCard(c, "queued");
    chain = chain.then(() => runCard(c, gen));
  }

  async function runCard(c, gen) {
    if (gen !== generation || c.state !== "queued") return;
    // scrolled away while waiting: skip it, it is picked up again if it returns
    if (!isOnScreen(c.el)) { setCard(c, "idle"); return; }
    setCard(c, "busy", 0);
    try {
      const r = await CSC.analyze(c.url, (frac) => {
        if (gen === generation) setCard(c, "busy", frac);
      });
      if (gen === generation) setCard(c, "done", r);
    } catch (e) {
      if (gen === generation) setCard(c, "error", e.message);
    }
  }

  function clearCards() {
    document.querySelectorAll(".csc-card-badge").forEach((b) => b.remove());
    // YouTube reuses these boxes for other videos, so start blocked again
    document.querySelectorAll(".csc-ok").forEach((el) => el.classList.remove("csc-ok"));
    cards = [];
  }

  // Look at what is on the screen now: badge new videos, queue unchecked ones.
  async function scan() {
    if (scanning) return;
    scanning = true;
    const gen = generation;
    try {
      const visible = findVisibleCards();
      const fresh = [];
      const current = [];
      for (const v of visible) {
        let c = cards.find((x) => x.el === v.el);
        if (c && c.id !== v.id) {          // YouTube reused this box for another video
          c.badge.remove();
          c.el.classList.remove("csc-ok");
          cards = cards.filter((x) => x !== c);
          c = null;
        }
        if (!c) {
          c = makeCard(v);
          cards.push(c);
          fresh.push(c);
        }
        current.push(c);
      }

      if (fresh.length) {                  // show results already in the cache
        const cached = await Promise.all(fresh.map((c) => CSC.cached(c.url)));
        if (gen !== generation) return;
        fresh.forEach((c, i) => { if (cached[i]) setCard(c, "done", cached[i]); });
      }

      if (autoCheck) {
        current.forEach((c) => {
          if (c.state === "idle") enqueue(c, gen);
        });
      }
    } finally {
      scanning = false;
    }
  }

  // ---------- block clicks and hover on videos that are not safe ----------
  // Returns the card when this event is on the video itself (thumbnail or a
  // link to the video) of a card that has not been rated safe.
  function blockedCard(target) {
    if (!shouldScan() || !(target instanceof Element)) return null;
    if (target.closest(".csc-card-badge")) return null;
    const card = target.closest(CARD_SELECTOR);
    if (!card || card.classList.contains("csc-ok")) return null;
    if (!card.querySelector(VIDEO_LINK)) return null;
    // Allowed: links that are not videos (channel name, etc.)
    const link = target.closest("a");
    if (link) {
      const href = link.getAttribute("href") || "";
      if (href && !/\/watch\?|\/shorts\//.test(href)) return null;
    }
    // Allowed: the "⋮" menu and other buttons
    if (target.closest(
      "button, yt-icon-button, ytd-menu-renderer, yt-button-shape, " +
      "yt-button-view-model, #menu, [role='button']"
    )) return null;
    // Everything else inside the card (thumbnail, title, text) is blocked
    return card;
  }

  // capture phase = runs before YouTube's own handlers
  ["click", "auxclick", "contextmenu"].forEach((type) => {
    window.addEventListener(type, (e) => {
      if (blockedCard(e.target)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    }, true);
  });

  // no hover previews for videos that are not safe
  ["mouseover", "mouseenter", "pointerover", "pointerenter"].forEach((type) => {
    window.addEventListener(type, (e) => {
      if (blockedCard(e.target)) e.stopImmediatePropagation();
    }, true);
  });

  // stop playback the moment it starts
  window.addEventListener("play", (e) => {
    const v = e.target;
    if (!(v instanceof HTMLVideoElement)) return;
    checkUrl();   // makes sure a freshly opened video page is blocked before it plays
    if (gateActive) v.pause();
    else if (shouldScan() && !v.closest("#movie_player")) v.pause();   // hover previews
  }, true);

  // ---------- page changes ----------
  async function onNewPage() {
    generation++;
    const gen = generation;
    clearCards();
    updateBlurMode();
    report = null;
    panel.hidden = true;

    if (isVideoPage()) {
      badge.hidden = false;
      setBadge("🛡 Check this video", "idle");
      showGate("checking");               // blocked until a safe score is known
      const cached = await CSC.cached(location.href);
      if (gen !== generation) return;
      if (cached) {
        showResult(cached);
      } else {
        runCheck();
      }
    } else {
      badge.hidden = true;
      hideGate(false);
    }
  }

  function checkUrl() {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      onNewPage();
    }
  }

  // start blocked from the very first moment
  updateBlurMode();
  checkUrl();
  document.addEventListener("yt-navigate-start", updateBlurMode);
  document.addEventListener("yt-navigate-finish", checkUrl);

  // YouTube changes pages without reloading, so also watch the URL.
  setInterval(() => {
    checkUrl();
    updateBlurMode();
    if (gateActive) pauseAllVideos();
    if (shouldScan()) {
      scan();
      // YouTube sometimes redraws a card and drops our badge: put it back.
      cards.forEach((c) => {
        if (c.el.isConnected && !c.badge.isConnected) c.el.append(c.badge);
      });
    }
  }, 1000);

  // scanning also right after scrolling stops
  let scrollTimer = null;
  window.addEventListener("scroll", () => {
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => { if (shouldScan()) scan(); }, 400);
  }, { passive: true });

  // Lets the popup jump the video to a timestamp.
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "seek") {
      const video = document.querySelector("video");
      if (video) video.currentTime = msg.time;
    }
  });
})();