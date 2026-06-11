const generatedAt = document.getElementById("generatedAt");
const exportButton = document.getElementById("exportButton");
const pageTitle = document.getElementById("pageTitle");
const pageUrl = document.getElementById("pageUrl");
const totalRequests = document.getElementById("totalRequests");
const candidateCount = document.getElementById("candidateCount");
const conclusionBox = document.getElementById("conclusionBox");
const conclusion = document.getElementById("conclusion");
const candidateList = document.getElementById("candidateList");
const tsCount = document.getElementById("tsCount");
const tsRange = document.getElementById("tsRange");
const tsInterval = document.getElementById("tsInterval");
const tsSessionParams = document.getElementById("tsSessionParams");
const tsPattern = document.getElementById("tsPattern");
const playlistCaptured = document.getElementById("playlistCaptured");
const playlistContentType = document.getElementById("playlistContentType");
const playlistSize = document.getElementById("playlistSize");
const playlistReadAttempted = document.getElementById("playlistReadAttempted");
const playlistBodyRead = document.getElementById("playlistBodyRead");
const playlistBodyLength = document.getElementById("playlistBodyLength");
const playlistExtM3u = document.getElementById("playlistExtM3u");
const playlistEndList = document.getElementById("playlistEndList");
const playlistKey = document.getElementById("playlistKey");
const playlistEncryption = document.getElementById("playlistEncryption");
const playlistSegments = document.getElementById("playlistSegments");
const playlistDuration = document.getElementById("playlistDuration");
const playlistBase64 = document.getElementById("playlistBase64");
const playlistReadError = document.getElementById("playlistReadError");

let currentReport = null;

document.addEventListener("DOMContentLoaded", loadReport);
exportButton.addEventListener("click", exportReport);

async function loadReport() {
  const response = await sendMessage({ type: "report:get" });
  if (!response.ok || !response.report) {
    generatedAt.textContent = "未找到报告，请先在课程页面完成一次探测。";
    renderEmpty();
    return;
  }

  currentReport = response.report;
  exportButton.disabled = false;
  renderReport(currentReport);
}

function renderReport(report) {
  generatedAt.textContent = `生成时间：${formatTime(report.generatedAt)}`;
  pageTitle.textContent = report.page.title || "未读取标题";
  pageUrl.textContent = report.page.url || "-";
  totalRequests.textContent = String(report.summary.totalRequests || 0);
  candidateCount.textContent = String(report.summary.candidateCount || 0);
  conclusion.textContent = report.summary.conclusion || "-";
  renderPlaylistAnalysis(report.summary.playlistAnalysis || {});
  renderTsStats(report.summary.tsSegmentStats || {});

  conclusionBox.classList.remove("good", "warn", "bad");
  if ((report.summary.conclusion || "").includes("未检测到播放清单级加密")) {
    conclusionBox.classList.add("good");
  } else if ((report.summary.conclusion || "").includes("加密声明")) {
    conclusionBox.classList.add("bad");
  } else {
    conclusionBox.classList.add("warn");
  }

  const candidates = report.candidates || [];
  if (candidates.length === 0) {
    renderEmpty();
    return;
  }

  candidateList.replaceChildren(...candidates.map(renderCandidate));
}

function renderCandidate(candidate) {
  const card = document.createElement("article");
  card.className = "candidate";

  const head = document.createElement("div");
  head.className = "candidateHead";

  const url = document.createElement("div");
  url.className = "url";
  url.textContent = candidate.url || "-";

  const score = document.createElement("div");
  score.className = "score";
  score.textContent = `可信度 ${candidate.confidence || 0}`;

  head.append(url, score);

  const meta = document.createElement("div");
  meta.className = "meta";
  meta.append(
    metaItem("方法", candidate.method || "-"),
    metaItem("类型", candidate.resourceType || "-"),
    metaItem("状态码", valueOrDash(candidate.status)),
    metaItem("Content-Type", candidate.contentType || "-"),
    metaItem("大小", formatBytes(candidate.receivedSize || candidate.contentLength)),
    metaItem("开始时间", formatTime(candidate.startedAt)),
    metaItem("TS 编号", candidate.tsSegment && Number.isFinite(candidate.tsSegment.sequenceNumber) ? String(candidate.tsSegment.sequenceNumber) : "-"),
    metaItem("会话参数", candidate.tsSegment && candidate.tsSegment.sessionParamNames.length ? candidate.tsSegment.sessionParamNames.join(", ") : "-")
  );

  const reasons = document.createElement("ul");
  reasons.className = "reasons";
  for (const reason of candidate.reasons || []) {
    const item = document.createElement("li");
    item.textContent = reason;
    reasons.append(item);
  }

  if (candidate.isConsecutiveSimilar) {
    const item = document.createElement("li");
    item.textContent = "属于连续重复的相似 URL 请求";
    reasons.append(item);
  }

  card.append(head, meta, reasons);
  return card;
}

function renderTsStats(stats) {
  tsCount.textContent = String(stats.count || 0);
  tsRange.textContent =
    Number.isFinite(stats.minSequenceNumber) && Number.isFinite(stats.maxSequenceNumber)
      ? `${stats.minSequenceNumber} - ${stats.maxSequenceNumber}`
      : "-";
  tsInterval.textContent = Number.isFinite(stats.averageIntervalMs)
    ? `${(stats.averageIntervalMs / 1000).toFixed(1)} 秒`
    : "-";
  tsSessionParams.textContent = stats.sessionParamNames && stats.sessionParamNames.length
    ? stats.sessionParamNames.join(", ")
    : "-";
  tsPattern.textContent = stats.commonPathPattern || "-";
}

function renderPlaylistAnalysis(analysis) {
  playlistCaptured.textContent = analysis.captured ? "已捕获" : "未捕获";
  playlistContentType.textContent = analysis.contentType || "-";
  playlistSize.textContent = formatBytes(analysis.responseSize);
  playlistReadAttempted.textContent = formatBoolean(analysis.bodyReadAttempted);
  playlistBodyRead.textContent = formatBoolean(analysis.bodyRead);
  playlistBodyLength.textContent = Number.isFinite(analysis.bodyLength)
    ? `${analysis.bodyLength} 字符`
    : "-";
  playlistExtM3u.textContent = formatBoolean(analysis.hasExtM3u);
  playlistEndList.textContent = formatBoolean(analysis.hasEndList);
  playlistKey.textContent = formatBoolean(analysis.hasExtXKey);
  playlistEncryption.textContent =
    analysis.encryptionMethods && analysis.encryptionMethods.length
      ? analysis.encryptionMethods.join(", ")
      : "-";
  playlistSegments.textContent = Number.isFinite(analysis.segmentCount)
    ? String(analysis.segmentCount)
    : "-";
  playlistDuration.textContent = Number.isFinite(analysis.totalDurationSeconds)
    ? `${formatDuration(analysis.totalDurationSeconds)}`
    : "-";
  playlistBase64.textContent = analysis.base64Encoded === null || analysis.base64Encoded === undefined
    ? "-"
    : formatBoolean(analysis.base64Encoded);
  playlistReadError.textContent = analysis.bodyReadError || "-";
}

function metaItem(label, value) {
  const wrapper = document.createElement("div");
  const labelNode = document.createElement("span");
  const valueNode = document.createElement("strong");
  labelNode.textContent = label;
  valueNode.textContent = value;
  wrapper.append(labelNode, valueNode);
  return wrapper;
}

function renderEmpty() {
  const empty = document.createElement("div");
  empty.className = "empty";
  empty.textContent = "没有可展示的候选资源。";
  candidateList.replaceChildren(empty);
}

function exportReport() {
  if (!currentReport) {
    return;
  }

  const blob = new Blob([JSON.stringify(currentReport, null, 2)], {
    type: "application/json"
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `xiaoe-media-probe-${Date.now()}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

function sendMessage(payload) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(payload, (response) => {
      const error = chrome.runtime.lastError;
      if (error) {
        resolve({ ok: false, error: error.message });
      } else {
        resolve(response || { ok: false, error: "没有收到后台响应。" });
      }
    });
  });
}

function formatBytes(value) {
  if (!Number.isFinite(value) || value <= 0) {
    return "-";
  }

  const units = ["B", "KB", "MB", "GB"];
  let size = value;
  let unitIndex = 0;
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }
  return `${size.toFixed(size >= 10 || unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
}

function formatTime(value) {
  if (!value) {
    return "-";
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return date.toLocaleString();
}

function valueOrDash(value) {
  return value === null || value === undefined || value === "" ? "-" : String(value);
}

function formatBoolean(value) {
  return value ? "是" : "否";
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds)) {
    return "-";
  }
  const rounded = Math.round(seconds);
  const minutes = Math.floor(rounded / 60);
  const rest = rounded % 60;
  return `${minutes}分${String(rest).padStart(2, "0")}秒`;
}
