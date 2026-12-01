const SERVER_BASE = "http://127.0.0.1:17890";

async function callLocal(path, method = "GET", body = null) {
  try {
    const opts = { method, headers: { "Content-Type": "application/json" } };
    if (body !== null) opts.body = JSON.stringify(body);
    const res = await fetch(`${SERVER_BASE}${path}`, opts);
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok && data.ok !== false, status: res.status, ...data };
  } catch (err) {
    return {
      ok: false,
      error: "连不上本地服务 127.0.0.1:17890，请先在项目目录运行 npm start 启动服务",
      detail: err?.message || String(err),
    };
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "CHECK_HEALTH") {
    callLocal("/health", "GET").then(sendResponse);
    return true;
  }
  if (msg?.type === "GENERATE_REPLY") {
    callLocal("/generate", "POST", msg.payload).then(sendResponse);
    return true;
  }
  if (msg?.type === "SAVE_SAMPLE") {
    callLocal("/save-sample", "POST", msg.payload).then(sendResponse);
    return true;
  }
  return false;
});
