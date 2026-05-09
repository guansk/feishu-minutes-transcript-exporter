(function () {
  const STATE_KEY = "__feishuMinutesTranscriptExporter";

  if (window[STATE_KEY]) {
    return;
  }

  const state = {
    running: false,
    stopped: false,
    entries: new Map(),
    progress: null,
    lastResult: null
  };

  window[STATE_KEY] = state;

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) {
      return false;
    }

    if (message.type === "getStatus") {
      sendResponse(getStatus());
      return false;
    }

    if (message.type === "stopCapture") {
      state.stopped = true;
      sendResponse(getStatus());
      return false;
    }

    if (message.type === "startCapture") {
      if (state.running) {
        sendResponse({ ok: false, error: "正在采集中，请稍候。", status: getStatus() });
        return false;
      }

      state.running = true;
      state.stopped = false;
      state.entries = new Map();
      state.progress = {
        phase: "starting",
        count: 0,
        scrollTop: 0,
        scrollHeight: 0,
        clientHeight: 0,
        percent: 0
      };

      captureTranscript(message.options || {})
        .then((result) => {
          state.lastResult = result;
          state.running = false;
          state.progress = {
            phase: "done",
            count: result.entries.length,
            scrollTop: result.scrollTop,
            scrollHeight: result.scrollHeight,
            clientHeight: result.clientHeight,
            percent: 100
          };
        })
        .catch((error) => {
          state.lastResult = { ok: false, error: error.message || String(error), entries: [] };
          state.running = false;
          state.progress = {
            phase: "error",
            count: state.entries.size,
            scrollTop: 0,
            scrollHeight: 0,
            clientHeight: 0,
            percent: 0
          };
        });

      sendResponse({ ok: true, status: getStatus() });
      return false;
    }

    if (message.type === "downloadLast") {
      const result = state.lastResult;
      if (!result || !result.ok || !result.entries.length) {
        sendResponse({ ok: false, error: "暂无可导出的采集结果。" });
        return false;
      }

      const format = message.format === "json" ? "json" : "txt";
      const title = sanitizeFilename(result.title || "feishu-minutes");
      const filename = `${title}-transcript-${formatLocalTimestamp(new Date())}.${format}`;
      const payload = format === "json" ? toJson(result) : toText(result);

      chrome.runtime.sendMessage(
        {
          type: "downloadTranscript",
          filename,
          mime: format === "json" ? "application/json;charset=utf-8" : "text/plain;charset=utf-8",
          content: payload
        },
        (response) => {
          sendResponse(response || { ok: false, error: "下载失败。" });
        }
      );
      return true;
    }

    return false;
  });

  async function captureTranscript(options) {
    const holder = await waitForTranscriptHolder();
    const originalScrollTop = holder.scrollTop;
    const settleMs = numberOr(options.settleMs, 260);
    const maxIdleRounds = numberOr(options.maxIdleRounds, 10);
    const maxRounds = numberOr(options.maxRounds, 1400);

    holder.scrollTop = 0;
    holder.dispatchEvent(new Event("scroll", { bubbles: true }));
    await delay(settleMs * 2);

    let previousScrollTop = -1;
    let previousCount = -1;
    let idleRounds = 0;

    for (let round = 0; round < maxRounds; round += 1) {
      if (state.stopped) {
        break;
      }

      await waitForListPaint(holder, settleMs);
      collectVisibleEntries();

      const metrics = getScrollMetrics(holder);
      state.progress = {
        phase: "capturing",
        count: state.entries.size,
        scrollTop: metrics.scrollTop,
        scrollHeight: metrics.scrollHeight,
        clientHeight: metrics.clientHeight,
        percent: metrics.percent
      };

      const atBottom = metrics.scrollTop + metrics.clientHeight >= metrics.scrollHeight - 2;
      const unchanged = metrics.scrollTop === previousScrollTop && state.entries.size === previousCount;

      if (atBottom && unchanged) {
        idleRounds += 1;
      } else {
        idleRounds = 0;
      }

      if (idleRounds >= maxIdleRounds) {
        break;
      }

      previousScrollTop = metrics.scrollTop;
      previousCount = state.entries.size;

      const step = Math.max(160, Math.floor(metrics.clientHeight * 0.42));
      holder.scrollTop = Math.min(metrics.scrollHeight, metrics.scrollTop + step);
      holder.dispatchEvent(new Event("scroll", { bubbles: true }));
    }

    for (let index = 0; index < 4; index += 1) {
      await waitForListPaint(holder, settleMs);
      collectVisibleEntries();
    }

    const entries = sortEntries([...state.entries.values()]);
    const metrics = getScrollMetrics(holder);
    holder.scrollTop = originalScrollTop;
    holder.dispatchEvent(new Event("scroll", { bubbles: true }));

    return {
      ok: true,
      title: getTitle(),
      url: location.href,
      capturedAt: new Date().toISOString(),
      stats: getStats(entries),
      entries,
      scrollTop: metrics.scrollTop,
      scrollHeight: metrics.scrollHeight,
      clientHeight: metrics.clientHeight
    };
  }

  function collectVisibleEntries() {
    const items = document.querySelectorAll(".transcript-editor .transcript-paragraph-item");
    for (const item of items) {
      const speaker = getAttr(item, ".p-user-name", "user-name-content");
      const deviceOwner = getAttr(item, ".paragraph-device-owner", "device-owner-content");
      const time = getAttr(item, ".p-time", "time-content");
      const zoneId = item.querySelector(".paragraph-content-editor")?.getAttribute("data-zone-id") || "";
      const text = getTranscriptText(item);

      if (!time || !text) {
        continue;
      }

      const key = zoneId || `${time}|${speaker}|${text}`;
      state.entries.set(key, {
        id: key,
        time,
        seconds: parseTime(time),
        speaker,
        deviceOwner,
        text
      });
    }
  }

  function getTranscriptText(root) {
    return [...root.querySelectorAll(".minutes-sentence-wrapper")]
      .map((sentence) => [...sentence.querySelectorAll('span[data-string="true"]')]
        .map((node) => node.textContent || "")
        .join(""))
      .join("")
      .replace(/\u200b/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function getAttr(root, selector, attr) {
    return root.querySelector(selector)?.getAttribute(attr)?.trim() || "";
  }

  async function waitForTranscriptHolder() {
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      const holder = document.querySelector(".transcript-editor .rc-virtual-list-holder");
      if (holder) {
        return holder;
      }
      await delay(200);
    }
    throw new Error("未找到文字记录列表，请先打开飞书妙记的“文字记录”页签。");
  }

  async function waitForListPaint(holder, settleMs) {
    await delay(settleMs);
    await new Promise((resolve) => requestAnimationFrame(() => resolve()));
    if (!holder.isConnected) {
      throw new Error("文字记录列表已消失，请刷新页面后重试。");
    }
  }

  function getScrollMetrics(holder) {
    const scrollTop = Math.round(holder.scrollTop);
    const scrollHeight = Math.round(holder.scrollHeight);
    const clientHeight = Math.round(holder.clientHeight);
    const maxScroll = Math.max(1, scrollHeight - clientHeight);
    const percent = Math.max(0, Math.min(100, Math.round((scrollTop / maxScroll) * 100)));
    return { scrollTop, scrollHeight, clientHeight, percent };
  }

  function getStatus() {
    return {
      ok: true,
      running: state.running,
      progress: state.progress,
      lastResult: state.lastResult
        ? {
            ok: state.lastResult.ok,
            error: state.lastResult.error,
            count: state.lastResult.entries?.length || 0,
            title: state.lastResult.title || ""
          }
        : null
    };
  }

  function sortEntries(entries) {
    return entries.sort((a, b) => {
      if (a.seconds !== b.seconds) {
        return a.seconds - b.seconds;
      }
      return String(a.id).localeCompare(String(b.id));
    });
  }

  function getStats(entries) {
    return {
      count: entries.length,
      firstTime: entries[0]?.time || "",
      lastTime: entries[entries.length - 1]?.time || ""
    };
  }

  function toText(result) {
    const lines = [
      result.title || "飞书妙记逐字稿",
      result.url || "",
      `采集时间: ${result.capturedAt}`,
      `段落数: ${result.entries.length}`,
      `时间范围: ${result.stats?.firstTime || ""} - ${result.stats?.lastTime || ""}`,
      ""
    ];

    for (const entry of result.entries) {
      const speaker = entry.speaker || "未知发言人";
      const device = entry.deviceOwner ? ` (${entry.deviceOwner})` : "";
      lines.push(`[${entry.time}] ${speaker}${device}`);
      lines.push(entry.text);
      lines.push("");
    }

    return lines.join("\n");
  }

  function toJson(result) {
    return JSON.stringify(
      {
        title: result.title,
        url: result.url,
        capturedAt: result.capturedAt,
        stats: result.stats,
        entries: result.entries
      },
      null,
      2
    );
  }

  function getTitle() {
    const titleText = document.title?.trim();
    if (titleText) {
      return titleText.replace(/\s+-\s+.*$/, "");
    }
    return "feishu-minutes";
  }

  function parseTime(time) {
    const parts = String(time)
      .split(":")
      .map((part) => Number.parseInt(part, 10))
      .filter((part) => Number.isFinite(part));
    if (parts.length === 3) {
      return parts[0] * 3600 + parts[1] * 60 + parts[2];
    }
    if (parts.length === 2) {
      return parts[0] * 60 + parts[1];
    }
    return 0;
  }

  function sanitizeFilename(value) {
    return String(value || "feishu-minutes")
      .replace(/[\\/:*?"<>|]/g, "_")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120);
  }

  function formatLocalTimestamp(date) {
    const pad = (value) => String(value).padStart(2, "0");
    return [
      date.getFullYear(),
      pad(date.getMonth() + 1),
      pad(date.getDate())
    ].join("") + "-" + [
      pad(date.getHours()),
      pad(date.getMinutes()),
      pad(date.getSeconds())
    ].join("");
  }

  function numberOr(value, fallback) {
    return Number.isFinite(Number(value)) ? Number(value) : fallback;
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
})();
