chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.type !== "downloadTranscript") {
    return false;
  }

  const mime = message.mime || "text/plain;charset=utf-8";
  const url = toDataUrl(message.content || "", mime);

  chrome.downloads.download(
    {
      url,
        filename: message.filename || "飞书妙记逐字稿.txt",
      saveAs: true
    },
    (downloadId) => {
      if (chrome.runtime.lastError) {
        sendResponse({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      sendResponse({ ok: true, downloadId });
    }
  );

  return true;
});

function toDataUrl(content, mime) {
  const bytes = new TextEncoder().encode(content);
  let binary = "";
  const chunkSize = 0x8000;

  for (let index = 0; index < bytes.length; index += chunkSize) {
    const chunk = bytes.subarray(index, index + chunkSize);
    binary += String.fromCharCode(...chunk);
  }

  return `data:${mime};base64,${btoa(binary)}`;
}
