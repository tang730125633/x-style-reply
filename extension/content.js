(() => {
  const BAR_ATTR = "data-x-style-injected";
  const lastDraftByEditor = new WeakMap();
  const VALID_ANGLES = ["flirt", "me", "friend", "elder", "default", "add", "question", "sharp"];
  let defaultAngle = "flirt";
  let defaultEmoji = true;

  try {
    chrome.storage.local.get(["defaultAngle", "defaultEmoji", "anglePresetVersion"], (res) => {
      if ((res?.anglePresetVersion || 0) < 2) {
        defaultAngle = "flirt";
        chrome.storage.local.set({ defaultAngle: "flirt", anglePresetVersion: 2 });
      } else if (res?.defaultAngle && VALID_ANGLES.includes(res.defaultAngle)) {
        defaultAngle = res.defaultAngle;
      }
      if (typeof res?.defaultEmoji === "boolean") {
        defaultEmoji = res.defaultEmoji;
      }
    });
  } catch {
    // ignore storage errors
  }

  function extractTweetContext(editorEl) {
    const dialog = editorEl.closest('[role="dialog"]');
    if (dialog) {
      const tweetEl = dialog.querySelector('article[data-testid="tweet"]') || dialog;
      const textEl = tweetEl.querySelector('[data-testid="tweetText"]');
      const userEl = tweetEl.querySelector('[data-testid="User-Name"]');
      if (textEl) {
        return {
          tweetText: textEl.innerText.trim(),
          author: userEl ? userEl.innerText.split("\n")[0].trim() : "",
        };
      }
    }

    const articles = Array.from(document.querySelectorAll('article[data-testid="tweet"]'));
    if (location.pathname.includes("/status/") && articles.length > 0) {
      let target = articles[0];
      for (const art of articles) {
        if (art.compareDocumentPosition(editorEl) & Node.DOCUMENT_POSITION_FOLLOWING) {
          target = art;
        }
      }
      const textEl = target.querySelector('[data-testid="tweetText"]');
      const userEl = target.querySelector('[data-testid="User-Name"]');
      if (textEl) {
        return {
          tweetText: textEl.innerText.trim(),
          author: userEl ? userEl.innerText.split("\n")[0].trim() : "",
        };
      }
    }

    const allTexts = Array.from(document.querySelectorAll('[data-testid="tweetText"]'));
    for (let i = allTexts.length - 1; i >= 0; i--) {
      if (allTexts[i].compareDocumentPosition(editorEl) & Node.DOCUMENT_POSITION_FOLLOWING) {
        return { tweetText: allTexts[i].innerText.trim(), author: "" };
      }
    }

    return { tweetText: "", author: "" };
  }

  function getEditorText(editorEl) {
    // Read Draft.js blocks cleanly so multi-line blank lines are preserved when saving samples too
    const blocks = editorEl.querySelectorAll('[data-block="true"]');
    if (blocks.length > 0) {
      return Array.from(blocks)
        .map((b) => (b.innerText || "").replace(/\u00a0/g, " ").replace(/\n/g, "").trim())
        .join("\n")
        .trim();
    }
    return (editorEl.innerText || "").replace(/\u00a0/g, " ").trim();
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function selectAllEditor(editorEl) {
    editorEl.focus();
    const sel = window.getSelection();
    if (sel) {
      const range = document.createRange();
      range.selectNodeContents(editorEl);
      sel.removeAllRanges();
      sel.addRange(range);
    }
  }

  /**
   * Reliable Draft.js multi-line insertion for X.com:
   * X's Draft.js flattens raw `\n` inside a single block on submit!
   * Real line breaks MUST be separate `[data-block="true"]` blocks.
   */
  async function insertTextIntoXEditor(editorEl, rawText) {
    const normalized = String(rawText || "").replace(/\r\n/g, "\n");
    const lines = normalized.split("\n");
    const expectedBlocks = lines.length;

    // 1. Clear existing text via selection + delete
    selectAllEditor(editorEl);
    if (getEditorText(editorEl).length > 0) {
      document.execCommand("delete", false, null);
      await sleep(30);
    }

    // 2. Try Draft.js native paste with plain text only (Draft.js splits \n into real ContentBlocks)
    try {
      editorEl.focus();
      const dt = new DataTransfer();
      dt.setData("text/plain", normalized);
      const pasteEvent = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      });
      editorEl.dispatchEvent(pasteEvent);
      await sleep(60);

      const blockCount = editorEl.querySelectorAll('[data-block="true"]').length;
      if (getEditorText(editorEl).length > 0 && (expectedBlocks === 1 || blockCount >= expectedBlocks)) {
        return true;
      }
    } catch {
      // Fall through to block-by-block insertion
    }

    // 3. Fallback: line-by-line insertText + real Enter keydown / insertParagraph to force Draft.js splitBlock
    selectAllEditor(editorEl);
    document.execCommand("delete", false, null);
    await sleep(30);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.length > 0) {
        document.execCommand("insertText", false, line);
      }
      if (i < lines.length - 1) {
        const beforeBlocks = editorEl.querySelectorAll('[data-block="true"]').length;
        // Dispatch synthetic Enter keydown (Draft.js editOnKeyDown -> splitBlock)
        editorEl.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            code: "Enter",
            keyCode: 13,
            which: 13,
            bubbles: true,
            cancelable: true,
          })
        );
        await sleep(20);
        // If Draft.js didn't split on synthetic keydown, trigger insertParagraph beforeinput/execCommand
        if (editorEl.querySelectorAll('[data-block="true"]').length <= beforeBlocks) {
          editorEl.dispatchEvent(
            new InputEvent("beforeinput", {
              inputType: "insertParagraph",
              bubbles: true,
              cancelable: true,
            })
          );
          await sleep(15);
        }
        if (editorEl.querySelectorAll('[data-block="true"]').length <= beforeBlocks) {
          document.execCommand("insertParagraph", false, null);
          await sleep(15);
        }
      }
    }
    return true;
  }

  function isReplyComposer(editorEl) {
    if (editorEl.closest('[role="dialog"]')) {
      return Boolean(editorEl.closest('[role="dialog"]').querySelector('[data-testid="tweetText"]'));
    }
    return location.pathname.includes("/status/");
  }

  function sendRuntimeMessage(msg) {
    return new Promise((resolve) => {
      try {
        if (!chrome?.runtime?.id) {
          resolve({ ok: false, error: "插件刚更新，请按 F5 刷新当前 X 页面" });
          return;
        }
        chrome.runtime.sendMessage(msg, (resp) => {
          if (chrome.runtime.lastError) {
            const errMsg = chrome.runtime.lastError.message || "";
            if (/context invalidated/i.test(errMsg)) {
              resolve({ ok: false, error: "插件刚更新，请按 F5 刷新当前 X 页面" });
            } else {
              resolve({ ok: false, error: errMsg });
            }
          } else {
            resolve(resp || { ok: false, error: "无响应" });
          }
        });
      } catch (err) {
        const errMsg = err?.message || String(err);
        if (/context invalidated/i.test(errMsg)) {
          resolve({ ok: false, error: "插件刚更新，请按 F5 刷新当前 X 页面" });
        } else {
          resolve({ ok: false, error: errMsg });
        }
      }
    });
  }

  function attachBar(editorEl) {
    if (!isReplyComposer(editorEl)) return;
    const composerRoot =
      editorEl.closest('[data-testid="tweetTextarea_0RichTextInputContainer"]')?.parentElement?.parentElement ||
      editorEl.parentElement?.parentElement;
    if (!composerRoot || composerRoot.querySelector(`[${BAR_ATTR}]`)) return;

    const bar = document.createElement("div");
    bar.className = "x-style-bar";
    bar.setAttribute(BAR_ATTR, "1");

    const genBtn = document.createElement("button");
    genBtn.type = "button";
    genBtn.className = "x-style-btn x-style-btn-primary";
    genBtn.textContent = "✨ 风格回复";

    const select = document.createElement("select");
    select.className = "x-style-select";
    select.title = "回复角度";
    [
      ["flirt", "暧昧"],
      ["me", "我的风格"],
      ["friend", "交友"],
      ["elder", "老一辈"],
      ["default", "随口"],
      ["add", "补充"],
      ["question", "提问"],
      ["sharp", "锐评"],
    ].forEach(([val, label]) => {
      const opt = document.createElement("option");
      opt.value = val;
      opt.textContent = label;
      if (val === defaultAngle) opt.selected = true;
      select.appendChild(opt);
    });

    // Emoji toggle button (on by default)
    let useEmoji = defaultEmoji;
    const emojiBtn = document.createElement("button");
    emojiBtn.type = "button";
    emojiBtn.className = "x-style-btn" + (useEmoji ? " is-active" : "");
    emojiBtn.textContent = useEmoji ? "😊 表情开" : "😶 无表情";
    emojiBtn.title = "开关回复里的自然 emoji 表情";
    emojiBtn.addEventListener("click", () => {
      useEmoji = !useEmoji;
      emojiBtn.textContent = useEmoji ? "😊 表情开" : "😶 无表情";
      emojiBtn.className = "x-style-btn" + (useEmoji ? " is-active" : "");
      try {
        chrome.storage.local.set({ defaultEmoji: useEmoji });
      } catch {
        // ignore
      }
    });

    const regenBtn = document.createElement("button");
    regenBtn.type = "button";
    regenBtn.className = "x-style-btn";
    regenBtn.textContent = "🔄 换一条";
    regenBtn.title = "换个角度重新生成";

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "x-style-btn";
    saveBtn.textContent = "⭐ 存为语料";
    saveBtn.title = "把你当前输入框里改好的回复存入风格库和 LoRA 训练集";

    const statusEl = document.createElement("span");
    statusEl.className = "x-style-status";

    function setStatus(text, kind = "") {
      statusEl.textContent = text;
      statusEl.className = "x-style-status" + (kind ? ` is-${kind}` : "");
    }

    async function doGenerate(avoidPrev = false) {
      const ctx = extractTweetContext(editorEl);
      if (!ctx.tweetText) {
        setStatus("没抓到原帖文字", "error");
        return;
      }
      genBtn.disabled = true;
      regenBtn.disabled = true;
      setStatus("生成中...");

      const resp = await sendRuntimeMessage({
        type: "GENERATE_REPLY",
        payload: {
          tweetText: ctx.tweetText,
          author: ctx.author,
          angle: select.value,
          withEmoji: useEmoji,
          avoidPrevious: avoidPrev ? lastDraftByEditor.get(editorEl) || getEditorText(editorEl) : "",
        },
      });

      genBtn.disabled = false;
      regenBtn.disabled = false;

      if (!resp?.ok || !resp.reply) {
        setStatus(resp?.error || "生成失败", "error");
        return;
      }

      lastDraftByEditor.set(editorEl, resp.reply);
      await insertTextIntoXEditor(editorEl, resp.reply);
      const sec = ((resp.latencyMs || 0) / 1000).toFixed(1);
      setStatus(`已填入 (${sec}s)`, "ok");
    }

    genBtn.addEventListener("click", () => doGenerate(false));
    regenBtn.addEventListener("click", () => doGenerate(true));

    saveBtn.addEventListener("click", async () => {
      const currentReply = getEditorText(editorEl);
      if (!currentReply || currentReply.length < 4) {
        setStatus("输入框太短，先生成或写完再存", "error");
        return;
      }
      const ctx = extractTweetContext(editorEl);
      saveBtn.disabled = true;
      setStatus("入库中...");

      const resp = await sendRuntimeMessage({
        type: "SAVE_SAMPLE",
        payload: {
          tweetText: ctx.tweetText,
          replyText: currentReply,
          author: ctx.author,
          angle: select.value,
        },
      });

      saveBtn.disabled = false;
      if (!resp?.ok) {
        setStatus(resp?.error || "入库失败", "error");
        return;
      }
      if (resp.duplicate) {
        setStatus(`库里已有相同语料 (共${resp.totalCorpus}条)`, "ok");
      } else {
        setStatus(`✅ 已入库 ${resp.id} (共${resp.totalCorpus}条)`, "ok");
      }
    });

    bar.append(genBtn, select, emojiBtn, regenBtn, saveBtn, statusEl);
    composerRoot.appendChild(bar);
  }

  function scan() {
    const editors = document.querySelectorAll('[data-testid="tweetTextarea_0"][contenteditable="true"]');
    editors.forEach(attachBar);
  }

  const observer = new MutationObserver(() => {
    scan();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  scan();
})();
