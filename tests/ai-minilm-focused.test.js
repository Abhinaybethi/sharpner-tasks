"use strict";

const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

// Force the exact offline/cached-model conditions the live app uses.
process.env.AI_ENABLED = "true";
process.env.AI_PROVIDER = "minilm";
process.env.AI_ALLOW_MODEL_DOWNLOAD = "false";
process.env.HF_HUB_OFFLINE = "1";
process.env.TRANSFORMERS_OFFLINE = "1";

const minilmProvider = require("../services/ai/minilmProvider");
const aiService = require("../services/ai/aiService");

let warmupResult;

before(async () => {
  warmupResult = await minilmProvider.warmup();
});

test("1. MiniLM initializes successfully using cached model files", () => {
  const status = minilmProvider.getStatus();

  assert.equal(status.provider, "minilm");
  assert.equal(status.state, "ready");
  assert.equal(status.available, true);
  assert.equal(status.device, "cpu");
  assert.equal(status.dtype, "q8");
  assert.equal(status.allowRemoteModels, false);
  assert.match(status.model, /MiniLM/i);

  // The cache must actually contain the quantized weights, not just metadata.
  assert.ok(status.modelSizeBytes > 20 * 1024 * 1024, "cached weights should be >20 MB");
  assert.ok(status.modelFileCount >= 4, "all four cached files should be present");
  assert.equal(typeof warmupResult.warmupMs, "number");
  assert.ok(warmupResult.warmupMs >= 0);
});

test("2. Real inference categorizes Lunch at Domino's as Food from primary AI", async () => {
  const result = await aiService.categorizeExpense("Lunch at Domino's");

  assert.equal(result.category, "Food");
  assert.equal(result.source, "ai");
  assert.match(result.model, /MiniLM/i);
  assert.equal(result.uncertain, false);
  assert.equal(typeof result.latencyMs, "number");
  assert.ok(result.latencyMs >= 0);
  assert.ok(minilmProvider.getStatus().inferenceCount >= 1);
});
