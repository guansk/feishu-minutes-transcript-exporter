const startButton = document.getElementById("start");
const stopButton = document.getElementById("stop");
const downloadTxtButton = document.getElementById("download-txt");
const downloadJsonButton = document.getElementById("download-json");
const pageStatus = document.getElementById("page-status");
const progressFill = document.getElementById("progress-fill");
const progressText = document.getElementById("progress-text");
const message = document.getElementById("message");

let activeTabId = null;
let pollTimer = null;

init();

startButton.addEventListener("click", async () => {
  clearMessage();
  const response = await sendToActiveTab({
    type: "startCapture",
    options: {
      settleMs: 260,
      maxIdleRounds: 10,
      maxRounds: 1400
    }
  });

  if (!response.ok) {
    setMessage(response.error || "启动失败");
    return;
  }

  pollStatus();
  startPolling();
});

stopButton.addEventListener("click", async () => {
  clearMessage();
  await sendToActiveTab({ type: "stopCapture" });
  pollStatus();
});

downloadTxtButton.addEventListener("click", () => download("txt"));
downloadJsonButton.addEventListener("click", () => download("json"));

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTabId = tab?.id || null;

  if (!tab || !isMinutesUrl(tab.url || "")) {
    pageStatus.textContent = "请在飞书妙记页面使用";
    setButtonsDisabled(true);
    return;
  }

  pageStatus.textContent = "当前页面可用";
  await ensureContentScript();
  await pollStatus();
  startPolling();
}

async function ensureContentScript() {
  const response = await sendToActiveTab({ type: "getStatus" }, { quiet: true });
  if (response.ok) {
    return;
  }

  await chrome.scripting.executeScript({
    target: { tabId: activeTabId },
    files: ["content.js"]
  });
}

async function pollStatus() {
  const response = await sendToActiveTab({ type: "getStatus" }, { quiet: true });
  if (!response.ok) {
    setMessage(response.error || "无法读取页面状态");
    return;
  }
  renderStatus(response);
}

function renderStatus(status) {
  const progress = status.progress;
  const lastResult = status.lastResult;
  const running = Boolean(status.running);

  startButton.disabled = running;
  stopButton.disabled = !running;
  downloadTxtButton.disabled = running || !lastResult?.ok || !lastResult.count;
  downloadJsonButton.disabled = running || !lastResult?.ok || !lastResult.count;

  if (!progress) {
    progressFill.style.width = "0%";
    progressText.textContent = "未开始";
    return;
  }

  progressFill.style.width = `${progress.percent || 0}%`;

  if (progress.phase === "done") {
    progressText.textContent = `完成：${progress.count || 0} 段`;
    return;
  }

  if (progress.phase === "error") {
    progressText.textContent = "采集失败";
    setMessage(lastResult?.error || "采集失败");
    return;
  }

  progressText.textContent = `采集中：${progress.count || 0} 段，${progress.percent || 0}%`;
}

function startPolling() {
  stopPolling();
  pollTimer = setInterval(pollStatus, 600);
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

async function download(format) {
  clearMessage();
  const response = await sendToActiveTab({ type: "downloadLast", format });
  if (!response.ok) {
    setMessage(response.error || "导出失败");
  }
}

async function sendToActiveTab(payload, options = {}) {
  if (!activeTabId) {
    return { ok: false, error: "找不到当前标签页" };
  }

  try {
    const response = await chrome.tabs.sendMessage(activeTabId, payload);
    return response || { ok: false, error: "页面没有响应" };
  } catch (error) {
    if (!options.quiet) {
      setMessage(error.message || String(error));
    }
    return { ok: false, error: error.message || String(error) };
  }
}

function setButtonsDisabled(disabled) {
  startButton.disabled = disabled;
  stopButton.disabled = true;
  downloadTxtButton.disabled = true;
  downloadJsonButton.disabled = true;
}

function setMessage(value) {
  message.textContent = value || "";
}

function clearMessage() {
  setMessage("");
}

function isMinutesUrl(url) {
  return /^https:\/\/[^/]+\.(feishu\.cn|larksuite\.com)\/minutes\//.test(url);
}
