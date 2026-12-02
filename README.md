# x-style-reply

> Local-first Chrome/Edge extension + lightweight RAG bridge server for drafting human-style X (Twitter) replies with local LLMs (LM Studio / Ollama / llama.cpp).
>
> 本地优先的 X (Twitter) 个人风格回复浏览器插件：复用本地大模型 + 动态风格向量召回，0.8～1.2 秒极速起草，支持一边回推一边无痛攒个人语料与 LoRA 微调数据集。

---

## 核心特性 (Features)

- **本地极速、隐私安全**：零外部依赖纯 Node.js 本地服务（`127.0.0.1:17890`），直连本地 OpenAI 兼容接口（LM Studio / Ollama / llama.cpp），默认关闭冗余思考链，1 秒内出草稿。
- **动态个人风格 RAG**：按场景自动从本地语料库召回与原帖最贴近的历史风格样本（支持本地 Embedding 向量检索，无 Embedding 模型时自动降级关键词检索）。
- **干净短句排版 & 可选表情**：自动去除中英文标点并按短句空行分段，适配 X 底层 Draft.js 编辑器（发到评论区不丢换行），支持一键开关自然 Emoji。
- **多角度切换**：内置 `暧昧（默认・轻撩谐音梗）` / `交友（真诚破冰）` / `老一辈（早安吉祥祝福体 🌹）` / `随口` / `补充` / `提问` / `锐评` 七种角度 + `🔄 换一条` 防重复重试。
- **人机协同，绝不自动刷评**：点击 `✨ 风格回复` 只负责将草稿填入 X 回复框，**不自动点击发送**，由你审阅微调后手动发布。
- **越用越像你闭环（Save-to-Corpus）**：微调满意后点一下 `⭐ 存为语料`，自动脱敏（手机号 / 邮箱 / 链接 / 密钥 / 金额）并去重写入本地语料库、实时更新向量索引，同时导出成对的 `原帖 → 你的终稿` SFT JSONL 数据，留给后续 LoRA 微调。

---

## 工作原理 (Architecture)

```text
[X / Twitter (Chrome / Edge Extension MV3)]
   ├── 抓取当前推文正文与作者
   ├── 回复框下方工具条：✨ 风格回复 | 角度 | 😊 表情 | 🔄 换一条 | ⭐ 存为语料
   └── 通过 background.js 请求本地 127.0.0.1:17890（绕开页面 CSP / CORS）
          │
          ▼
[Local Node Bridge Server (server/server.mjs)]
   ├── 本地风格库检索 (data/style_index.json + OpenAI-compatible Embeddings)
   ├── 调用本地模型 (/v1/chat/completions, reasoning_effort="none")
   ├── 后处理：去标点、空行短句分段、保护表情
   └── 接收「存为语料」：PII 脱敏 → 更新语料库与向量 → 导出 LoRA SFT JSONL
```

---

## 快速开始 (Quick Start)

### 1. 准备本地模型服务
推荐使用 [LM Studio](https://lmstudio.ai/)（或任意 OpenAI 兼容本地服务）：
- 加载一个本地对话模型（如 `qwen3.5-9b` / `qwen3-8b` 等）并开启 Local Server（默认 `http://127.0.0.1:1234/v1`）。
- （可选）加载一个本地 Embedding 模型（如 `text-embedding-nomic-embed-text-v1.5`）以启用语义向量召回；不加载时会自动降级为标签/关键词匹配。

### 2. 启动本地桥接服务（需 Node.js >= 18）
```bash
git clone https://github.com/tang730125633/x-style-reply.git
cd x-style-reply

# 首次运行会自动从 data/style_corpus.example.json 初始化本地语料库
npm start

# （可选）若本地有 Embedding 模型，可构建向量索引提升召回精度
npm run build-index
```

### 3. 加载 Chrome / Edge 扩展
1. 打开 `chrome://extensions`（Edge 打开 `edge://extensions`）
2. 打开右上角 **开发者模式**
3. 点击 **加载已解压的扩展程序**，选择仓库内的 `extension/` 目录
4. 打开 `https://x.com`，点开任意推文的回复框，即可看到 `✨ 风格回复` 工具条；也可以直接点击浏览器右上角扩展图标在弹窗中测试。

---

## 环境变量配置 (Configuration)

| 变量名 | 默认值 | 说明 |
|---|---|---|
| `LM_STUDIO_URL` | `http://127.0.0.1:1234/v1` | 本地 OpenAI 兼容推理接口地址 |
| `X_REPLY_MODEL` | `qwen3.5-9b-local` | 对话模型 ID（与 `/v1/models` 返回一致） |
| `X_REPLY_EMBED_MODEL` | `text-embedding-nomic-embed-text-v1.5` | 本地 Embedding 模型 ID |
| `X_REPLY_DISABLE_REASONING` | `true` | 是否传 `reasoning_effort: "none"` 跳过思考链提速 |
| `X_REPLY_PORT` | `17890` | 本地桥接服务监听端口 |
| `STYLE_DATA_DIR` | `./data` | 个人风格语料库与向量索引存放目录 |
| `X_SFT_PATH` | `./data/x_reply_sft.jsonl` | 「存为语料」导出的 SFT 微调数据路径 |

---

## 隐私与安全声明
- 默认只绑定 `127.0.0.1`，所有推文与风格语料完全留在本地机器，不上传任何第三方服务器。
- `.gitignore` 已默认忽略 `data/style_corpus.json`、`data/style_index.json` 和 `data/*.jsonl`，防止个人语料误提交到公开仓库。
- 本插件仅作为个人写作起草辅助工具，不提供任何自动发布或批量评论功能。

---

## License

[MIT](./LICENSE) © 2026 tang730125633
