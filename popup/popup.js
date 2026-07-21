const startButton = document.getElementById("startButton");
const stopButton = document.getElementById("stopButton");
const transcriptButton = document.getElementById("transcriptButton");
const stopTaskButton = document.getElementById("stopTaskButton");
const openOutputButton = document.getElementById("openOutputButton");
const rangeLimited = document.getElementById("rangeLimited");
const rangeFull = document.getElementById("rangeFull");
const outputTranscript = document.getElementById("outputTranscript");
const outputAudioOnly = document.getElementById("outputAudioOnly");
const modelSelect = document.getElementById("modelSelect");
const stateText = document.getElementById("stateText");
const pageTitle = document.getElementById("pageTitle");
const timer = document.getElementById("timer");
const taskPhase = document.getElementById("taskPhase");
const outputDir = document.getElementById("outputDir");
const currentStep = document.getElementById("currentStep");
const progressValue = document.getElementById("progressValue");
const captureSummary = document.getElementById("captureSummary");
const captureLastStatus = document.getElementById("captureLastStatus");
const message = document.getElementById("message");

let startedAt = null;
let timerId = null;
let activeTabId = null;
let statusPollId = null;
let lastOutputDir = "";

document.addEventListener("DOMContentLoaded", () => {
  updateOutputModeControls();
  refreshStatus();
  refreshTranscriptStatus();
  statusPollId = setInterval(refreshTranscriptStatus, 2500);
});
window.addEventListener("unload", () => {
  if (statusPollId) {
    clearInterval(statusPollId);
  }
});

startButton.addEventListener("click", startProbe);
stopButton.addEventListener("click", stopProbe);
transcriptButton.addEventListener("click", startTranscript);
stopTaskButton.addEventListener("click", stopTranscript);
openOutputButton.addEventListener("click", showOutputPath);
if (outputTranscript) {
  outputTranscript.addEventListener("change", updateOutputModeControls);
}
if (outputAudioOnly) {
  outputAudioOnly.addEventListener("change", updateOutputModeControls);
}

async function startProbe() {
  setBusy(true);
  setMessage("正在附加 debugger 并启用 Network 监听...");

  const response = await sendMessage({ type: "probe:start" });
  setBusy(false);

  if (!response.ok) {
    setMessage(response.error, true);
    return;
  }

  activeTabId = response.tabId;
  startedAt = response.startedAt ? new Date(response.startedAt) : new Date();
  pageTitle.textContent = response.pageTitle || "当前页面";
  setRunning(true);
  setMessage("请刷新当前课程页面，然后点击播放 10 至 20 秒，以捕获播放初始化请求。");
}

async function stopProbe() {
  setBusy(true);
  setMessage("正在整理请求并生成本地报告...");

  const response = await sendMessage({
    type: "probe:stop",
    tabId: activeTabId
  });
  setBusy(false);

  if (!response.ok) {
    setMessage(response.error, true);
    return;
  }

  setRunning(false);
  setMessage(`报告已生成：${response.conclusion}`);
}

async function startTranscript() {
  const fullMode = Boolean(rangeFull && rangeFull.checked);
  const audioOnly = Boolean(outputAudioOnly && outputAudioOnly.checked);
  if (fullMode) {
    const confirmed = window.confirm(
      audioOnly
        ? "完整视频音频提取可能耗时较久，并会占用本机磁盘。确认要处理完整视频吗？"
        : "完整视频转写可能耗时很久，并会持续占用本机磁盘和 CPU。确认要处理完整视频吗？"
    );
    if (!confirmed) {
      setMessage("已取消完整视频任务。");
      return;
    }
  }

  setMessage("正在确认本地服务；如未启动会尝试自动启动...");
  setTranscriptBusy(true);

  const response = await sendMessage({
    type: "transcript:start",
    options: {
      model: modelSelect.value || "base",
      language: "zh-CN",
      processingMode: fullMode ? "full" : "test_2min",
      outputMode: audioOnly ? "audio_only" : "transcript",
      testDurationSeconds: fullMode ? null : 120
    }
  });

  if (!response.ok) {
    setTranscriptBusy(false);
    setMessage(response.error, true);
    return;
  }

  activeTabId = response.tabId;
  startedAt = response.startedAt ? new Date(response.startedAt) : new Date();
  pageTitle.textContent = response.pageTitle || "当前页面";
  setRunning(true);
  taskPhase.textContent = "等待捕获播放清单";
  setMessage(audioOnly
    ? "请刷新当前课程页面，然后点击播放 5 至 10 秒。捕获到媒体入口后会自动提取音频。"
    : "请刷新当前课程页面，然后点击播放 5 至 10 秒。捕获到未声明加密的完整清单后会自动提交本地任务。"
  );
}

async function stopTranscript() {
  setMessage("正在停止当前任务...");
  const response = await sendMessage({ type: "transcript:stop" });
  if (!response.ok) {
    setMessage(response.error, true);
    return;
  }
  setTranscriptBusy(false);
  setRunning(false);
  renderTranscriptStatus(response.status || {});
  setMessage("当前任务已停止。");
}

async function refreshStatus() {
  const response = await sendMessage({ type: "probe:status" });
  if (!response.ok) {
    setMessage(response.error, true);
    return;
  }

  const status = response.status || { running: false };
  activeTabId = status.tabId || (status.activeTabIds && status.activeTabIds[0]);
  pageTitle.textContent = status.pageTitle || "未读取";

  if (status.running) {
    startedAt = status.startedAt ? new Date(status.startedAt) : new Date();
    setRunning(true);
    setMessage("请刷新当前课程页面，然后点击播放 10 至 20 秒，以捕获播放初始化请求。");
  } else {
    setRunning(false);
  }
}

async function refreshTranscriptStatus() {
  const response = await sendMessage({ type: "transcript:status" });
  if (!response.ok) {
    return;
  }
  renderTranscriptStatus(response.status || {});
}

function renderTranscriptStatus(status) {
  taskPhase.textContent = status.phase || status.status || "空闲";
  lastOutputDir = status.outputDir || "";
  outputDir.textContent = lastOutputDir || "-";
  currentStep.textContent = status.currentStep || "-";
  progressValue.textContent = formatProgress(status);
  renderCaptureDiagnostics(status.captureDiagnostics || {});
  openOutputButton.disabled = !lastOutputDir;

  const running = Boolean(status.running);
  setTranscriptBusy(running);

  if (status.pageTitle) {
    pageTitle.textContent = status.pageTitle;
  }

  if (status.error) {
    setMessage(status.error, true);
  } else if (status.status === "completed") {
    setMessage(status.outputMode === "audio_only" ? "音频已提取完成。" : "逐字稿已生成完成。");
  } else if (running) {
    const modeText = status.processingMode === "full" ? "完整视频" : "前 2 分钟";
    const outputText = status.outputMode === "audio_only" ? "只提取音频" : "音频 + 逐字稿";
    const diagnostics = status.captureDiagnostics || {};
    const captureText = diagnostics.lastStatus ? `；${diagnostics.lastStatus}` : "";
    const transcriptText = status.outputMode === "audio_only" ? "跳过" : (status.transcriptDone ? "完成" : "未完成");
    setMessage(`${status.phase || "任务进行中"}。输出：${outputText}，范围：${modeText}，音频：${status.audioDone ? "完成" : "未完成"}，转写：${transcriptText}${captureText}`);
  }
}

function renderCaptureDiagnostics(diagnostics) {
  if (!captureSummary || !captureLastStatus) {
    return;
  }
  const total = Number.isFinite(diagnostics.totalRequests) ? diagnostics.totalRequests : 0;
  const playlists = Number.isFinite(diagnostics.playlistCandidateCount) ? diagnostics.playlistCandidateCount : 0;
  const mp4s = Number.isFinite(diagnostics.mp4CandidateCount) ? diagnostics.mp4CandidateCount : 0;
  const segments = Number.isFinite(diagnostics.tsSegmentCount) ? diagnostics.tsSegmentCount : 0;
  captureSummary.textContent = total || playlists || mp4s || segments
    ? `请求 ${total} / 清单 ${playlists} / MP4 ${mp4s} / 分片 ${segments}`
    : "-";
  captureLastStatus.textContent = diagnostics.lastStatus || diagnostics.lastBlockReason || "-";
}

function showOutputPath() {
  if (lastOutputDir) {
    setMessage(`输出目录：${lastOutputDir}`);
  }
}

function setRunning(running) {
  startButton.disabled = running;
  stopButton.disabled = !running;
  stateText.textContent = running ? "正在探测" : "等待开始";

  if (timerId) {
    clearInterval(timerId);
    timerId = null;
  }

  if (running) {
    updateTimer();
    timerId = setInterval(updateTimer, 1000);
  } else {
    timer.textContent = "00:00";
  }
}

function setBusy(busy) {
  startButton.disabled = busy || Boolean(timerId);
  stopButton.disabled = busy || !timerId;
}

function setTranscriptBusy(busy) {
  transcriptButton.disabled = busy;
  stopTaskButton.disabled = !busy;
  modelSelect.disabled = busy || Boolean(outputAudioOnly && outputAudioOnly.checked);
  if (outputTranscript) {
    outputTranscript.disabled = busy;
  }
  if (outputAudioOnly) {
    outputAudioOnly.disabled = busy;
  }
  if (rangeLimited) {
    rangeLimited.disabled = busy;
  }
  if (rangeFull) {
    rangeFull.disabled = busy;
  }
}

function updateOutputModeControls() {
  const audioOnly = Boolean(outputAudioOnly && outputAudioOnly.checked);
  modelSelect.disabled = audioOnly || transcriptButton.disabled;
  transcriptButton.textContent = audioOnly ? "开始提取音频" : "开始生成逐字稿";
}

function updateTimer() {
  const elapsed = Math.max(0, Date.now() - startedAt.getTime());
  const seconds = Math.floor(elapsed / 1000);
  const minutesText = String(Math.floor(seconds / 60)).padStart(2, "0");
  const secondsText = String(seconds % 60).padStart(2, "0");
  timer.textContent = `${minutesText}:${secondsText}`;
}

function setMessage(text, isError = false) {
  message.textContent = text || "";
  message.classList.toggle("error", isError);
}

function formatProgress(status) {
  if (typeof status.progressPercent === "number") {
    const percent = Math.max(0, Math.min(100, status.progressPercent));
    const processed = formatSeconds(status.processedSeconds);
    const total = formatSeconds(status.totalSeconds);
    if (processed && total) {
      return `${percent.toFixed(1)}%（${processed} / ${total}）`;
    }
    return `${percent.toFixed(1)}%`;
  }
  return "-";
}

function formatSeconds(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return "";
  }
  const seconds = Math.round(value);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = seconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(remainingSeconds).padStart(2, "0")}`;
  }
  return `${minutes}:${String(remainingSeconds).padStart(2, "0")}`;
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
