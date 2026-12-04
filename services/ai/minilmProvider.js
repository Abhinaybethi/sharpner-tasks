"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { CATEGORY_EXAMPLES } = require("./categoryExamples");

const DEFAULT_MODEL = "Xenova/all-MiniLM-L6-v2";
const DEFAULT_DTYPE = "q8";
const EMBEDDING_CACHE_MAX = 600;
const PERSONAL_EXAMPLE_BOOST = 0.025;

const embeddingCache = new Map();
const queue = [];
let activeInference = 0;
let transformersModule = null;

const state = {
  status: "idle",
  error: null,
  extractor: null,
  loadPromise: null,
  warmupMs: null,
  lastLatencyMs: null,
  inferenceCount: 0,
  categoryEmbeddings: null,
  modelSizeBytes: 0,
  modelFileCount: 0,
  loadedAt: null,
};

function getModelId() {
  return String(process.env.AI_MODEL || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
}

function getDtype() {
  const value = String(process.env.AI_MODEL_DTYPE || DEFAULT_DTYPE).trim().toLowerCase();
  return ["q8", "int8", "uint8", "fp32", "fp16"].includes(value) ? value : DEFAULT_DTYPE;
}

function getCacheDir() {
  const configured = String(process.env.AI_MODEL_CACHE_DIR || ".cache/transformers").trim();
  if (!configured) return path.resolve(__dirname, "..", "..", ".cache", "transformers");
  return path.isAbsolute(configured)
    ? configured
    : path.resolve(__dirname, "..", "..", configured);
}

function getMaxConcurrency() {
  const value = Number.parseInt(process.env.AI_MAX_CONCURRENCY, 10);
  return Number.isFinite(value) && value > 0 ? Math.min(value, 8) : 2;
}

function allowRemoteModels() {
  const raw = String(process.env.AI_ALLOW_MODEL_DOWNLOAD || "true").trim().toLowerCase();
  return raw !== "false" && raw !== "0" && raw !== "no";
}

function getSimilarityThreshold() {
  const value = Number.parseFloat(process.env.AI_SIMILARITY_THRESHOLD);
  return Number.isFinite(value) && value > 0 && value < 1 ? value : 0.32;
}

function getSimilarityMargin() {
  const value = Number.parseFloat(process.env.AI_SIMILARITY_MARGIN);
  return Number.isFinite(value) && value > 0 && value < 1 ? value : 0.03;
}

function normalizeText(text) {
  return String(text || "").trim().replace(/\s+/g, " ").toLowerCase();
}

function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function setBoundedCache(map, key, value, maxSize) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > maxSize) {
    map.delete(map.keys().next().value);
  }
}

function acquireSlot() {
  if (activeInference < getMaxConcurrency()) {
    activeInference += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => queue.push(resolve));
}

function releaseSlot() {
  const next = queue.shift();
  if (next) {
    next();
    return;
  }
  activeInference = Math.max(0, activeInference - 1);
}

async function withInferenceSlot(task) {
  await acquireSlot();
  try {
    return await task();
  } finally {
    releaseSlot();
  }
}

function rowsFromTensor(output) {
  if (output && typeof output.tolist === "function") {
    const rows = output.tolist();
    if (Array.isArray(rows) && Array.isArray(rows[0])) return rows;
    if (Array.isArray(rows)) return [rows];
  }
  const data = output && output.data ? Array.from(output.data) : [];
  const dims = output && Array.isArray(output.dims) ? output.dims : [];
  const width = dims.length > 0 ? dims[dims.length - 1] : 384;
  const rows = [];
  for (let offset = 0; offset < data.length; offset += width) {
    rows.push(data.slice(offset, offset + width));
  }
  return rows;
}

async function runBatch(extractor, texts) {
  const output = await extractor(texts, { pooling: "mean", normalize: true });
  return rowsFromTensor(output);
}

async function loadTransformers() {
  if (!transformersModule) {
    transformersModule = require("@huggingface/transformers");
  }
  const { env } = transformersModule;
  env.cacheDir = getCacheDir();
  env.allowRemoteModels = allowRemoteModels();
  env.allowLocalModels = true;
  env.useBrowserCache = false;
  return transformersModule;
}

function measureCacheDirectory() {
  const root = getCacheDir();
  let bytes = 0;
  let files = 0;
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        files += 1;
        bytes += fs.statSync(full).size;
      }
    }
  }
  state.modelSizeBytes = bytes;
  state.modelFileCount = files;
}

async function precomputeCategoryEmbeddings(extractor) {
  const categories = Object.keys(CATEGORY_EXAMPLES);
  const entries = [];
  for (const category of categories) {
    for (const description of CATEGORY_EXAMPLES[category]) {
      entries.push({ category, description });
    }
  }

  const vectors = [];
  const chunkSize = 32;
  for (let offset = 0; offset < entries.length; offset += chunkSize) {
    const chunk = entries.slice(offset, offset + chunkSize);
    const rows = await runBatch(extractor, chunk.map((entry) => entry.description));
    vectors.push(...rows);
  }

  const byCategory = new Map(categories.map((category) => [category, []]));
  entries.forEach((entry, index) => {
    const vector = vectors[index];
    if (Array.isArray(vector) && vector.length > 0) {
      byCategory.get(entry.category).push(vector);
    }
  });
  state.categoryEmbeddings = byCategory;
}

async function loadModel() {
  if (state.status === "ready" && state.extractor) return state.extractor;
  if (state.loadPromise) return state.loadPromise;

  state.loadPromise = (async () => {
    state.status = "loading";
    state.error = null;
    const startedAt = Date.now();

    try {
      const { pipeline } = await loadTransformers();
      const extractor = await pipeline("feature-extraction", getModelId(), {
        dtype: getDtype(),
        device: "cpu",
      });
      await precomputeCategoryEmbeddings(extractor);
      measureCacheDirectory();

      state.extractor = extractor;
      state.status = "ready";
      state.warmupMs = Date.now() - startedAt;
      state.loadedAt = new Date().toISOString();
      return extractor;
    } catch (error) {
      state.status = "error";
      state.error = error instanceof Error ? error.message : String(error);
      state.loadPromise = null;
      throw error;
    }
  })();

  return state.loadPromise;
}

async function embedTexts(texts) {
  const extractor = await loadModel();
  const normalized = texts.map(normalizeText);
  if (normalized.some((text) => !text)) {
    throw new Error("Cannot embed an empty description.");
  }

  const missing = [...new Set(normalized.filter((text) => !embeddingCache.has(text)))];
  for (let offset = 0; offset < missing.length; offset += 16) {
    const chunk = missing.slice(offset, offset + 16);
    const rows = await withInferenceSlot(() => runBatch(extractor, chunk));
    chunk.forEach((text, index) => {
      const vector = rows[index];
      if (!Array.isArray(vector) || vector.length === 0) {
        throw new Error("The embedding model returned an invalid vector.");
      }
      setBoundedCache(embeddingCache, text, vector, EMBEDDING_CACHE_MAX);
    });
  }

  return normalized.map((text) => embeddingCache.get(text));
}

function aggregateBaseScore(similarities) {
  const sorted = [...similarities].sort((a, b) => b - a);
  const count = Math.min(3, sorted.length);
  let sum = 0;
  for (let i = 0; i < count; i += 1) sum += sorted[i];
  return count > 0 ? sum / count : 0;
}

async function predict(description, { userExamples = [] } = {}) {
  const startedAt = Date.now();
  await loadModel();
  const [vector] = await embedTexts([description]);
  const baseScores = new Map();

  for (const [category, vectors] of state.categoryEmbeddings.entries()) {
    baseScores.set(category, aggregateBaseScore(vectors.map((item) => cosineSimilarity(vector, item))));
  }

  const personalScores = new Map();
  for (const example of userExamples) {
    if (!example || typeof example.category !== "string" || !Array.isArray(example.embedding)) {
      continue;
    }
    const score = cosineSimilarity(vector, example.embedding);
    const current = personalScores.get(example.category) || 0;
    if (score > current) personalScores.set(example.category, score);
  }

  const combined = [];
  for (const [category, baseScore] of baseScores.entries()) {
    const personalScore = personalScores.get(category);
    const score = personalScore
      ? Math.max(baseScore, personalScore + PERSONAL_EXAMPLE_BOOST)
      : baseScore;
    combined.push({ category, score });
  }
  for (const [category, personalScore] of personalScores.entries()) {
    if (!baseScores.has(category)) {
      combined.push({ category, score: personalScore + PERSONAL_EXAMPLE_BOOST });
    }
  }

  combined.sort((a, b) => b.score - a.score);
  const top = combined[0];
  const second = combined[1] || { category: "Other", score: 0 };
  const margin = top.score - second.score;
  const threshold = getSimilarityThreshold();
  const requiredMargin = getSimilarityMargin();

  let category = top.category;
  let uncertain = false;
  let reason = null;

  if (top.score < threshold) {
    category = "Other";
    uncertain = true;
    reason = "low_similarity";
  } else if (margin < requiredMargin) {
    uncertain = true;
    reason = "ambiguous_category";
  }

  state.inferenceCount += 1;
  state.lastLatencyMs = Date.now() - startedAt;

  return {
    category,
    uncertain,
    reason,
    topScore: top.score,
    margin,
    latencyMs: Date.now() - startedAt,
  };
}

async function warmup() {
  const startedAt = Date.now();
  await loadModel();
  return {
    status: state.status,
    warmupMs: state.warmupMs,
    totalMs: Date.now() - startedAt,
    modelSizeBytes: state.modelSizeBytes,
    modelFileCount: state.modelFileCount,
  };
}

function getStatus() {
  const available = state.status === "ready";
  return {
    provider: "minilm",
    model: getModelId(),
    dtype: getDtype(),
    device: "cpu",
    available,
    state: state.status,
    warmingUp: state.status === "loading",
    reason: state.status === "error" ? "model_load_failed" : null,
    warmupMs: state.warmupMs,
    lastLatencyMs: state.lastLatencyMs,
    inferenceCount: state.inferenceCount,
    dimensions: 384,
    modelSizeBytes: state.modelSizeBytes,
    modelFileCount: state.modelFileCount,
    cacheEntries: embeddingCache.size,
    categories: Object.keys(CATEGORY_EXAMPLES).length,
    offlineReady: state.status === "ready" && !allowRemoteModels(),
    allowRemoteModels: allowRemoteModels(),
    loadedAt: state.loadedAt,
  };
}

function clearEmbeddingCache() {
  embeddingCache.clear();
}

module.exports = {
  MODEL_ID: DEFAULT_MODEL,
  warmup,
  predict,
  embedTexts,
  getStatus,
  getCacheDir,
  getModelId,
  getDtype,
  clearEmbeddingCache,
  cosineSimilarity,
  normalizeText,
  __state: state,
};
