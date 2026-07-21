const DEBUGGER_PROTOCOL_VERSION = "1.3";
const MAX_TEXT_BODY_BYTES = 2 * 1024 * 1024;
const MAX_BODY_WAIT_MS = 5000;
const LOCAL_SERVICE_ORIGIN = "http://127.0.0.1:8765";
const LOCAL_SERVICE_HEALTH_URL = `${LOCAL_SERVICE_ORIGIN}/api/health`;
const NATIVE_HOST_NAME = "xiaoe_media_probe_launcher";
const SERVICE_START_WAIT_MS = 30000;
const MANUAL_SERVICE_LAUNCHER_HINT = "D:\\Projects\\Codex\\xiaoe-media-probe\\start-transcript-service.bat";
const DIRECT_MEDIA_FALLBACK_DELAY_MS = 2000;
const SEGMENT_FALLBACK_DELAY_MS = 3000;
const MIN_SEGMENT_FALLBACK_COUNT = 6;
const SAFE_REQUEST_HEADER_NAMES = [
  "accept",
  "accept-language",
  "origin",
  "referer",
  "user-agent"
];
const SENSITIVE_QUERY_NAMES = [
  "access_token",
  "auth",
  "authorization",
  "credential",
  "expires",
  "jwt",
  "key",
  "policy",
  "secret",
  "security-token",
  "session",
  "sig",
  "sign",
  "signature",
  "time",
  "timestamp",
  "token",
  "uuid",
  "x-amz-credential",
  "x-amz-security-token",
  "x-amz-signature",
  "x-cos-security-token",
  "x-oss-signature",
  "x-oss-security-token"
];

const MEDIA_CONTENT_TYPES = [
  "application/vnd.apple.mpegurl",
  "application/x-mpegurl",
  "application/dash+xml",
  "video/mp2t",
  "video/mp4",
  "audio/mp4",
  "audio/mpeg"
];

const TEXT_BODY_CONTENT_TYPES = [
  "application/json",
  "application/vnd.apple.mpegurl",
  "application/x-mpegurl",
  "application/dash+xml",
  "application/xml",
  "text/"
];

const INTERESTING_TEXT_URL_TERMS = [
  "play",
  "video",
  "vod",
  "course",
  "alive",
  "resource",
  "media"
];

const BUSINESS_JSON_URL_TERMS = [
  "base_info",
  "get_lookback_list"
];

const BODY_KEYWORDS = [
  ".m3u8",
  "m3u8",
  "#EXTM3U",
  "#EXT-X-KEY",
  "#EXT-X-STREAM-INF",
  "play_url",
  "playUrl",
  "video_url",
  "videoUrl",
  "file_id",
  "fileId",
  "vod",
  "encrypt",
  "drm",
  "key"
];

const SESSION_QUERY_NAMES = [
  "expires",
  "expire",
  "sign",
  "sig",
  "signature",
  "time",
  "timestamp",
  "token",
  "uuid",
  "x-amz-signature",
  "x-oss-signature"
];

const PROTECTED_PATTERNS = [
  "drm",
  "widevine",
  "playready",
  "fairplay",
  "license",
  "licence",
  "clearkey",
  "encrypt",
  "keyid",
  "key_url",
  "keyurl",
  "authorization",
  "bearer ",
  "pssh",
  "cenc",
  "cbcs",
  "encrypted",
  "encryption",
  "skd://",
  "#ext-x-key",
  "#ext-x-session-key",
  "sample-aes"
];

const activeProbes = new Map();

if (typeof chrome !== "undefined" && chrome.runtime && chrome.debugger) {
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== "string") {
    return false;
  }

  if (message.type === "probe:start") {
    startProbe().then(sendResponse).catch((error) => {
      sendResponse({ ok: false, error: readableError(error) });
    });
    return true;
  }

  if (message.type === "transcript:start") {
    startTranscript(message.options || {}).then(sendResponse).catch((error) => {
      sendResponse({ ok: false, error: readableError(error) });
    });
    return true;
  }

  if (message.type === "transcript:stop") {
    stopTranscript().then(sendResponse).catch((error) => {
      sendResponse({ ok: false, error: readableError(error) });
    });
    return true;
  }

  if (message.type === "transcript:status") {
    getTranscriptStatus().then(sendResponse).catch((error) => {
      sendResponse({ ok: false, error: readableError(error) });
    });
    return true;
  }

  if (message.type === "probe:stop") {
    stopProbe(message.tabId).then(sendResponse).catch((error) => {
      sendResponse({ ok: false, error: readableError(error) });
    });
    return true;
  }

  if (message.type === "probe:status") {
    getStatus().then(sendResponse).catch((error) => {
      sendResponse({ ok: false, error: readableError(error) });
    });
    return true;
  }

  if (message.type === "report:get") {
    chrome.storage.local.get(["lastReport"], (result) => {
      sendResponse({ ok: true, report: result.lastReport || null });
    });
    return true;
  }

  return false;
});

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (!source.tabId) {
    return;
  }

  const session = activeProbes.get(source.tabId);
  if (!session) {
    return;
  }

  if (method === "Network.requestWillBeSent") {
    handleRequestWillBeSent(session, params);
  } else if (method === "Network.responseReceived") {
    handleResponseReceived(session, params);
  } else if (method === "Network.loadingFinished") {
    handleLoadingFinished(session, source, params);
  } else if (method === "Network.loadingFailed") {
    handleLoadingFailed(session, params);
  }
});

chrome.debugger.onDetach.addListener((source, reason) => {
  if (!source.tabId) {
    return;
  }

  const session = activeProbes.get(source.tabId);
  if (!session) {
    return;
  }

  activeProbes.delete(source.tabId);
  session.detachedReason = reason;
});
}

async function startProbe() {
  return startNetworkSession("probe", {});
}

async function startTranscript(options) {
  await ensureLocalService();
  return startNetworkSession("transcript", options || {});
}

async function startNetworkSession(mode, options) {
  const [tabs] = await chromePromise(chrome.tabs.query, chrome.tabs, {
    active: true,
    currentWindow: true
  });
  const tab = tabs && tabs[0];

  if (!tab || !tab.id) {
    throw new Error("未找到当前活动标签页。");
  }

  if (!/^https?:\/\//i.test(tab.url || "")) {
    throw new Error("请在普通网页标签页中开始探测。");
  }

  if (activeProbes.size > 0 && !activeProbes.has(tab.id)) {
    throw new Error("已有一个标签页正在探测，请先停止当前探测。");
  }

  if (activeProbes.has(tab.id)) {
    return { ok: true, alreadyRunning: true, tabId: tab.id, mode };
  }

  const target = { tabId: tab.id };
  await debuggerAttach(target);
  await debuggerCommand(target, "Network.enable", {
    maxTotalBufferSize: 10 * 1024 * 1024,
    maxResourceBufferSize: 2 * 1024 * 1024
  });

  const session = {
    tabId: tab.id,
    pageTitle: tab.title || "",
    pageUrl: tab.url || "",
    startedAt: new Date().toISOString(),
    stoppedAt: null,
    requests: new Map(),
    requestOrder: [],
    bodyPromises: [],
    playlistRequestIds: new Set(),
    playlistBodyPromises: [],
    directMediaRequestIds: new Set(),
    pendingDirectMediaItem: null,
    directMediaFallbackTimer: null,
    segmentRequestIds: new Set(),
    segmentFallbackTimer: null,
    transcriptStatusPersistTimer: null,
    mode,
    options,
    transcript: {
      taskId: "",
      phase: mode === "transcript" ? "等待捕获播放清单" : "",
      status: mode === "transcript" ? "capturing_playlist" : "",
      error: "",
      outputDir: "",
      playlistSent: false,
      processingMode: options.processingMode || (options.testDurationSeconds ? "test_2min" : "full"),
      currentStep: mode === "transcript" ? "capture_playlist" : "",
      progressPercent: null,
      processedSeconds: null,
      totalSeconds: null,
      audioDone: false,
      transcriptDone: false,
      outputMode: options.outputMode || "transcript",
      captureDiagnostics: makeEmptyCaptureDiagnostics()
    }
  };

  activeProbes.set(tab.id, session);

  const storageUpdate = {
    probeStatus: {
      running: mode === "probe",
      tabId: tab.id,
      pageTitle: session.pageTitle,
      pageUrl: session.pageUrl,
      startedAt: session.startedAt
    }
  };
  if (mode === "transcript") {
    storageUpdate.transcriptStatus = makeTranscriptStatus(session);
  }
  await chromePromise(chrome.storage.local.set, chrome.storage.local, storageUpdate);

  return {
    ok: true,
    tabId: tab.id,
    pageTitle: session.pageTitle,
    pageUrl: session.pageUrl,
    startedAt: session.startedAt,
    mode
  };
}

async function stopProbe(tabId) {
  const resolvedTabId = tabId || firstActiveTabId();
  if (!resolvedTabId) {
    throw new Error("当前没有正在进行的探测。");
  }

  const session = activeProbes.get(resolvedTabId);
  if (!session) {
    throw new Error("当前没有正在进行的探测。");
  }

  session.stoppedAt = new Date().toISOString();

  const target = { tabId: resolvedTabId };
  await waitForBodies(session);
  await waitForPlaylistBodies(session, target);

  await debuggerCommand(target, "Network.disable").catch(() => {});
  await debuggerDetach(target).catch(() => {});
  activeProbes.delete(resolvedTabId);

  const report = buildReport(session);
  await chromePromise(chrome.storage.local.set, chrome.storage.local, {
    lastReport: report,
    probeStatus: { running: false }
  });

  await chromePromise(chrome.tabs.create, chrome.tabs, {
    url: chrome.runtime.getURL("report/report.html")
  });

  return {
    ok: true,
    reportId: report.id,
    totalRequests: report.summary.totalRequests,
    candidateCount: report.summary.candidateCount,
    conclusion: report.summary.conclusion
  };
}

async function getStatus() {
  const [statusResult] = await chromePromise(chrome.storage.local.get, chrome.storage.local, [
    "probeStatus"
  ]);
  const status = statusResult.probeStatus || { running: false };
  return {
    ok: true,
    status: {
      ...status,
      running: activeProbes.size > 0 && Boolean(status.running),
      activeTabIds: Array.from(activeProbes.keys())
    }
  };
}

async function ensureLocalService() {
  if (await isLocalServiceHealthy()) {
    return;
  }

  await chromePromise(chrome.storage.local.set, chrome.storage.local, {
    transcriptStatus: {
      running: true,
      status: "starting_service",
      phase: "正在启动本地服务",
      error: "",
      outputDir: "",
      audioDone: false,
      transcriptDone: false,
      outputMode: "",
      processingMode: "",
      currentStep: "starting_service",
      progressPercent: null,
      processedSeconds: null,
      totalSeconds: null
    }
  });

  const nativeResponse = await sendNativeMessage({ type: "ensureService" }).catch((error) => {
    throw new Error(
      `自动启动本地服务失败：${readableError(error)}。请先运行 scripts\\install-native-host.ps1 安装启动桥，或手动运行 ${MANUAL_SERVICE_LAUNCHER_HINT}`
    );
  });

  if (!nativeResponse || nativeResponse.ok !== true || nativeResponse.ready !== true) {
    throw new Error(
      `自动启动本地服务失败：${sanitizeErrorText(nativeResponse && nativeResponse.error ? nativeResponse.error : "Native Host 未返回 ready")}。可手动运行 ${MANUAL_SERVICE_LAUNCHER_HINT}`
    );
  }

  const ready = await waitForLocalService(SERVICE_START_WAIT_MS);
  if (!ready) {
    throw new Error(`本地服务启动超时。请查看 local-service\\service.stderr.log，或手动运行 ${MANUAL_SERVICE_LAUNCHER_HINT}`);
  }
}

async function isLocalServiceHealthy() {
  try {
    const response = await fetch(LOCAL_SERVICE_HEALTH_URL, { cache: "no-store" });
    if (!response.ok) {
      return false;
    }
    const body = await response.json().catch(() => null);
    return Boolean(body && body.status === "ok" && body.local_only === true);
  } catch (error) {
    return false;
  }
}

async function waitForLocalService(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isLocalServiceHealthy()) {
      return true;
    }
    await delay(500);
  }
  return false;
}

async function getTranscriptStatus() {
  const [statusResult] = await chromePromise(chrome.storage.local.get, chrome.storage.local, [
    "transcriptStatus"
  ]);
  let status = statusResult.transcriptStatus || { running: false, status: "idle", phase: "空闲" };

  if (status.taskId && !["completed", "failed", "cancelled"].includes(status.status)) {
    const remoteStatus = await fetchTaskStatus(status.taskId).catch((error) => ({
      ok: false,
      error: `无法连接本地服务：${readableError(error)}`
    }));
    if (remoteStatus.ok) {
      status = normalizeRemoteTranscriptStatus(remoteStatus.task);
      await chromePromise(chrome.storage.local.set, chrome.storage.local, {
        transcriptStatus: status
      });
    } else {
      status = {
        ...status,
        error: remoteStatus.error
      };
    }
  }

  return { ok: true, status };
}

async function stopTranscript() {
  const transcriptSession = Array.from(activeProbes.values()).find((session) => session.mode === "transcript");
  const [statusResult] = await chromePromise(chrome.storage.local.get, chrome.storage.local, [
    "transcriptStatus"
  ]);
  const status = statusResult.transcriptStatus || {};

  if (status.taskId) {
    await fetch(`${LOCAL_SERVICE_ORIGIN}/api/tasks/${encodeURIComponent(status.taskId)}/cancel`, {
      method: "POST"
    }).catch(() => {});
  }

  if (transcriptSession) {
    transcriptSession.transcript.status = "cancelled";
    transcriptSession.transcript.phase = "已停止";
    transcriptSession.transcript.error = "";
    await completeTranscriptCapture(transcriptSession);
  }

  const stopped = {
    ...status,
    running: false,
    status: "cancelled",
    phase: "已停止"
  };
  await chromePromise(chrome.storage.local.set, chrome.storage.local, {
    transcriptStatus: stopped,
    probeStatus: { running: false }
  });

  return { ok: true, status: stopped };
}

function handleRequestWillBeSent(session, params) {
  const requestId = params.requestId;
  const existing = session.requests.get(requestId) || {};
  const startedAt = params.wallTime
    ? new Date(params.wallTime * 1000).toISOString()
    : new Date().toISOString();

  const item = {
    ...existing,
    requestId,
    url: params.request.url,
    sanitizedUrl: sanitizeUrl(params.request.url),
    method: params.request.method || "",
    safeRequestHeaders: buildSafeRequestHeaders(params.request.headers || {}),
    resourceType: params.type || existing.resourceType || "",
    startedAt,
    timestamp: params.timestamp || 0,
    status: null,
    contentType: "",
    contentLength: null,
    encodedDataLength: null,
    failed: false,
    failureReason: "",
    bodyMarkers: {
      hasExtM3u: false,
      hasExtX: false,
      hasExtXKey: false,
      hasExtXStreamInf: false,
      hasExtXVersion: false,
      hasExtXTargetDuration: false,
      hasExtXEndList: false,
      hasMpd: false,
      hasRepresentation: false
    },
    bodyKeywordHits: [],
    playlistAnalysis: null,
    playlistDetected: false,
    bodyReadAttempted: false,
    bodyRead: false,
    bodyReadError: "",
    bodyLength: null,
    base64Encoded: null,
    bodyReadPending: false,
    protectedSignals: []
  };

  if (!session.requests.has(requestId)) {
    session.requestOrder.push(requestId);
  }
  session.requests.set(requestId, item);
  updateCaptureDiagnostics(session, "正在监听页面请求。");
  scheduleTranscriptStatusPersist(session);
}

function handleResponseReceived(session, params) {
  const item = ensureRequest(session, params.requestId);
  const response = params.response || {};
  const headers = response.headers || {};

  item.resourceType = params.type || item.resourceType || "";
  item.status = typeof response.status === "number" ? response.status : null;
  item.contentType = normalizeContentType(
    response.mimeType || pickHeader(headers, "content-type") || ""
  );
  item.contentLength = parseContentLength(pickHeader(headers, "content-length"));
  item.responseReceivedAt = new Date().toISOString();

  if (isPlaylistResource(item)) {
    registerPlaylistRequest(session, item);
  } else if (isDirectMediaResource(item)) {
    registerDirectMediaRequest(session, item);
  } else if (isTsSegmentResource(item)) {
    registerSegmentRequest(session, item);
  }

  updateCaptureDiagnostics(session, describeCaptureProgress(session));
  scheduleTranscriptStatusPersist(session);
}

function handleLoadingFinished(session, source, params) {
  const item = ensureRequest(session, params.requestId);
  item.encodedDataLength = Math.max(0, Math.round(params.encodedDataLength || 0));
  item.finishedAt = new Date().toISOString();

  if (session.playlistRequestIds.has(params.requestId)) {
    const bodyPromise = readPlaylistBody(source, params.requestId, item, session);
    session.playlistBodyPromises.push(bodyPromise);
  } else if (session.directMediaRequestIds.has(params.requestId)) {
    scheduleDirectMediaFallback(session, item);
  } else if (session.segmentRequestIds.has(params.requestId)) {
    scheduleSegmentFallback(session);
  } else if (shouldInspectBody(item)) {
    const bodyPromise = inspectBody(source, params.requestId, item);
    session.bodyPromises.push(bodyPromise);
  }
  updateCaptureDiagnostics(session, describeCaptureProgress(session));
  scheduleTranscriptStatusPersist(session);
}

function handleLoadingFailed(session, params) {
  const item = ensureRequest(session, params.requestId);
  item.failed = true;
  item.failureReason = params.errorText || "loadingFailed";
  item.finishedAt = new Date().toISOString();
  if (session.playlistRequestIds.has(params.requestId) || session.directMediaRequestIds.has(params.requestId)) {
    updateCaptureDiagnostics(session, `媒体候选请求失败：${item.failureReason}`);
    scheduleTranscriptStatusPersist(session);
  }
}

function ensureRequest(session, requestId) {
  let item = session.requests.get(requestId);
  if (!item) {
    item = {
      requestId,
      url: "",
      sanitizedUrl: "",
      method: "",
      safeRequestHeaders: {},
      resourceType: "",
      startedAt: new Date().toISOString(),
      timestamp: 0,
      status: null,
      contentType: "",
      contentLength: null,
      encodedDataLength: null,
      failed: false,
      failureReason: "",
      bodyMarkers: {
        hasExtM3u: false,
        hasExtX: false,
        hasExtXKey: false,
        hasExtXStreamInf: false,
        hasExtXVersion: false,
        hasExtXTargetDuration: false,
        hasExtXEndList: false,
        hasMpd: false,
        hasRepresentation: false
      },
      bodyKeywordHits: [],
      playlistAnalysis: null,
      playlistDetected: false,
      bodyReadAttempted: false,
      bodyRead: false,
      bodyReadError: "",
      bodyLength: null,
      base64Encoded: null,
      bodyReadPending: false,
      protectedSignals: []
    };
    session.requests.set(requestId, item);
    session.requestOrder.push(requestId);
  }
  return item;
}

async function inspectBody(source, requestId, item) {
  try {
    const result = await debuggerCommand(source, "Network.getResponseBody", {
      requestId
    });

    if (!result || result.base64Encoded || typeof result.body !== "string") {
      return;
    }

    const body = result.body.slice(0, MAX_TEXT_BODY_BYTES);
    item.bodyMarkers = buildBodyMarkers(body);
    item.bodyKeywordHits = collectBodyKeywordHits(body);
    if (isPlaylistResource(item)) {
      item.playlistAnalysis = analyzeHlsPlaylist(body, item);
    }
  } catch (error) {
    item.bodyInspectionError = readableError(error);
  }
}

async function readPlaylistBody(source, requestId, item, session) {
  if (item.bodyRead || item.bodyReadPending) {
    return;
  }

  item.bodyReadAttempted = true;
  item.bodyReadPending = true;
  item.bodyReadError = "";

  try {
    const result = await debuggerCommand(source, "Network.getResponseBody", {
      requestId
    });

    if (!result || typeof result.body !== "string") {
      throw new Error("Network.getResponseBody 未返回可读取的正文。");
    }

    item.base64Encoded = Boolean(result.base64Encoded);
    const body = item.base64Encoded ? decodeBase64Text(result.body) : result.body;
    item.bodyLength = body.length;
    item.bodyRead = true;
    item.bodyReadError = "";
    item.bodyMarkers = buildBodyMarkers(body);
    item.bodyKeywordHits = collectBodyKeywordHits(body);
    item.playlistAnalysis = analyzeHlsPlaylist(body, item);
    if (session && session.mode === "transcript") {
      try {
        await maybeStartTranscriptTask(session, item);
      } catch (taskError) {
        session.transcript.status = "failed";
        session.transcript.phase = "失败";
        session.transcript.error = readableError(taskError);
        await persistTranscriptStatus(session);
        await completeTranscriptCapture(session);
      }
    }
  } catch (error) {
    item.bodyRead = false;
    item.bodyReadError = readableError(error);
    updateCaptureDiagnostics(session, `播放清单正文读取失败：${item.bodyReadError}`);
    scheduleTranscriptStatusPersist(session);
  } finally {
    item.bodyReadPending = false;
  }
}

async function waitForBodies(session) {
  if (session.bodyPromises.length === 0) {
    return;
  }

  await Promise.race([
    Promise.allSettled(session.bodyPromises),
    new Promise((resolve) => setTimeout(resolve, MAX_BODY_WAIT_MS))
  ]);
}

async function waitForPlaylistBodies(session, target) {
  for (const requestId of session.playlistRequestIds) {
    const item = session.requests.get(requestId);
    if (item && !item.bodyReadAttempted && !item.failed) {
      const bodyPromise = readPlaylistBody(target, requestId, item, session);
      session.playlistBodyPromises.push(bodyPromise);
    }
  }

  if (session.playlistBodyPromises.length > 0) {
    await Promise.race([
      Promise.allSettled(session.playlistBodyPromises),
      new Promise((resolve) => setTimeout(resolve, MAX_BODY_WAIT_MS))
    ]);
  }

  for (const requestId of session.playlistRequestIds) {
    const item = session.requests.get(requestId);
    if (!item) {
      continue;
    }
    if (item.bodyReadPending) {
      item.bodyReadPending = false;
      item.bodyRead = false;
      item.bodyReadError = "读取播放清单正文超时。";
      updateCaptureDiagnostics(session, item.bodyReadError);
    } else if (!item.bodyReadAttempted && item.failed) {
      item.bodyReadError = item.failureReason || "播放清单请求失败，未尝试读取正文。";
      updateCaptureDiagnostics(session, item.bodyReadError);
    } else if (item.bodyReadAttempted && !item.bodyRead && !item.bodyReadError) {
      item.bodyReadError = "读取播放清单正文失败，但未返回具体错误。";
      updateCaptureDiagnostics(session, item.bodyReadError);
    }
  }
  scheduleTranscriptStatusPersist(session);
}

async function maybeStartTranscriptTask(session, item) {
  if (session.transcript.playlistSent) {
    return;
  }

  const analysis = item.playlistAnalysis;
  if (!analysis || !analysis.isValidHls) {
    updateCaptureDiagnostics(session, "读取到播放清单正文，但还未确认是有效 HLS 清单，继续监听。");
    await persistTranscriptStatus(session);
    return false;
  }

  if (
    analysis.hasExtXKey ||
    analysis.hasKeyFormat ||
    analysis.hasKeyUri ||
    analysis.hasMethodAes128 ||
    analysis.hasMethodSampleAes ||
    analysis.encryptionMethods.length > 0
  ) {
    session.transcript.status = "blocked_protected_media";
    session.transcript.phase = "失败";
    session.transcript.error = "检测到播放清单级加密声明，不支持处理受保护媒体。";
    updateCaptureDiagnostics(session, session.transcript.error);
    await persistTranscriptStatus(session);
    clearPlaylistUrlFromMemory(item);
    await completeTranscriptCapture(session);
    return false;
  }

  if (!analysis.hasEndList) {
    const detail = analysis.hasStreamInf
      ? "已捕获 master playlist，继续等待具体媒体清单。"
      : "已捕获播放清单，但未检测到 #EXT-X-ENDLIST，继续等待完整点播清单。";
    session.transcript.status = "capturing_playlist";
    session.transcript.phase = "等待完整播放清单";
    session.transcript.currentStep = "capture_playlist";
    updateCaptureDiagnostics(session, detail);
    await persistTranscriptStatus(session);
    return false;
  }

  if (session.directMediaFallbackTimer) {
    clearTimeout(session.directMediaFallbackTimer);
    session.directMediaFallbackTimer = null;
  }

  session.transcript.status = "submitting_task";
  session.transcript.phase = "已捕获播放清单";
  updateCaptureDiagnostics(session, "已捕获可处理的 HLS 点播清单，正在提交本地任务。");
  await persistTranscriptStatus(session);

  const payload = {
    course_title: session.pageTitle || "未命名课程",
    playlist_url: item.url,
    media_url: item.url,
    media_kind: "hls",
    request_headers: item.safeRequestHeaders || {},
    playlist_summary: {
      has_end_list: analysis.hasEndList,
      has_ext_x_key: analysis.hasExtXKey,
      encryption_methods: analysis.encryptionMethods || [],
      has_key_uri: Boolean(analysis.hasKeyUri),
      has_key_format: Boolean(analysis.hasKeyFormat),
      has_method_aes128: Boolean(analysis.hasMethodAes128),
      has_method_sample_aes: Boolean(analysis.hasMethodSampleAes),
      segment_count: analysis.segmentCount,
      total_duration_seconds: analysis.totalDurationSeconds
    },
    model: session.options.model || "base",
    language: session.options.language || "zh",
    processing_mode: session.options.processingMode || "full",
    output_mode: session.options.outputMode || "transcript"
  };

  if (Number.isFinite(session.options.testDurationSeconds) && session.options.testDurationSeconds > 0) {
    payload.test_duration_seconds = session.options.testDurationSeconds;
  }

  const response = await fetch(`${LOCAL_SERVICE_ORIGIN}/api/tasks`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  }).catch((error) => {
    throw new Error(`本地服务未启动或无法连接：${readableError(error)}`);
  });

  clearPlaylistUrlFromMemory(item);

  if (!response.ok) {
    throw new Error(`本地服务创建任务失败：${await readServiceError(response)}`);
  }

  const task = await response.json();
  session.transcript.playlistSent = true;
  session.transcript.taskId = task.task_id || "";
  session.transcript.status = task.status || "queued";
  session.transcript.phase = task.stage || "正在提取音频";
  session.transcript.outputDir = task.output_dir || "";
  session.transcript.processingMode = task.processing_mode || session.options.processingMode || "";
  session.transcript.currentStep = task.current_step || "";
  session.transcript.progressPercent = task.progress_percent ?? null;
  session.transcript.processedSeconds = task.processed_seconds ?? null;
  session.transcript.totalSeconds = task.total_seconds ?? null;
  session.transcript.audioDone = Boolean(task.audio_done);
  session.transcript.transcriptDone = Boolean(task.transcript_done);
  session.transcript.outputMode = task.output_mode || session.options.outputMode || "transcript";
  session.transcript.error = "";
  updateCaptureDiagnostics(session, "本地任务已创建。");
  await persistTranscriptStatus(session);
  await completeTranscriptCapture(session);
  return true;
}

async function completeTranscriptCapture(session) {
  if (!activeProbes.has(session.tabId)) {
    return;
  }

  if (session.directMediaFallbackTimer) {
    clearTimeout(session.directMediaFallbackTimer);
    session.directMediaFallbackTimer = null;
  }
  if (session.segmentFallbackTimer) {
    clearTimeout(session.segmentFallbackTimer);
    session.segmentFallbackTimer = null;
  }
  if (session.transcriptStatusPersistTimer) {
    clearTimeout(session.transcriptStatusPersistTimer);
    session.transcriptStatusPersistTimer = null;
  }

  const target = { tabId: session.tabId };
  await debuggerCommand(target, "Network.disable").catch(() => {});
  await debuggerDetach(target).catch(() => {});
  activeProbes.delete(session.tabId);

  const report = buildReport(session);
  await chromePromise(chrome.storage.local.set, chrome.storage.local, {
    lastReport: report,
    probeStatus: { running: false },
    transcriptStatus: makeTranscriptStatus(session)
  });
}

function clearPlaylistUrlFromMemory(item) {
  if (item && item.url) {
    item.url = sanitizeMediaUrl(item.url);
    item.sanitizedUrl = item.url;
  }
}

function makeEmptyCaptureDiagnostics() {
  return {
    totalRequests: 0,
    playlistCandidateCount: 0,
    mp4CandidateCount: 0,
    tsSegmentCount: 0,
    lastStatus: "等待媒体请求。",
    lastBlockReason: "",
    updatedAt: new Date().toISOString()
  };
}

function updateCaptureDiagnostics(session, detail) {
  if (!session || session.mode !== "transcript") {
    return;
  }
  const diagnostics = buildCaptureDiagnostics(session);
  if (detail) {
    diagnostics.lastStatus = detail;
    if (/失败|加密|不支持|超时|未检测到|未确认|请求失败/.test(detail)) {
      diagnostics.lastBlockReason = detail;
    }
  }
  session.transcript.captureDiagnostics = diagnostics;
}

function buildCaptureDiagnostics(session) {
  const requests = Array.from(session.requests.values());
  const previous = session.transcript.captureDiagnostics || makeEmptyCaptureDiagnostics();
  return {
    totalRequests: requests.length,
    playlistCandidateCount: requests.filter((item) => isPlaylistResource(item)).length,
    mp4CandidateCount: requests.filter((item) => isDirectMediaResource(item)).length,
    tsSegmentCount: requests.filter((item) => isTsSegmentResource(item)).length,
    lastStatus: previous.lastStatus || "等待媒体请求。",
    lastBlockReason: previous.lastBlockReason || "",
    updatedAt: new Date().toISOString()
  };
}

function describeCaptureProgress(session) {
  const diagnostics = buildCaptureDiagnostics(session);
  if (diagnostics.playlistCandidateCount > 0) {
    return `已捕获 ${diagnostics.playlistCandidateCount} 个播放清单候选，正在确认是否可处理。`;
  }
  if (diagnostics.mp4CandidateCount > 0) {
    return `已捕获 ${diagnostics.mp4CandidateCount} 个 MP4 候选，等待 HLS 清单优先确认。`;
  }
  if (diagnostics.tsSegmentCount > 0) {
    return `已捕获 ${diagnostics.tsSegmentCount} 个媒体分片，但还没有可读取的播放清单。`;
  }
  return `已监听 ${diagnostics.totalRequests} 个请求，等待媒体入口。`;
}

function scheduleTranscriptStatusPersist(session) {
  if (!session || session.mode !== "transcript" || session.transcriptStatusPersistTimer) {
    return;
  }
  session.transcriptStatusPersistTimer = setTimeout(() => {
    session.transcriptStatusPersistTimer = null;
    persistTranscriptStatus(session).catch(() => {});
  }, 300);
}

async function persistTranscriptStatus(session) {
  updateCaptureDiagnostics(session);
  await chromePromise(chrome.storage.local.set, chrome.storage.local, {
    transcriptStatus: makeTranscriptStatus(session)
  });
}

function makeTranscriptStatus(session) {
  return {
    running: session.mode === "transcript" && !["completed", "failed", "cancelled", "blocked_protected_media"].includes(session.transcript.status),
    tabId: session.tabId,
    pageTitle: session.pageTitle,
    pageUrl: sanitizeUrl(session.pageUrl),
    startedAt: session.startedAt,
    taskId: session.transcript.taskId || "",
    status: session.transcript.status || "idle",
    phase: session.transcript.phase || "空闲",
    error: session.transcript.error || "",
    outputDir: session.transcript.outputDir || "",
    audioDone: Boolean(session.transcript.audioDone),
    transcriptDone: Boolean(session.transcript.transcriptDone),
    outputMode: session.transcript.outputMode || session.options.outputMode || "transcript",
    processingMode: session.transcript.processingMode || "",
    currentStep: session.transcript.currentStep || "",
    progressPercent: session.transcript.progressPercent,
    processedSeconds: session.transcript.processedSeconds,
    totalSeconds: session.transcript.totalSeconds,
    captureDiagnostics: session.transcript.captureDiagnostics || makeEmptyCaptureDiagnostics()
  };
}

async function fetchTaskStatus(taskId) {
  const response = await fetch(`${LOCAL_SERVICE_ORIGIN}/api/tasks/${encodeURIComponent(taskId)}`);
  if (!response.ok) {
    return {
      ok: false,
      error: `本地服务返回 ${response.status}`
    };
  }
  return {
    ok: true,
    task: await response.json()
  };
}

function normalizeRemoteTranscriptStatus(task) {
  return {
    running: !["completed", "failed", "cancelled", "blocked_protected_media"].includes(task.status),
    taskId: task.task_id || "",
    status: task.status || "unknown",
    phase: task.stage || task.status || "",
    pageTitle: task.course_title || "",
    error: task.error || "",
    outputDir: task.output_dir || "",
    audioDone: Boolean(task.audio_done),
    transcriptDone: Boolean(task.transcript_done),
    outputMode: task.output_mode || "transcript",
    processingMode: task.processing_mode || "",
    currentStep: task.current_step || "",
    progressPercent: task.progress_percent ?? null,
    processedSeconds: task.processed_seconds ?? null,
    totalSeconds: task.total_seconds ?? null,
    startedAt: task.created_at || "",
    updatedAt: task.updated_at || ""
  };
}

function buildReport(session) {
  const resources = session.requestOrder
    .map((requestId) => session.requests.get(requestId))
    .filter(Boolean)
    .map((item, index) => toReportResource(item, index));

  markSimilarity(resources);
  markTsSegments(resources);
  const tsSegmentStats = buildTsSegmentStats(resources);
  const playlistAnalysis = buildPlaylistReport(resources);

  const candidates = resources
    .map(scoreResource)
    .filter((item) => item.candidate)
    .sort((a, b) => b.confidence - a.confidence || a.index - b.index);

  const protectedCount = playlistAnalysis.hasExtXKey ? 1 : 0;
  const segmentCount = candidates.filter((item) =>
    item.reasons.some((reason) => reason.includes("媒体分片"))
  ).length;
  const resourceTypeCounts = countBy(resources, "resourceType");

  return {
    id: `probe-${Date.now()}`,
    generatedAt: new Date().toISOString(),
    page: {
      title: session.pageTitle,
      url: sanitizeUrl(session.pageUrl)
    },
    window: {
      startedAt: session.startedAt,
      stoppedAt: session.stoppedAt
    },
    summary: {
      totalRequests: resources.length,
      candidateCount: candidates.length,
      protectedCount,
      resourceTypeCounts,
      tsSegmentStats,
      playlistAnalysis,
      conclusion: conclude({ playlistAnalysis, segmentCount, tsSegmentCount: tsSegmentStats.count })
    },
    candidates,
    resources
  };
}

function toReportResource(item, index) {
  const reportUrl = isPlaylistResource(item) || isTsSegmentResource(item)
    ? sanitizeMediaUrl(item.url || "")
    : item.sanitizedUrl || sanitizeUrl(item.url || "");

  return {
    index,
    url: reportUrl,
    method: item.method || "",
    resourceType: item.resourceType || "",
    status: item.status,
    contentType: item.contentType || "",
    contentLength: item.contentLength,
    receivedSize: item.encodedDataLength,
    startedAt: item.startedAt,
    similarPattern: normalizeUrlPattern(item.url || ""),
    isConsecutiveSimilar: false,
    bodyMarkers: item.bodyMarkers || {
      hasExtM3u: false,
      hasExtX: false,
      hasExtXKey: false,
      hasExtXStreamInf: false,
      hasExtXVersion: false,
      hasExtXTargetDuration: false,
      hasExtXEndList: false,
      hasMpd: false,
      hasRepresentation: false
    },
    bodyKeywordHits: Array.from(new Set(item.bodyKeywordHits || [])),
    protectedSignals: Array.from(new Set(item.protectedSignals || [])),
    playlistAnalysis: item.playlistAnalysis || null,
    playlistDetected: Boolean(item.playlistDetected),
    bodyReadAttempted: Boolean(item.bodyReadAttempted),
    bodyRead: Boolean(item.bodyRead),
    bodyReadError: item.bodyReadError || item.bodyInspectionError || "",
    bodyLength: item.bodyLength,
    base64Encoded: item.base64Encoded,
    tsSegment: parseTsSegmentInfo(item.url || ""),
    failed: Boolean(item.failed),
    failureReason: item.failureReason || ""
  };
}

function markSimilarity(resources) {
  for (let index = 1; index < resources.length; index += 1) {
    const current = resources[index];
    const previous = resources[index - 1];
    if (!current.similarPattern || current.similarPattern !== previous.similarPattern) {
      continue;
    }
    current.isConsecutiveSimilar = true;
    previous.isConsecutiveSimilar = true;
  }
}

function markTsSegments(resources) {
  const patternCounts = new Map();
  for (const item of resources) {
    if (item.tsSegment && item.tsSegment.isTs) {
      patternCounts.set(item.similarPattern, (patternCounts.get(item.similarPattern) || 0) + 1);
    }
  }

  for (const item of resources) {
    if (!item.tsSegment || !item.tsSegment.isTs) {
      continue;
    }
    item.isConsecutiveSimilar =
      item.isConsecutiveSimilar || (patternCounts.get(item.similarPattern) || 0) > 1;
  }
}

function buildTsSegmentStats(resources) {
  const segments = resources
    .filter((item) => item.tsSegment && item.tsSegment.isTs)
    .sort((a, b) => new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime());

  const sequenceNumbers = segments
    .map((item) => item.tsSegment.sequenceNumber)
    .filter((value) => Number.isFinite(value));
  const intervalsMs = [];

  for (let index = 1; index < segments.length; index += 1) {
    const previous = new Date(segments[index - 1].startedAt).getTime();
    const current = new Date(segments[index].startedAt).getTime();
    if (Number.isFinite(previous) && Number.isFinite(current) && current >= previous) {
      intervalsMs.push(current - previous);
    }
  }

  const patternCounts = new Map();
  const sessionParamNames = new Set();
  for (const item of segments) {
    patternCounts.set(item.similarPattern, (patternCounts.get(item.similarPattern) || 0) + 1);
    for (const name of item.tsSegment.sessionParamNames) {
      sessionParamNames.add(name);
    }
  }

  const commonPathPattern = Array.from(patternCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([pattern]) => pattern)[0] || "";

  return {
    count: segments.length,
    minSequenceNumber: sequenceNumbers.length ? Math.min(...sequenceNumbers) : null,
    maxSequenceNumber: sequenceNumbers.length ? Math.max(...sequenceNumbers) : null,
    intervalsMs,
    averageIntervalMs: intervalsMs.length
      ? Math.round(intervalsMs.reduce((sum, value) => sum + value, 0) / intervalsMs.length)
      : null,
    commonPathPattern,
    hasSessionParams: sessionParamNames.size > 0,
    sessionParamNames: Array.from(sessionParamNames).sort()
  };
}

function buildPlaylistReport(resources) {
  const playlistResources = resources
    .filter((item) => isPlaylistResource(item))
    .sort((a, b) => {
      const aScore = a.playlistAnalysis && a.playlistAnalysis.isValidHls ? 1 : 0;
      const bScore = b.playlistAnalysis && b.playlistAnalysis.isValidHls ? 1 : 0;
      const aNameScore = getUrlPath(a.url || "").includes("playlist_eof.m3u8") ? 1 : 0;
      const bNameScore = getUrlPath(b.url || "").includes("playlist_eof.m3u8") ? 1 : 0;
      return bScore - aScore || bNameScore - aNameScore || (b.receivedSize || 0) - (a.receivedSize || 0);
    });

  const best = playlistResources[0] || null;
  const analysis = best && best.playlistAnalysis ? best.playlistAnalysis : null;

  return {
    captured: Boolean(best),
    requestId: best ? best.requestId : "",
    bodyReadAttempted: Boolean(best && best.bodyReadAttempted),
    bodyRead: Boolean(best && best.bodyRead),
    bodyReadError: best ? best.bodyReadError || "" : "",
    bodyLength: best ? best.bodyLength : null,
    base64Encoded: best ? best.base64Encoded : null,
    url: best ? best.url : "",
    contentType: best ? best.contentType : "",
    responseSize: best ? best.receivedSize || best.contentLength || null : null,
    isValidHls: Boolean(analysis && analysis.isValidHls),
    hasExtM3u: Boolean(analysis && analysis.hasExtM3u),
    hasVersion: Boolean(analysis && analysis.hasVersion),
    hasTargetDuration: Boolean(analysis && analysis.hasTargetDuration),
    hasEndList: Boolean(analysis && analysis.hasEndList),
    hasExtXKey: Boolean(analysis && analysis.hasExtXKey),
    encryptionMethods: analysis ? analysis.encryptionMethods : [],
    hasKeyFormat: Boolean(analysis && analysis.hasKeyFormat),
    hasKeyUri: Boolean(analysis && analysis.hasKeyUri),
    segmentCount: analysis ? analysis.segmentCount : 0,
    totalDurationSeconds: analysis ? analysis.totalDurationSeconds : null,
    hasRelativeTsPaths: Boolean(analysis && analysis.hasRelativeTsPaths),
    hasAbsoluteExternalUrls: Boolean(analysis && analysis.hasAbsoluteExternalUrls),
    segmentExamples: analysis ? analysis.segmentExamples : []
  };
}

function scoreResource(item) {
  const contentType = item.contentType.toLowerCase();
  const reasons = [];
  let confidence = 0;
  const playlist = isPlaylistResource(item);
  const tsSegment = isTsSegmentResource(item);
  const businessJson = isBusinessJsonResource(item);
  const candidate = playlist || tsSegment || businessJson;
  let protectedMedia = Boolean(item.playlistAnalysis && item.playlistAnalysis.hasExtXKey);

  if (!candidate) {
    return {
      ...item,
      candidate: false,
      protected: false,
      confidence: 0,
      reasons: []
    };
  }

  if (playlist) {
    confidence += 80;
    reasons.push("命中真实 HLS 播放清单请求");
    if (contentType.includes("application/vnd.apple.mpegurl") || contentType.includes("application/x-mpegurl")) {
      confidence += 10;
      reasons.push(`Content-Type 为 HLS 清单类型：${item.contentType}`);
    }
    if (item.playlistAnalysis && item.playlistAnalysis.isValidHls) {
      confidence += 10;
      reasons.push("播放清单正文包含 #EXTM3U，已完成摘要分析");
    }
    if (protectedMedia) {
      reasons.push("播放清单声明了加密，不输出密钥 URI，不进入自动下载或解密阶段");
    }
  }

  if (tsSegment) {
    confidence += 25;
    reasons.push("命中真实 TS 媒体分片请求");
    if (item.tsSegment && item.tsSegment.hasSessionParams) {
      reasons.push(`TS 请求包含会话参数，报告中已脱敏：${item.tsSegment.sessionParamNames.join(", ")}`);
    }
  }

  if (businessJson) {
    confidence += 35;
    reasons.push("命中小鹅通回放业务 JSON 接口");
    if ((item.bodyKeywordHits || []).length > 0) {
      reasons.push(`业务接口正文摘要命中：${item.bodyKeywordHits.join(", ")}`);
    }
  }

  return {
    ...item,
    candidate,
    protected: protectedMedia,
    confidence,
    reasons
  };
}

function conclude(stats) {
  const playlist = stats.playlistAnalysis || {};
  if (playlist.bodyRead && playlist.hasExtXKey) {
    return "发现完整 HLS 播放清单，并检测到加密声明，不进入自动下载或解密阶段。";
  }
  if (playlist.bodyRead && !playlist.hasExtXKey) {
    return "发现完整 HLS 播放清单，未检测到播放清单级加密声明，可进入授权范围内的音频获取验证。";
  }
  return "发现媒体分片，但无法读取或确认播放清单正文。";
}

function shouldInspectBody(item) {
  const contentType = (item.contentType || "").toLowerCase();
  const contentLength = item.contentLength || item.encodedDataLength || 0;

  if (contentLength > MAX_TEXT_BODY_BYTES) {
    return false;
  }

  if (isPlaylistResource(item)) {
    return true;
  }

  if (contentType.includes("application/json") && isBusinessJsonResource(item)) {
    return true;
  }
  return false;
}

function registerPlaylistRequest(session, item) {
  item.playlistDetected = true;
  item.sanitizedUrl = sanitizeMediaUrl(item.url || "");
  session.playlistRequestIds.add(item.requestId);
}

function registerDirectMediaRequest(session, item) {
  item.sanitizedUrl = sanitizeMediaUrl(item.url || "");
  session.directMediaRequestIds.add(item.requestId);
}

function registerSegmentRequest(session, item) {
  item.sanitizedUrl = sanitizeMediaUrl(item.url || "");
  session.segmentRequestIds.add(item.requestId);
}

function scheduleDirectMediaFallback(session, item) {
  if (!session || session.mode !== "transcript" || session.transcript.playlistSent) {
    return;
  }
  session.pendingDirectMediaItem = item;
  updateCaptureDiagnostics(session, "已捕获 MP4 候选，短暂等待 HLS 清单优先出现。");
  scheduleTranscriptStatusPersist(session);
  if (session.directMediaFallbackTimer) {
    return;
  }
  session.directMediaFallbackTimer = setTimeout(() => {
    session.directMediaFallbackTimer = null;
    maybeStartDirectMediaTask(session).catch((taskError) => {
      session.transcript.status = "failed";
      session.transcript.phase = "失败";
      session.transcript.error = readableError(taskError);
      updateCaptureDiagnostics(session, session.transcript.error);
      persistTranscriptStatus(session).catch(() => {});
      completeTranscriptCapture(session).catch(() => {});
    });
  }, DIRECT_MEDIA_FALLBACK_DELAY_MS);
}

function scheduleSegmentFallback(session) {
  if (!session || session.mode !== "transcript" || session.transcript.playlistSent) {
    return;
  }
  if (!isSegmentFallbackAllowed(session.options)) {
    updateCaptureDiagnostics(session, "完整模式不能用已播放分片代替完整视频，继续等待完整播放清单或 MP4 媒体入口。");
    scheduleTranscriptStatusPersist(session);
    return;
  }
  const segments = getUsableSegmentItems(session);
  if (segments.length < MIN_SEGMENT_FALLBACK_COUNT) {
    updateCaptureDiagnostics(session, `已捕获 ${segments.length} 个媒体分片，继续等待更多分片或播放清单。`);
    scheduleTranscriptStatusPersist(session);
    return;
  }
  updateCaptureDiagnostics(session, `已捕获 ${segments.length} 个媒体分片，未发现清单时将尝试分片兜底。`);
  scheduleTranscriptStatusPersist(session);
  if (session.segmentFallbackTimer) {
    clearTimeout(session.segmentFallbackTimer);
  }
  session.segmentFallbackTimer = setTimeout(() => {
    session.segmentFallbackTimer = null;
    maybeStartSegmentTask(session).catch((taskError) => {
      session.transcript.status = "failed";
      session.transcript.phase = "失败";
      session.transcript.error = readableError(taskError);
      updateCaptureDiagnostics(session, session.transcript.error);
      persistTranscriptStatus(session).catch(() => {});
      completeTranscriptCapture(session).catch(() => {});
    });
  }, SEGMENT_FALLBACK_DELAY_MS);
}

function getUsableSegmentItems(session) {
  return Array.from(session.segmentRequestIds)
    .map((requestId) => session.requests.get(requestId))
    .filter((item) => item && item.url && !item.failed && item.finishedAt)
    .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
}

async function maybeStartSegmentTask(session) {
  if (session.transcript.playlistSent) {
    return false;
  }
  if (!isSegmentFallbackAllowed(session.options)) {
    return false;
  }
  const segments = getUsableSegmentItems(session).slice(0, 60);
  if (segments.length < MIN_SEGMENT_FALLBACK_COUNT) {
    return false;
  }

  if (session.directMediaFallbackTimer) {
    clearTimeout(session.directMediaFallbackTimer);
    session.directMediaFallbackTimer = null;
  }

  const first = segments[0];
  session.transcript.status = "submitting_task";
  session.transcript.phase = "已捕获媒体分片";
  updateCaptureDiagnostics(session, `使用 ${segments.length} 个已捕获媒体分片提交本地任务。`);
  await persistTranscriptStatus(session);

  const payload = {
    course_title: session.pageTitle || "未命名课程",
    playlist_url: first.url,
    media_url: first.url,
    media_kind: "segments",
    segment_urls: segments.map((item) => item.url),
    request_headers: first.safeRequestHeaders || {},
    playlist_summary: {
      has_end_list: true,
      has_ext_x_key: false,
      encryption_methods: [],
      has_key_uri: false,
      has_key_format: false,
      has_method_aes128: false,
      has_method_sample_aes: false,
      segment_count: segments.length,
      total_duration_seconds: null
    },
    model: session.options.model || "base",
    language: session.options.language || "zh",
    processing_mode: session.options.processingMode || "test_2min",
    output_mode: session.options.outputMode || "transcript"
  };

  if (Number.isFinite(session.options.testDurationSeconds) && session.options.testDurationSeconds > 0) {
    payload.test_duration_seconds = session.options.testDurationSeconds;
  }

  const response = await fetch(`${LOCAL_SERVICE_ORIGIN}/api/tasks`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  }).catch((error) => {
    throw new Error(`本地服务未启动或无法连接：${readableError(error)}`);
  });

  for (const item of segments) {
    clearPlaylistUrlFromMemory(item);
  }

  if (!response.ok) {
    throw new Error(`本地服务创建任务失败：${await readServiceError(response)}`);
  }

  const task = await response.json();
  session.transcript.playlistSent = true;
  session.transcript.taskId = task.task_id || "";
  session.transcript.status = task.status || "queued";
  session.transcript.phase = task.stage || "正在提取音频";
  session.transcript.outputDir = task.output_dir || "";
  session.transcript.processingMode = task.processing_mode || session.options.processingMode || "";
  session.transcript.currentStep = task.current_step || "";
  session.transcript.progressPercent = task.progress_percent ?? null;
  session.transcript.processedSeconds = task.processed_seconds ?? null;
  session.transcript.totalSeconds = task.total_seconds ?? null;
  session.transcript.audioDone = Boolean(task.audio_done);
  session.transcript.transcriptDone = Boolean(task.transcript_done);
  session.transcript.outputMode = task.output_mode || session.options.outputMode || "transcript";
  session.transcript.error = "";
  updateCaptureDiagnostics(session, "媒体分片兜底任务已创建。");
  await persistTranscriptStatus(session);
  await completeTranscriptCapture(session);
  return true;
}

async function maybeStartDirectMediaTask(session) {
  if (session.transcript.playlistSent || !session.pendingDirectMediaItem) {
    return false;
  }

  const item = session.pendingDirectMediaItem;
  session.transcript.status = "submitting_task";
  session.transcript.phase = "已捕获 MP4 媒体入口";
  updateCaptureDiagnostics(session, "未等到可处理 HLS 清单，改用 MP4 媒体入口提交本地任务。");
  await persistTranscriptStatus(session);

  const payload = {
    course_title: session.pageTitle || "未命名课程",
    playlist_url: item.url,
    media_url: item.url,
    media_kind: "mp4",
    request_headers: item.safeRequestHeaders || {},
    playlist_summary: {
      has_end_list: true,
      has_ext_x_key: false,
      encryption_methods: [],
      has_key_uri: false,
      has_key_format: false,
      has_method_aes128: false,
      has_method_sample_aes: false,
      segment_count: 0,
      total_duration_seconds: null
    },
    model: session.options.model || "base",
    language: session.options.language || "zh",
    processing_mode: session.options.processingMode || "full",
    output_mode: session.options.outputMode || "transcript"
  };

  if (Number.isFinite(session.options.testDurationSeconds) && session.options.testDurationSeconds > 0) {
    payload.test_duration_seconds = session.options.testDurationSeconds;
  }

  const response = await fetch(`${LOCAL_SERVICE_ORIGIN}/api/tasks`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  }).catch((error) => {
    throw new Error(`本地服务未启动或无法连接：${readableError(error)}`);
  });

  clearPlaylistUrlFromMemory(item);

  if (!response.ok) {
    throw new Error(`本地服务创建任务失败：${await readServiceError(response)}`);
  }

  const task = await response.json();
  session.transcript.playlistSent = true;
  session.transcript.taskId = task.task_id || "";
  session.transcript.status = task.status || "queued";
  session.transcript.phase = task.stage || "正在提取音频";
  session.transcript.outputDir = task.output_dir || "";
  session.transcript.processingMode = task.processing_mode || session.options.processingMode || "";
  session.transcript.currentStep = task.current_step || "";
  session.transcript.progressPercent = task.progress_percent ?? null;
  session.transcript.processedSeconds = task.processed_seconds ?? null;
  session.transcript.totalSeconds = task.total_seconds ?? null;
  session.transcript.audioDone = Boolean(task.audio_done);
  session.transcript.transcriptDone = Boolean(task.transcript_done);
  session.transcript.outputMode = task.output_mode || session.options.outputMode || "transcript";
  session.transcript.error = "";
  updateCaptureDiagnostics(session, "MP4 媒体入口任务已创建。");
  await persistTranscriptStatus(session);
  await completeTranscriptCapture(session);
  return true;
}

function isPlaylistResource(item) {
  const contentType = (item.contentType || "").toLowerCase();
  const path = getUrlPath(item.url || "").toLowerCase();
  return (
    contentType.includes("application/vnd.apple.mpegurl") ||
    contentType.includes("application/x-mpegurl") ||
    path.includes(".m3u8")
  );
}

function isDirectMediaResource(item) {
  const contentType = (item.contentType || "").toLowerCase();
  const path = getUrlPath(item.url || "").toLowerCase();
  return contentType.includes("video/mp4") || contentType.includes("audio/mp4") || /\.mp4(?:[?#]|$)/i.test(path);
}

function isTsSegmentResource(item) {
  const contentType = (item.contentType || "").toLowerCase();
  const path = getUrlPath(item.url || "").toLowerCase();
  return contentType.includes("video/mp2t") || path.includes(".ts");
}

function isSegmentFallbackAllowed(options) {
  return Boolean(
    options &&
    options.processingMode !== "full" &&
    Number.isFinite(options.testDurationSeconds) &&
    options.testDurationSeconds > 0
  );
}

function isBusinessJsonResource(item) {
  const contentType = (item.contentType || "").toLowerCase();
  const path = getUrlPath(item.url || "").toLowerCase();
  return (
    contentType.includes("application/json") &&
    BUSINESS_JSON_URL_TERMS.some((term) => path.includes(term))
  );
}

function analyzeHlsPlaylist(body, item) {
  const lines = body.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const extInfDurations = [];
  const segmentExamples = [];
  const encryptionMethods = new Set();
  let hasRelativeTsPaths = false;
  let hasAbsoluteExternalUrls = false;
  let hasKeyUri = false;
  let hasKeyFormat = false;

  for (const line of lines) {
    if (line.startsWith("#EXTINF:")) {
      const duration = Number.parseFloat(line.slice("#EXTINF:".length).split(",")[0]);
      if (Number.isFinite(duration)) {
        extInfDurations.push(duration);
      }
      continue;
    }

    if (line.startsWith("#EXT-X-KEY")) {
      const methodMatch = line.match(/METHOD=([^,\s]+)/i);
      if (methodMatch) {
        encryptionMethods.add(methodMatch[1].replace(/^"|"$/g, "").trim());
      }
      hasKeyUri = /URI=/i.test(line);
      hasKeyFormat = /KEYFORMAT=/i.test(line);
      continue;
    }

    if (line.startsWith("#")) {
      continue;
    }

    if (/^https?:\/\//i.test(line)) {
      hasAbsoluteExternalUrls = true;
    }

    if (/\.ts(?:[?#]|$)/i.test(line)) {
      if (!/^https?:\/\//i.test(line)) {
        hasRelativeTsPaths = true;
      }
      if (segmentExamples.length < 3) {
        segmentExamples.push(sanitizeSegmentReference(line));
      }
    }
  }

  const totalDurationSeconds = extInfDurations.reduce((sum, value) => sum + value, 0);
  const hasExtXKey = body.includes("#EXT-X-KEY");

  return {
    requestUrl: sanitizeMediaUrl(item.url || ""),
    contentType: item.contentType || "",
    responseSize: item.encodedDataLength || item.contentLength || null,
    isValidHls: body.includes("#EXTM3U"),
    hasExtM3u: body.includes("#EXTM3U"),
    hasStreamInf: body.includes("#EXT-X-STREAM-INF"),
    hasVersion: body.includes("#EXT-X-VERSION"),
    hasTargetDuration: body.includes("#EXT-X-TARGETDURATION"),
    hasEndList: body.includes("#EXT-X-ENDLIST"),
    hasExtXKey,
    encryptionMethods: Array.from(encryptionMethods),
    hasMethodAes128: /METHOD=AES-128/i.test(body),
    hasMethodSampleAes: /METHOD=SAMPLE-AES/i.test(body),
    hasKeyFormat,
    hasKeyUri,
    segmentCount: extInfDurations.length,
    totalDurationSeconds: Math.round(totalDurationSeconds * 1000) / 1000,
    hasRelativeTsPaths,
    hasAbsoluteExternalUrls,
    segmentExamples
  };
}

function buildBodyMarkers(body) {
  return {
    hasExtM3u: body.includes("#EXTM3U"),
    hasExtX: body.includes("#EXT-X-"),
    hasExtXKey: body.includes("#EXT-X-KEY"),
    hasExtXStreamInf: body.includes("#EXT-X-STREAM-INF"),
    hasExtXVersion: body.includes("#EXT-X-VERSION"),
    hasExtXTargetDuration: body.includes("#EXT-X-TARGETDURATION"),
    hasExtXEndList: body.includes("#EXT-X-ENDLIST"),
    hasMpd: /<MPD[\s>]/i.test(body),
    hasRepresentation: /<Representation[\s>]/i.test(body)
  };
}

function looksLikePlaylistUrl(url) {
  return /\.(m3u8|mpd)(?:[?#]|$)/i.test(url) || url.includes("m3u8") || url.includes("mpd");
}

function looksLikeMediaSegment(item) {
  const size = item.receivedSize || item.contentLength || 0;
  const type = (item.contentType || "").toLowerCase();
  const url = (item.url || "").toLowerCase();

  if (!item.isConsecutiveSimilar || size < 64 * 1024) {
    return false;
  }

  if (type.includes("video/") || type.includes("audio/") || type.includes("octet-stream")) {
    return true;
  }

  return /\.(ts|m4s|mp4|m4a|aac|mp3|cmfv|cmfa)(?:[?#]|$)/i.test(url);
}

function collectBodyKeywordHits(body) {
  const hits = new Set();
  const lower = body.toLowerCase();

  for (const keyword of BODY_KEYWORDS) {
    if (lower.includes(keyword.toLowerCase())) {
      hits.add(keyword);
    }
  }

  return Array.from(hits);
}

function collectProtectedSignals(item, text) {
  if (!text || typeof text !== "string") {
    return;
  }

  const lower = text.toLowerCase();
  if (/(^|[/?&#._-])key(?:[_-]?url)?([/?&#._=-]|$)/i.test(text)) {
    item.protectedSignals.push("key-address");
  }
  if (/(authorization|bearer\s+|access_token|license_url|licenseurl)/i.test(text)) {
    item.protectedSignals.push("authorization-or-license-info");
  }
  for (const pattern of PROTECTED_PATTERNS) {
    if (lower.includes(pattern)) {
      item.protectedSignals.push(pattern);
    }
  }
}

function parseTsSegmentInfo(rawUrl) {
  const result = {
    isTs: false,
    sequenceNumber: null,
    hasSessionParams: false,
    sessionParamNames: []
  };

  if (!rawUrl || !/\.ts(?:[?#]|$)/i.test(rawUrl)) {
    return result;
  }

  result.isTs = true;

  try {
    const url = new URL(rawUrl);
    const fileName = url.pathname.split("/").pop() || "";
    const numberMatch = fileName.match(/(?:^|[_-])(\d+)\.ts$/i) || fileName.match(/(\d+)\.ts$/i);
    if (numberMatch) {
      result.sequenceNumber = Number.parseInt(numberMatch[1], 10);
    }

    const sessionParamNames = Array.from(url.searchParams.keys()).filter((name) =>
      SESSION_QUERY_NAMES.some((part) => name.toLowerCase().includes(part))
    );
    result.sessionParamNames = Array.from(new Set(sessionParamNames)).sort();
    result.hasSessionParams = result.sessionParamNames.length > 0;
  } catch (error) {
    const numberMatch = rawUrl.match(/(?:^|[_-])(\d+)\.ts(?:[?#]|$)/i);
    if (numberMatch) {
      result.sequenceNumber = Number.parseInt(numberMatch[1], 10);
    }
  }

  return result;
}

function countBy(items, fieldName) {
  return items.reduce((counts, item) => {
    const key = item[fieldName] || "Unknown";
    counts[key] = (counts[key] || 0) + 1;
    return counts;
  }, {});
}

function getUrlPath(rawUrl) {
  try {
    return new URL(rawUrl).pathname;
  } catch (error) {
    return rawUrl.split("?")[0].split("#")[0];
  }
}

function sanitizeSegmentReference(reference) {
  try {
    const url = new URL(reference);
    url.search = url.search ? "?[REDACTED]" : "";
    url.hash = "";
    return url.pathname.split("/").pop() + url.search;
  } catch (error) {
    const withoutHash = reference.split("#")[0];
    const [path, query] = withoutHash.split("?");
    const fileName = path.split("/").pop() || path;
    return query ? `${fileName}?[REDACTED]` : fileName;
  }
}

function decodeBase64Text(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new TextDecoder("utf-8").decode(bytes);
}

function sanitizeMediaUrl(rawUrl) {
  if (!rawUrl) {
    return "";
  }

  try {
    const url = new URL(rawUrl);
    for (const name of Array.from(url.searchParams.keys())) {
      url.searchParams.set(name, "[REDACTED]");
    }
    url.hash = "";
    return url.toString().replace(/%5BREDACTED%5D/g, "[REDACTED]");
  } catch (error) {
    const [path] = rawUrl.split("#");
    return path.replace(/\?.*$/, "?[REDACTED]");
  }
}

function sanitizeUrl(rawUrl) {
  if (!rawUrl) {
    return "";
  }

  try {
    const url = new URL(rawUrl);
    for (const [name, value] of Array.from(url.searchParams.entries())) {
      const lowerName = name.toLowerCase();
      const lowerValue = value.toLowerCase();
      const sensitiveName = SENSITIVE_QUERY_NAMES.some((part) =>
        lowerName.includes(part)
      );
      const sensitiveValue =
        value.length > 48 ||
        /^[a-f0-9]{24,}$/i.test(value) ||
        /^[a-z0-9+/=_-]{32,}$/i.test(value) ||
        lowerValue.includes("bearer ");

      if (sensitiveName || sensitiveValue) {
        url.searchParams.set(name, "[REDACTED]");
      }
    }
    url.hash = "";
    return url.toString().replace(/%5BREDACTED%5D/g, "[REDACTED]");
  } catch (error) {
    return rawUrl.replace(/([?&][^=]*(?:token|sign|key|auth|secret)[^=]*=)[^&#]+/gi, "$1[REDACTED]");
  }
}

function sanitizeErrorText(text) {
  if (!text) {
    return "";
  }
  return String(text)
    .replace(/https?:\/\/[^\s"']+/gi, (value) => sanitizeUrl(value))
    .replace(/(authorization|cookie|token|sign|signature|uuid|time)=([^&\s"']+)/gi, "$1=[REDACTED]");
}

async function readServiceError(response) {
  const text = await response.text().catch(() => "");
  if (!text) {
    return response.statusText || `HTTP ${response.status}`;
  }
  try {
    const parsed = JSON.parse(text);
    if (parsed && parsed.detail) {
      return sanitizeErrorText(parsed.detail);
    }
  } catch (error) {
    // Fall through to sanitized raw text.
  }
  return sanitizeErrorText(text);
}

function normalizeUrlPattern(rawUrl) {
  if (!rawUrl) {
    return "";
  }

  try {
    const url = new URL(rawUrl);
    const path = url.pathname
      .replace(/[0-9a-f]{8,}/gi, "{hex}")
      .replace(/\d{2,}/g, "{num}")
      .replace(/seg(?:ment)?[-_]?{num}/gi, "segment-{num}");
    const queryNames = Array.from(url.searchParams.keys()).sort().join("&");
    return `${url.origin}${path}?${queryNames}`;
  } catch (error) {
    return rawUrl
      .replace(/[0-9a-f]{8,}/gi, "{hex}")
      .replace(/\d{2,}/g, "{num}");
  }
}

function pickHeader(headers, name) {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers || {})) {
    if (key.toLowerCase() === target) {
      return Array.isArray(value) ? value.join(", ") : String(value);
    }
  }
  return "";
}

function buildSafeRequestHeaders(headers) {
  const result = {};
  for (const [key, value] of Object.entries(headers || {})) {
    const lower = key.toLowerCase();
    if (!SAFE_REQUEST_HEADER_NAMES.includes(lower) || value === undefined || value === null) {
      continue;
    }
    const text = (Array.isArray(value) ? value.join(", ") : String(value)).trim();
    if (!text || /[\r\n]/.test(text)) {
      continue;
    }
    result[lower] = text.slice(0, 1000);
  }
  return result;
}

function normalizeContentType(contentType) {
  return String(contentType || "").split(";")[0].trim().toLowerCase();
}

function parseContentLength(value) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function firstActiveTabId() {
  const iterator = activeProbes.keys();
  const next = iterator.next();
  return next.done ? null : next.value;
}

function debuggerAttach(target) {
  return new Promise((resolve, reject) => {
    chrome.debugger.attach(target, DEBUGGER_PROTOCOL_VERSION, () => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
      } else {
        resolve();
      }
    });
  });
}

function debuggerDetach(target) {
  return new Promise((resolve, reject) => {
    chrome.debugger.detach(target, () => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
      } else {
        resolve();
      }
    });
  });
}

function debuggerCommand(target, method, params) {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand(target, method, params || {}, (result) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
      } else {
        resolve(result);
      }
    });
  });
}

function sendNativeMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, message, (response) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
      } else {
        resolve(response);
      }
    });
  });
}

function chromePromise(fn, thisArg, ...args) {
  return new Promise((resolve, reject) => {
    fn.call(thisArg, ...args, (...results) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
      } else {
        resolve(results);
      }
    });
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readableError(error) {
  if (!error) {
    return "未知错误";
  }
  return error.message || String(error);
}

if (typeof module !== "undefined") {
  module.exports = {
    analyzeHlsPlaylist,
    buildSafeRequestHeaders,
    isDirectMediaResource,
    isPlaylistResource,
    isSegmentFallbackAllowed,
    isTsSegmentResource
  };
}
