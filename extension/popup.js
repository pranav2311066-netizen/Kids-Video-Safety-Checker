
const $ = (id) => document.getElementById(id);
let tab = null;
let activePane = "summary";

function isVideoUrl(url) {
  return /^https:\/\/(www\.|m\.)?youtube\.com\/(watch|shorts\/)/.test(url || "");
}

function seek(time) {
  if (!tab) return;
  chrome.tabs.sendMessage(tab.id, { type: "seek", time }, () => void chrome.runtime.lastError);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// ---------- Collapsible toggle tabs ----------
function showPane(name) {
  // Clicking an already-open pane closes it.
  activePane = activePane === name ? null : name;

  $("paneSummary").hidden = activePane !== "summary";
  $("paneVideo").hidden = activePane !== "video";

  $("tabSummary").classList.toggle("active", activePane === "summary");
  $("tabVideo").classList.toggle("active", activePane === "video");

  $("tabSummary").setAttribute("aria-expanded", String(activePane === "summary"));
  $("tabVideo").setAttribute("aria-expanded", String(activePane === "video"));
}

const pct = (n, total) => total ? Math.round((n / total) * 100) : 0;

// ---------- Summary dashboard ----------
function renderStats(d) {
  $("statsError").hidden = true;
  $("statsBody").hidden = false;

  const total = Number(d.total || 0);
  const counts = d.counts || {};

  const safe = Number(counts.safe || 0);
  const caution = Number(counts.caution || 0);
  const unsafe = Number(counts.unsafe || 0);

  $("stTotal").textContent = total;
  $("stSafe").textContent = safe;
  $("stCaution").textContent = caution;
  $("stUnsafe").textContent = unsafe;

  $("lblSafe").textContent = `Safe (${pct(safe, total)}%)`;
  $("lblCaution").textContent = `Caution (${pct(caution, total)}%)`;
  $("lblUnsafe").textContent = `Unsafe (${pct(unsafe, total)}%)`;

  // Stacked distribution bar
  const stacked = $("stBar");
  stacked.replaceChildren();

  if (total > 0) {
    [["safe", safe], ["caution", caution], ["unsafe", unsafe]].forEach(([level, n]) => {
      if (!n) return;

      const segment = el("div", `seg ${level}`);
      segment.style.width = `${(n / total) * 100}%`;
      segment.title = `${level}: ${n}`;
      stacked.append(segment);
    });
  }

  // Donut chart
  const donut = $("safetyDonut");
  $("donutTotal").textContent = total;

  if (!total) {
    donut.style.background = "#e8eaed";
  } else {
    const safeEnd = safe / total * 100;
    const cautionEnd = (safe + caution) / total * 100;

    donut.style.background = `conic-gradient(
      #1a7f37 0% ${safeEnd}%,
      #b7791f ${safeEnd}% ${cautionEnd}%,
      #c62828 ${cautionEnd}% 100%
    )`;
  }

  // Donut legend
  const legend = $("safetyLegend");
  legend.replaceChildren();

  [
    ["Safe", safe, "#1a7f37"],
    ["Caution", caution, "#b7791f"],
    ["Unsafe", unsafe, "#c62828"]
  ].forEach(([label, value, color]) => {
    const line = el("div");
    const marker = el("i");

    marker.style.background = color;

    line.append(
      marker,
      document.createTextNode(
        `${label}: ${value} (${pct(value, total)}%)`
      )
    );

    legend.append(line);
  });

  // Verdict breakdown chart
  const chart = $("verdictChart");
  chart.replaceChildren();

  const maxCount = Math.max(safe, caution, unsafe, 1);

  [
    ["Safe", safe, "safe"],
    ["Caution", caution, "caution"],
    ["Unsafe", unsafe, "unsafe"]
  ].forEach(([label, value, level]) => {
    const column = el("div", "verdict-column");
    const valueLabel = el("div", "verdict-value", value);
    const track = el("div", "verdict-track");
    const bar = el("div", `verdict-bar ${level}`);
    const categoryLabel = el("div", "verdict-label", label);
    const percentage = el("div", "verdict-percent", `${pct(value, total)}%`);

    bar.style.height = `${(value / maxCount) * 100}%`;
    bar.title = `${label}: ${value} videos`;

    track.append(bar);
    column.append(valueLabel, track, categoryLabel, percentage);
    chart.append(column);
  });

  // Today's summary
  const today = d.today || {};

  $("stToday").textContent =
    `Today: ${today.total || 0} checked · ${today.safe || 0} safe · ` +
    `${today.caution || 0} caution · ${today.unsafe || 0} unsafe`;

  $("stModel").textContent = "Model: " + (d.model || "Unknown");

  $("stEmpty").hidden = total > 0;
  $("stDetails").hidden = total === 0;

  // Recently checked videos
  const recent = $("stRecent");
  recent.replaceChildren();

  (d.recent || []).forEach((video) => {
    const row = el("div", "row");

    row.append(
      el("span", "dot " + video.level),
      el("span", "title", video.title || video.id || "Untitled video"),
      el(
        "span",
        "sc",
        video.score === null || video.score === undefined
          ? ""
          : Math.round(video.score)
      )
    );

    row.title = video.level || "";

    row.onclick = () => {
      if (video.id) {
        chrome.tabs.create({
          url: "https://www.youtube.com/watch?v=" + video.id
        });
      }
    };

    recent.append(row);
  });
}

async function loadStats() {
  const response = await CSC.call("/stats");

  if (!response.ok) {
    $("statsBody").hidden = true;
    $("statsError").hidden = false;

    const notRunning =
      /failed to fetch|no response|could not establish/i.test(response.error || "");

    $("statsError").textContent = notRunning
      ? "Local server is not running. Start it with: python api.py"
      : "Could not load summary (" + response.error + ").";

    return;
  }

  renderStats(response.data);
}

// ---------- Current video report ----------
function render(report) {
  $("result").hidden = false;

  $("verdict").className = "verdict " + report.level;
  $("verdictText").textContent = report.verdict;
  $("score").textContent = report.suitability_score + " / 100";

  // Category risk bars
  const categories = $("cats");
  categories.replaceChildren();

  Object.entries(report.category_risk || {})
    .sort((a, b) => b[1] - a[1])
    .forEach(([name, risk]) => {
      const row = el("div", "cat");
      row.append(el("span", "name", name));

      const track = el("div", "bar");
      const fill = el("div", risk >= 0.5 ? "hot" : "");

      fill.style.width = Math.min(Math.max(risk, 0), 1) * 100 + "%";
      track.append(fill);

      row.append(track, el("span", "pct", Math.round(risk * 100) + "%"));
      categories.append(row);
    });

  // Frame timeline
  const timeline = $("timeline");
  timeline.replaceChildren();

  (report.frames || []).forEach((frame) => {
    const scores = Object.values(frame.scores || {});
    const worst = scores.length ? Math.max(...scores) : 0;

    const bar = el("div", worst >= report.threshold ? "hot" : "");
    bar.style.height = Math.max(worst, 0.04) * 100 + "%";
    bar.title = CSC.fmtTime(frame.time) + " (" + Math.round(worst * 100) + "%)";
    bar.onclick = () => seek(frame.time);

    timeline.append(bar);
  });

  // Evidence thumbnails
  const evidence = $("evidence");
  evidence.replaceChildren();

  if (!(report.evidence || []).length) {
    evidence.append(el("div", "muted", "No frames crossed the flag threshold."));
  }

  (report.evidence || []).forEach((item) => {
    const figure = el("figure");
    const image = document.createElement("img");

    image.src = item.image;
    image.alt = "Flagged video frame";

    figure.append(
      image,
      el("figcaption", "", CSC.fmtTime(item.time) + " " + item.category)
    );

    figure.onclick = () => seek(item.time);
    evidence.append(figure);
  });

  $("meta").textContent =
    report.frames_analyzed + " frames analyzed, model: " + (report.model || "");
}

// ---------- Analyze video ----------
async function runCheck() {
  $("check").disabled = true;
  $("error").hidden = true;
  $("progressWrap").hidden = false;
  $("progressBar").style.width = "0%";

  try {
    const report = await CSC.analyze(tab.url, (fraction, message) => {
      $("progressBar").style.width = Math.round(fraction * 100) + "%";
      $("progressMsg").textContent = message || "";
    });

    $("progressWrap").hidden = true;
    $("progressMsg").textContent = "";

    render(report);
    loadStats();
  } catch (error) {
    $("progressWrap").hidden = true;
    $("progressMsg").textContent = "";

    $("error").textContent = error.message;
    $("error").hidden = false;
  } finally {
    $("check").disabled = false;
  }
}

// ---------- Initialize popup ----------
(async function init() {
  $("tabSummary").onclick = () => showPane("summary");
  $("tabVideo").onclick = () => showPane("video");

  // Start with Summary open
  activePane = null;
  showPane("summary");

  loadStats();

  [tab] = await chrome.tabs.query({
    active: true,
    currentWindow: true
  });

  if (!tab || !isVideoUrl(tab.url)) {
    $("notVideo").hidden = false;
    return;
  }

  $("controls").hidden = false;
  $("check").onclick = runCheck;

  const cachedReport = await CSC.cached(tab.url);
  if (cachedReport) render(cachedReport);
})();
