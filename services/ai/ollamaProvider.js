"use strict";

const DEFAULT_TIMEOUT_MS = 15000;

function getConfig() {
  return {
    baseUrl: String(process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434").replace(/\/$/, ""),
    model: String(process.env.OLLAMA_MODEL || "qwen3.5:4b").trim() || "qwen3.5:4b",
    timeoutMs: Number.parseInt(process.env.AI_TIMEOUT_MS, 10) > 0
      ? Number.parseInt(process.env.AI_TIMEOUT_MS, 10)
      : DEFAULT_TIMEOUT_MS,
  };
}

async function generateJson({ systemPrompt, userPrompt, timeoutMs }) {
  const { baseUrl, model, timeoutMs: configuredTimeout } = getConfig();
  const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : configuredTimeout;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const startedAt = Date.now();

  try {
    const response = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        stream: false,
        think: false,
        format: "json",
        options: {
          temperature: 0,
          top_p: 0.1,
        },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      }),
      signal: controller.signal,
    });

    const latencyMs = Date.now() - startedAt;

    if (!response.ok) {
      const error = new Error(`Ollama request failed with status ${response.status}.`);
      error.statusCode = response.status;
      error.latencyMs = latencyMs;
      throw error;
    }

    const data = await response.json();
    const content =
      data &&
      data.message &&
      typeof data.message.content === "string"
        ? data.message.content.trim()
        : "";

    if (!content) {
      const error = new Error("Ollama returned an empty response.");
      error.latencyMs = latencyMs;
      throw error;
    }

    return { content, latencyMs, model, provider: "ollama" };
  } catch (error) {
    if (error.name === "AbortError") {
      const timeoutError = new Error("Ollama request timed out.");
      timeoutError.code = "AI_TIMEOUT";
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function checkAvailability() {
  const { baseUrl, model, timeoutMs } = getConfig();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(timeoutMs, 5000));
  try {
    const response = await fetch(`${baseUrl}/api/tags`, {
      method: "GET",
      signal: controller.signal,
    });
    if (!response.ok) {
      return { available: false, provider: "ollama", model, reason: `status_${response.status}` };
    }
    const data = await response.json();
    const models = Array.isArray(data.models) ? data.models : [];
    const modelFound = models.some((entry) => {
      const name = String(entry.name || "").toLowerCase();
      const target = model.toLowerCase();
      return name === target || name === `${target}:latest` || name.startsWith(`${target}:`);
    });
    return {
      available: modelFound,
      provider: "ollama",
      model,
      reason: modelFound ? null : "model_not_found",
    };
  } catch {
    return { available: false, provider: "ollama", model, reason: "unreachable" };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { generateJson, checkAvailability, getConfig };
