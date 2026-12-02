/**
 * x-style-reply — Local X/Twitter Style Reply Bridge Server (127.0.0.1:17890)
 *
 * - Cross-platform (Windows / macOS / Linux), zero external npm dependencies
 * - Reuses local OpenAI-compatible LLM (LM Studio / Ollama / llama.cpp) + local embeddings RAG
 * - Auto-strips punctuation, formats blank-line short paragraphs, optional natural emoji
 * - POST /save-sample auto-redacts PII, deduplicates, updates local style corpus & vector index,
 *   and exports paired SFT JSONL for future LoRA fine-tuning.
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATA_DIR = path.resolve(__dirname, "..", "data");

const HOST = process.env.X_REPLY_HOST || "127.0.0.1";
const PORT = Number(process.env.X_REPLY_PORT || 17890);

const LM_BASE = (process.env.LM_STUDIO_URL || "http://127.0.0.1:1234/v1").replace(/\/+$/, "");
const CHAT_MODEL = process.env.X_REPLY_MODEL || "qwen3.5-9b-local";
const EMBED_MODEL = process.env.X_REPLY_EMBED_MODEL || "text-embedding-nomic-embed-text-v1.5";
const DISABLE_REASONING = process.env.X_REPLY_DISABLE_REASONING !== "false";

const DATA_DIR = process.env.STYLE_DATA_DIR ? path.resolve(process.env.STYLE_DATA_DIR) : DEFAULT_DATA_DIR;
const CORPUS_PATH = path.join(DATA_DIR, "style_corpus.json");
const INDEX_PATH = path.join(DATA_DIR, "style_index.json");
const WORLDVIEW_PATH = path.join(DATA_DIR, "worldview.md");
const EXAMPLE_CORPUS_PATH = path.join(DEFAULT_DATA_DIR, "style_corpus.example.json");
const X_SFT_PATH = process.env.X_SFT_PATH
  ? path.resolve(process.env.X_SFT_PATH)
  : path.join(DATA_DIR, "x_reply_sft.jsonl");

const ANGLE_HINTS = {
  flirt: "高级轻暧昧：结合原帖具体关键词玩谐音土味情话、嘴贫反差装熟或欲扬先抑轻撩，短促好玩有画面感，绝不油腻。",
  me: "本人思想分身：严格按照用户 18 维真实三观与访谈口吻评论原帖，先给真实判断、讲透大白话本质，不端水不客套、有独立思考锋芒。",
  friend: "真诚交友破冰：表达同频共鸣、轻松混个脸熟、自然留个互动话口（像遇到对胃口的网友随手交个朋友），不卑不亢不推销。",
  elder: "老一辈/老辈子神评体：融合「抖音大叔大姨评论区抽象文学」（如刚喂完猪/刚放完牛/刚体检完就刷到友友作品了、友友在哪发财 🙏🙏🙏、吓姨一跳原来在玩抽象、小神兽真会玩、高质、生活费够花不）和「中老年早安祝福体」（平安顺意、吃好睡好 🌹🌹🌹 👍👍👍），反差喜剧感拉满。",
  default: "像真人刷推随口接一句大白话，平实随性、懒散接地气，不吹捧不客套。",
  add: "顺着原帖随口补一句实在想法或经验，大白话、别像老师讲课。",
  question: "顺着原帖随口反问一句你真好奇的点，简短直接。",
  sharp: "直指槽点随口吐槽一句，接地气带点网感，别写长篇大道理。",
};

let indexCache = null;
let indexMtime = 0;
let worldviewCache = "";
let worldviewMtime = 0;

function loadWorldview() {
  try {
    if (fs.existsSync(WORLDVIEW_PATH)) {
      const st = fs.statSync(WORLDVIEW_PATH);
      if (st.mtimeMs === worldviewMtime) return worldviewCache;
      worldviewCache = fs.readFileSync(WORLDVIEW_PATH, "utf8").trim();
      worldviewMtime = st.mtimeMs;
      return worldviewCache;
    }
  } catch {
    // ignore
  }
  return "";
}

function ensureCorpusExists() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(CORPUS_PATH) && fs.existsSync(EXAMPLE_CORPUS_PATH)) {
    fs.copyFileSync(EXAMPLE_CORPUS_PATH, CORPUS_PATH);
    console.log(`[init] Copied starter corpus to ${CORPUS_PATH}`);
  }
}

function loadIndex() {
  ensureCorpusExists();
  try {
    if (fs.existsSync(INDEX_PATH)) {
      const st = fs.statSync(INDEX_PATH);
      if (indexCache && st.mtimeMs === indexMtime) return indexCache;
      indexCache = JSON.parse(fs.readFileSync(INDEX_PATH, "utf8"));
      indexMtime = st.mtimeMs;
      return indexCache;
    }
    if (fs.existsSync(CORPUS_PATH)) {
      const items = JSON.parse(fs.readFileSync(CORPUS_PATH, "utf8"));
      return { model: EMBED_MODEL, dim: 0, items };
    }
  } catch (err) {
    console.warn("[warn] failed loading style index:", err.message);
  }
  return { model: EMBED_MODEL, dim: 0, items: [] };
}

function normalizeVec(v) {
  let s = 0;
  for (const x of v) s += x * x;
  const n = Math.sqrt(s) || 1;
  return v.map((x) => x / n);
}

function dot(a, b) {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i] * b[i];
  return s;
}

async function embedOne(text, timeoutMs = 1500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${LM_BASE}/embeddings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: EMBED_MODEL, input: [text] }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    const vec = data?.data?.[0]?.embedding;
    return vec ? normalizeVec(vec) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function keywordScore(query, item) {
  const hay = `${item.context || ""} ${(item.tags || []).join(" ")} ${item.text || ""}`.toLowerCase();
  const q = query.toLowerCase();
  let score = 0;
  for (const tag of item.tags || []) {
    const t = tag.toLowerCase();
    if (t && q.includes(t)) score += t.length >= 2 ? 3 : 1.5;
  }
  for (let i = 0; i < q.length - 1; i++) {
    const bg = q.slice(i, i + 2);
    if (bg.trim().length === 2 && hay.includes(bg)) score += 0.35;
  }
  return score;
}

async function retrieveExamples(tweetText, targetMode, angle = "flirt", topK = 3) {
  const index = loadIndex();
  let pool =
    targetMode === "worldview"
      ? (index.items || []).filter((x) => x.intent === "worldview" || x.mode === "me")
      : (index.items || []).filter((x) => x.mode === targetMode);
  if (targetMode === "twitter" && angle !== "sharp") {
    const gentlePool = pool.filter((x) => !String(x.intent || "").startsWith("x_rant_"));
    if (gentlePool.length >= 2) pool = gentlePool;
  }
  if (pool.length === 0) return [];

  const hasVectors = pool.some((it) => Array.isArray(it.vector) && it.vector.length > 0);
  const qVec = hasVectors ? await embedOne(`search_query: 模式:${targetMode} ${tweetText.slice(0, 280)}`) : null;
  const scored = pool.map((item) => {
    const vecScore = qVec && Array.isArray(item.vector) ? dot(qVec, item.vector) : 0;
    // Stronger Chinese keyword boost so pun triggers (e.g. 犯困/吃面/下雨/咖啡/猫) rank #1 reliably
    const kwScore = keywordScore(tweetText, item) * (qVec ? 0.25 : 1);
    return { item, score: vecScore + kwScore };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK).map((x) => x.item);
}

function cleanNaturalReply(raw) {
  let s = (raw || "").trim();
  s = s.replace(/^```[a-z]*\s*/i, "").replace(/\s*```$/i, "").trim();
  s = s.replace(/^(回复如下|可以这样回|推荐回复|推文回复|回复)[:：\s]*/i, "");
  s = s.replace(/^[“"'「『]+|[”"'」』]+$/g, "").trim();
  return s;
}

function enforceShortLines(raw, maxLines = 3) {
  const s = cleanNaturalReply(raw);
  const rawLines = s
    .split(/\r?\n+/)
    .flatMap((line) => line.split(/[，。！？；,;!?\u3001]+/))
    .map((line) =>
      line
        .replace(/^[-*•\d.]+\s+/, "")
        .replace(/[，。！？、,.!?;；:：“”"'「」『』（）()~～—…·《》<>【】\[\]]+/g, "")
        .trim()
    )
    .filter(Boolean);

  const merged = [];
  const emojiOnlyRe = /^[\p{Extended_Pictographic}\uFE0F\u200D\s]+$/u;
  for (const l of rawLines) {
    if (merged.length > 0 && emojiOnlyRe.test(l)) {
      merged[merged.length - 1] = `${merged[merged.length - 1]} ${l}`;
    } else if (merged[merged.length - 1] !== l) {
      merged.push(l);
    }
  }
  return merged.slice(0, maxLines).join("\n\n");
}

function sanitizePII(text) {
  return (text || "")
    .replace(/\b(sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b/g, "[API密钥]")
    .replace(/https?:\/\/[^\s]+/gi, "[链接]")
    .replace(/\bsession-[0-9a-f-]{8,}\b/gi, "[会话ID]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[邮箱]")
    .replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, "[手机号]")
    .replace(/(?<!\d)\d{15,19}[Xx]?(?!\d)/g, "[敏感编号]")
    .replace(/\b\d{3,7}\s?(元|块|rmb|美刀|美元|\$)/gi, "[金额]")
    .trim();
}

function dedupKey(text) {
  return (text || "").toLowerCase().replace(/[\s，。！？、,.!?;；:："'“”‘’()（）\-—]/g, "");
}

async function handleHealth() {
  const index = loadIndex();
  const items = index.items || [];
  let lmStudioOk = false;
  let modelLoaded = false;
  try {
    const r = await fetch(`${LM_BASE}/models`);
    if (r.ok) {
      lmStudioOk = true;
      const d = await r.json();
      modelLoaded = (d.data || []).some((m) => m.id === CHAT_MODEL);
    }
  } catch {
    lmStudioOk = false;
  }
  return {
    ok: true,
    lmStudioOk,
    modelLoaded,
    model: CHAT_MODEL,
    corpusCount: items.length,
    twitterCount: items.filter((x) => x.mode === "twitter").length,
  };
}

async function handleGenerate(body) {
  const tweetText = String(body.tweetText || "").trim();
  if (!tweetText) {
    return { status: 400, payload: { ok: false, error: "未获取到推文正文" } };
  }
  const author = String(body.author || "").trim();
  const angle = ANGLE_HINTS[body.angle] ? body.angle : "flirt";
  const avoidPrevious = String(body.avoidPrevious || "").trim();
  const withEmoji = body.withEmoji !== false;
  const isFriend = angle === "friend";
  const isFlirt = angle === "flirt";
  const isElder = angle === "elder";
  const isMe = angle === "me";

  const t0 = Date.now();
  const targetMode = isFlirt ? "flirt" : isMe ? "worldview" : isFriend ? "friend" : isElder ? "elder" : "twitter";
  let examples = await retrieveExamples(tweetText, targetMode, angle, 3);
  if (examples.length === 0 && (isFlirt || isFriend || isElder || isMe)) {
    examples = await retrieveExamples(tweetText, "twitter", angle, 2);
  }
  const maxLines = isElder ? 2 : isMe ? 4 : 3;
  // Pre-format retrieved examples into the EXACT blank-line no-punctuation style so instructions & examples align 100%
  const exampleBlock = examples
    .map((ex) => {
      const formattedEx = enforceShortLines(ex.text, maxLines);
      return ex.context ? `原帖：${ex.context.replace(/^回复推文：/, "")}\n回复：\n${formattedEx}` : `---\n${formattedEx}`;
    })
    .join("\n\n");

  const emojiRule = withEmoji
    ? isElder
      ? "- 只在最后一行末尾带 1 组老辈子表情（如 🌹🌹 或 🙏🙏🙏 或 👍👍👍 或 🍵🌹，严禁堆砌多组不同表情）"
      : isMe
        ? "- 表情必须极度克制：可以不加表情，或只在最后一行顺手带 1 个自然表情（如 😂 😅 👀），绝不堆砌营销号表情"
        : isFlirt
          ? "- 最多在最后一行末尾顺手带 1 个俏皮表情（只允许 😏 😉 👀 😂 🥹 🤭 之一），禁用油腻爱心刷屏和 👏🎉✨🚀"
          : isFriend
            ? "- 最多在最后一行末尾顺手带 1 个自然友善的表情（只允许 🤝 👀 😂 👍 之一），禁用 👏🎉✨🚀"
            : "- 最多在最后一行末尾顺手带 1 个克制的表情（只允许 😂 😅 👀 🤔 😭 🤡 之一），禁用 👏🎉✨🚀💡🔥💪 等客服/夸夸表情"
    : "- 不要使用任何 emoji 表情符号";

  const angleExtraRules = isElder
    ? [
        "- **短促老辈子神评（只挑 1 个梗点到为止，绝不贪多堆砌）**：",
        "  - 要么一句大叔大姨反差神评（如“刚喂完猪就刷到友友了 / 最近在哪发财呢 🙏🙏🙏”或“吓姨一跳原来在玩抽象 / 小神兽真会玩 😊😊”）",
        "  - 要么一句简短长辈祝福（如“别太辛苦记得吃好睡好 / 平安顺意 🌹🌹”）",
        "- 严禁把多个梗全塞进一条里，只写 2 行短句、总字数 10～24 字，每行空一行，不用任何标点",
      ]
    : isFlirt
      ? [
          "- **升级版轻暧昧 3 选 1（挑最贴合原帖的一招）**：",
          "  1. **原帖关键词谐音梗**：紧扣原帖里的词（如困/咖啡→为你所困、吃面→再见一面、买油→I love you、下雨/加班/猫/熬夜等），2～3 行先铺垫再反转抖包袱",
          "  2. **嘴贫反差装熟**：表面漫不经心或轻吐槽，实则夸人/轻撩（如“就喜欢看流量低的 / 好像专门拍给我看的”、“好吧我们复合吧 / 当时没发现这么好看”）",
          "  3. **轻推拉留勾子**：一句俏皮调侃让对方忍不住想回你，轻松好玩、绝不油腻低俗",
          "- 必须紧扣原帖内容现挂接梗，不要生搬硬套无关的土味情话",
        ]
      : isFriend
        ? [
            "- **真诚交友破冰**：先顺着原帖具体内容说一句走心共鸣或夸一句实在的话，再顺手抛出轻松的“混个脸熟 / 交个朋友 / 常交流”信号，自然大方、绝不卑微也不像营销号拉人",
          ]
        : [];

  const worldviewBlock = !isFlirt && !isElder ? loadWorldview() : "";

  const systemPrompt = isElder
    ? [
        "你是抖音/微信评论区「模仿老辈子」极短神评助手。只输出最终可直接发送的正文，不加任何解释或引号。",
        "",
        "硬性要求：",
        "- **必须极短**：只写 2 行短句（总共 10～24 个字），每行之间空一行，不用任何标点符号",
        ...angleExtraRules,
        emojiRule,
        "",
        "参考范例（只学老辈子神态，必须比范例更简短干脆）：",
        exampleBlock,
      ].join("\n")
    : isMe
      ? [
          "你是用户本人的思想与口吻分身。请完全站在用户自己的世界观、判断逻辑和自然口语习惯上，对这条推文发表真实看法。只输出最终可直接发送的正文，不加任何解释或引号。",
          "",
          "硬性要求：",
          "- 写 **3～4 行短句**（总共约 25～55 个字），每行之间空一行，不用任何标点符号",
          "- **像用户本人随口聊想法**：直指核心、口语大白话、坦诚通透、不端着、不讲官话",
          "- **只挑与原帖最贴合的 1～2 个思考点展开**，严禁生硬堆砌多条口号，严禁使用“一方面……另一方面……”或任何 AI 总结腔/夸夸腔",
          emojiRule,
          "- 绝不编造用户没经历过的具体细节",
          ...(worldviewBlock ? ["", worldviewBlock] : []),
          "",
          "用户本人过往真实观点表达（学习这种直白、透彻的思考节奏）：",
          exampleBlock,
        ].join("\n")
      : [
          "你是用户在 X 上刷推随手回复的分身。只输出最终可直接发送的极短正文，不加任何解释或引号。",
          "",
          "硬性要求：",
          "- **必须极短**：总共只写 10～28 个字，拆成 2～3 行短句，每行之间空一行，不用任何标点符号",
          "- **说真人大白话**：像瘫在椅子上刷手机随手打出来的话，随性、直接、有活人感",
          "- **严禁 AI 味与夸夸腔**：严禁出现“太牛啦”“恭喜”“解锁”“辛苦了”“必须庆祝”“继续冲”“确实如此”“深有同感”“非常有启发”“底层逻辑”“护城河”“值得”“建议”“我觉得你可以”",
          ...angleExtraRules,
          emojiRule,
          "- 绝不编造具体私事，只学下面范例的短促口语节奏和接梗脑洞",
          "- 原帖若是纯英文则用极简口语英文，否则用中文大白话",
          ...(worldviewBlock ? ["", worldviewBlock] : []),
          "",
          `本次角度：${ANGLE_HINTS[angle]}`,
          "",
          "风格参考范例（注意短句节奏、空行排版和接梗方式）：",
          exampleBlock,
        ].join("\n");

  let userPrompt = author ? `作者：${author}\n原帖：\n${tweetText}` : `原帖：\n${tweetText}`;
  if (avoidPrevious) {
    userPrompt += `\n\n（换个完全不同的短句角度，不要重复：${avoidPrevious}）`;
  }

  const reqPayload = {
    model: CHAT_MODEL,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    temperature: avoidPrevious ? 0.9 : 0.72,
    max_tokens: isElder ? 56 : isMe ? 120 : 72,
  };
  if (DISABLE_REASONING) reqPayload.reasoning_effort = "none";

  const res = await fetch(`${LM_BASE}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(reqPayload),
  });

  if (!res.ok) {
    const errTxt = await res.text();
    return { status: 502, payload: { ok: false, error: `LM Studio 错误 (${res.status}): ${errTxt.slice(0, 200)}` } };
  }

  const data = await res.json();
  const rawReply = data?.choices?.[0]?.message?.content || "";
  const reply = enforceShortLines(rawReply, maxLines);

  return {
    status: 200,
    payload: {
      ok: true,
      reply,
      rawReply,
      angle,
      usedExampleIds: examples.map((x) => x.id),
      latencyMs: Date.now() - t0,
    },
  };
}

async function handleSaveSample(body) {
  ensureCorpusExists();
  const rawTweet = String(body.tweetText || "").trim();
  const rawReply = String(body.replyText || "").trim();
  const angle = String(body.angle || "flirt").trim();
  const isFriend = angle === "friend";
  const isFlirt = angle === "flirt";
  const isElder = angle === "elder";
  const isMe = angle === "me";

  if (dedupKey(rawReply).length < 4) {
    return { status: 400, payload: { ok: false, error: "回复内容太短，至少 4 个有效字再入库" } };
  }

  const cleanReply = sanitizePII(rawReply);
  const cleanTweet = sanitizePII(rawTweet).slice(0, 240);

  const corpus = fs.existsSync(CORPUS_PATH) ? JSON.parse(fs.readFileSync(CORPUS_PATH, "utf8")) : [];
  const key = dedupKey(cleanReply);
  if (corpus.some((x) => dedupKey(x.text) === key)) {
    return { status: 200, payload: { ok: true, duplicate: true, totalCorpus: corpus.length } };
  }

  const mode = isFlirt ? "flirt" : isMe ? "me" : isFriend ? "friend" : isElder ? "elder" : "twitter";
  const prefix = isFlirt ? "fl" : isMe ? "wv" : isFriend ? "fr" : isElder ? "el" : "tw";
  let maxNum = 0;
  for (const item of corpus) {
    const m = String(item.id || "").match(new RegExp(`^${prefix}_(\\d+)$`));
    if (m) maxNum = Math.max(maxNum, Number(m[1]));
  }
  const newId = `${prefix}_${String(maxNum + 1).padStart(2, "0")}`;
  const contextText = cleanTweet ? `回复推文：${cleanTweet}` : "用户真实 Twitter 表达";

  const newEntry = {
    id: newId,
    mode,
    audience: "public",
    intent: isMe ? "worldview" : `x_reply_${angle}`,
    tags: [isFlirt ? "暧昧" : isMe ? "我的风格" : isFriend ? "交友" : isElder ? "老一辈" : "Twitter", "真实回复", angle],
    context: contextText,
    text: cleanReply,
  };

  corpus.push(newEntry);
  fs.writeFileSync(CORPUS_PATH, JSON.stringify(corpus, null, 2), "utf8");

  const docStr = `search_document: 模式:${mode} 场景:${newEntry.context} 标签:${newEntry.tags.join(" ")} 示例:${cleanReply.replace(/\n+/g, " ")}`;
  const vec = await embedOne(docStr, 3000);
  const index = loadIndex();
  index.items = index.items || [];
  index.items.push(vec ? { ...newEntry, vector: vec } : newEntry);
  index.builtAt = new Date().toISOString();
  fs.writeFileSync(INDEX_PATH, JSON.stringify(index, null, 2), "utf8");
  indexCache = index;
  indexMtime = fs.statSync(INDEX_PATH).mtimeMs;

  const sftSystem = "你是用户在 X 上的个人风格回复助手。用极简自然口语、空行短句无标点回复，避免AI套话。";
  const sftRecord = {
    id: newId,
    category: isFlirt ? "flirt" : isMe ? "worldview" : isFriend ? "friend" : isElder ? "elder" : "style",
    source: "x_style_reply",
    hasTweetContext: Boolean(cleanTweet),
    savedAt: new Date().toISOString(),
    messages: [
      { role: "system", content: sftSystem },
      {
        role: "user",
        content: cleanTweet ? `帮我写一条 Twitter 回复，原帖说：${cleanTweet}` : "帮我写一条简短的 Twitter 互动回复。",
      },
      { role: "assistant", content: cleanReply },
    ],
  };
  fs.mkdirSync(path.dirname(X_SFT_PATH), { recursive: true });
  fs.appendFileSync(X_SFT_PATH, JSON.stringify(sftRecord) + "\n", "utf8");

  return {
    status: 200,
    payload: {
      ok: true,
      duplicate: false,
      id: newId,
      embedded: Boolean(vec),
      totalCorpus: corpus.length,
    },
  };
}

function sendJson(res, status, obj) {
  const data = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(data);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let buf = "";
    req.on("data", (chunk) => {
      buf += chunk;
      if (buf.length > 1024 * 1024) reject(new Error("Body too large"));
    });
    req.on("end", () => {
      try {
        resolve(buf ? JSON.parse(buf) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    sendJson(res, 204, {});
    return;
  }

  try {
    if (req.method === "GET" && req.url === "/health") {
      sendJson(res, 200, await handleHealth());
      return;
    }
    if (req.method === "POST" && req.url === "/generate") {
      const body = await readJsonBody(req);
      const out = await handleGenerate(body);
      sendJson(res, out.status, out.payload);
      return;
    }
    if (req.method === "POST" && req.url === "/save-sample") {
      const body = await readJsonBody(req);
      const out = await handleSaveSample(body);
      sendJson(res, out.status, out.payload);
      return;
    }
    sendJson(res, 404, { ok: false, error: "Not found" });
  } catch (err) {
    console.error("[error]", err);
    sendJson(res, 500, { ok: false, error: err.message || "Internal server error" });
  }
});

ensureCorpusExists();
server.listen(PORT, HOST, () => {
  console.log(`x-style-reply server running at http://${HOST}:${PORT}`);
  console.log(`LLM: ${LM_BASE} (${CHAT_MODEL}) | Data dir: ${DATA_DIR}`);
});
