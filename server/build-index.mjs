/**
 * Build local vector index (data/style_index.json) from data/style_corpus.json
 * using an OpenAI-compatible embeddings endpoint (e.g. LM Studio nomic-embed-text-v1.5).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.STYLE_DATA_DIR
  ? path.resolve(process.env.STYLE_DATA_DIR)
  : path.resolve(__dirname, "..", "data");

const CORPUS_PATH = path.join(DATA_DIR, "style_corpus.json");
const EXAMPLE_PATH = path.resolve(__dirname, "..", "data", "style_corpus.example.json");
const INDEX_PATH = path.join(DATA_DIR, "style_index.json");
const LM_BASE = (process.env.LM_STUDIO_URL || "http://127.0.0.1:1234/v1").replace(/\/+$/, "");
const EMBED_MODEL = process.env.X_REPLY_EMBED_MODEL || "text-embedding-nomic-embed-text-v1.5";

function normalize(vec) {
  let sum = 0;
  for (const v of vec) sum += v * v;
  const norm = Math.sqrt(sum) || 1;
  return vec.map((v) => v / norm);
}

async function main() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(CORPUS_PATH) && fs.existsSync(EXAMPLE_PATH)) {
    fs.copyFileSync(EXAMPLE_PATH, CORPUS_PATH);
  }
  const corpus = JSON.parse(fs.readFileSync(CORPUS_PATH, "utf8"));
  const inputs = corpus.map(
    (item) =>
      `search_document: 模式:${item.mode} 场景:${item.context || ""} 标签:${(item.tags || []).join(" ")} 示例:${item.text.replace(/\n+/g, " ")}`
  );

  const res = await fetch(`${LM_BASE}/embeddings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: EMBED_MODEL, input: inputs }),
  });
  if (!res.ok) throw new Error(`Embeddings HTTP ${res.status}: ${await res.text()}`);
  const data = await res.json();
  const vectors = data.data.sort((a, b) => a.index - b.index).map((x) => normalize(x.embedding));

  const index = {
    model: EMBED_MODEL,
    dim: vectors[0]?.length || 0,
    builtAt: new Date().toISOString(),
    items: corpus.map((item, i) => ({ ...item, vector: vectors[i] })),
  };
  fs.writeFileSync(INDEX_PATH, JSON.stringify(index, null, 2), "utf8");
  console.log(`Built ${INDEX_PATH} (${index.items.length} items, dim=${index.dim})`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
