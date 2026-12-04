"use strict";

require("dotenv").config();

if (process.argv.includes("--offline")) {
  process.env.AI_ALLOW_MODEL_DOWNLOAD = "false";
}

const fs = require("node:fs");
const path = require("node:path");
const minilmProvider = require("../services/ai/minilmProvider");

function directorySize(directory) {
  let bytes = 0;
  let files = 0;
  const stack = [directory];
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
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) {
        files += 1;
        bytes += fs.statSync(full).size;
      }
    }
  }
  return { bytes, files };
}

async function main() {
  const before = process.memoryUsage();
  const cache = directorySize(minilmProvider.getCacheDir());
  const startedAt = Date.now();
  const result = await minilmProvider.warmup();
  const loadMs = Date.now() - startedAt;

  const samples = [];
  for (let i = 0; i < 5; i += 1) {
    const sampleStart = Date.now();
    await minilmProvider.predict("Lunch at Dominos with friends");
    samples.push(Date.now() - sampleStart);
  }

  const after = process.memoryUsage();
  const finalCache = directorySize(minilmProvider.getCacheDir());
  const status = minilmProvider.getStatus();

  console.log(JSON.stringify({
    model: status.model,
    dtype: status.dtype,
    provider: status.provider,
    status: status.state,
    modelCacheBytes: finalCache.bytes,
    modelCacheMiB: Number((finalCache.bytes / 1024 / 1024).toFixed(2)),
    modelCacheFiles: finalCache.files,
    cacheBeforeBytes: cache.bytes,
    loadMs,
    reportedWarmupMs: result.warmupMs,
    warmLatencyMs: {
      samples,
      min: Math.min(...samples),
      average: Math.round(samples.reduce((sum, value) => sum + value, 0) / samples.length),
      max: Math.max(...samples),
    },
    rssBeforeMiB: Number((before.rss / 1024 / 1024).toFixed(1)),
    rssAfterMiB: Number((after.rss / 1024 / 1024).toFixed(1)),
    rssDeltaMiB: Number(((after.rss - before.rss) / 1024 / 1024).toFixed(1)),
    externalMiB: Number((after.external / 1024 / 1024).toFixed(1)),
    offlineReady: status.offlineReady,
    allowRemoteModels: status.allowRemoteModels,
    cacheEntries: status.cacheEntries,
    inferenceCount: status.inferenceCount,
  }, null, 2));
}

void (async () => {
  try {
    await main();
  } catch (error) {
    console.error("AI setup failed:", error.message);
    process.exit(1);
  }
})();
