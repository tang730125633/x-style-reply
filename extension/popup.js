const badge = document.getElementById("statusBadge");
const metaInfo = document.getElementById("metaInfo");
const defaultAngleEl = document.getElementById("defaultAngle");
const testTweetEl = document.getElementById("testTweet");
const testGenBtn = document.getElementById("testGenBtn");
const testSaveBtn = document.getElementById("testSaveBtn");
const testOut = document.getElementById("testOut");
const tipMsg = document.getElementById("tipMsg");

chrome.storage.local.get(["defaultAngle", "anglePresetVersion"], (res) => {
  if ((res?.anglePresetVersion || 0) < 2) {
    defaultAngleEl.value = "flirt";
    chrome.storage.local.set({ defaultAngle: "flirt", anglePresetVersion: 2 });
  } else if (res?.defaultAngle && Array.from(defaultAngleEl.options).some((o) => o.value === res.defaultAngle)) {
    defaultAngleEl.value = res.defaultAngle;
  } else {
    defaultAngleEl.value = "flirt";
  }
});

defaultAngleEl.addEventListener("change", () => {
  chrome.storage.local.set({ defaultAngle: defaultAngleEl.value, anglePresetVersion: 2 });
});

function refreshHealth() {
  chrome.runtime.sendMessage({ type: "CHECK_HEALTH" }, (resp) => {
    if (!resp?.ok) {
      badge.textContent = "未启动";
      badge.className = "badge err";
      metaInfo.textContent = resp?.error || "请先启动本地服务 127.0.0.1:17890";
      return;
    }
    if (!resp.lmStudioOk || !resp.modelLoaded) {
      badge.textContent = "缺模型";
      badge.className = "badge err";
      metaInfo.textContent = `桥接服务在线，但 LM Studio 未加载 ${resp.model}`;
      return;
    }
    badge.textContent = "已就绪";
    badge.className = "badge ok";
    metaInfo.textContent = `模型：${resp.model} | 风格库：共 ${resp.corpusCount} 条（Twitter ${resp.twitterCount} 条）`;
  });
}

testGenBtn.addEventListener("click", () => {
  const tweetText = testTweetEl.value.trim();
  if (!tweetText) {
    tipMsg.textContent = "先贴一段推文正文再试";
    return;
  }
  testGenBtn.disabled = true;
  tipMsg.textContent = "生成中...";
  chrome.runtime.sendMessage(
    { type: "GENERATE_REPLY", payload: { tweetText, angle: defaultAngleEl.value } },
    (resp) => {
      testGenBtn.disabled = false;
      if (!resp?.ok) {
        tipMsg.textContent = resp?.error || "生成失败";
        return;
      }
      testOut.innerText = resp.reply;
      tipMsg.textContent = `完成 (${((resp.latencyMs || 0) / 1000).toFixed(2)}s) | 召回参考：[${(resp.usedExampleIds || []).join(", ")}]`;
    }
  );
});

testSaveBtn.addEventListener("click", () => {
  const replyText = testOut.innerText.trim();
  if (!replyText) {
    tipMsg.textContent = "先生成或输入一段回复再保存";
    return;
  }
  testSaveBtn.disabled = true;
  chrome.runtime.sendMessage(
    { type: "SAVE_SAMPLE", payload: { tweetText: testTweetEl.value.trim(), replyText, angle: defaultAngleEl.value } },
    (resp) => {
      testSaveBtn.disabled = false;
      if (!resp?.ok) {
        tipMsg.textContent = resp?.error || "入库失败";
        return;
      }
      tipMsg.textContent = resp.duplicate
        ? `库里已有相同语料 (共 ${resp.totalCorpus} 条)`
        : `✅ 已入库 ${resp.id}，向量与 LoRA 数据已同步更新 (共 ${resp.totalCorpus} 条)`;
      refreshHealth();
    }
  );
});

refreshHealth();
