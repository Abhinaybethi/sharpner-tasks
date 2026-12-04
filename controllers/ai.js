"use strict";

const aiService = require("../services/ai/aiService");

async function categorize(request, response) {
  const description = request.body && request.body.description;

  try {
    const result = await aiService.categorizeExpense(description, {
      userId: request.user && request.user.id,
    });
    const body = { category: result.category, source: result.source };

    if (result.cached) body.cached = true;
    if (result.reason) body.reason = result.reason;
    if (result.uncertain) body.uncertain = true;
    if (result.model && result.source === "ai") body.model = result.model;
    if (typeof result.latencyMs === "number") body.latencyMs = result.latencyMs;

    return response.status(200).json(body);
  } catch (error) {
    if (error.statusCode === 400) {
      return response.status(400).json({ message: error.message });
    }
    return response.status(500).json({ message: "Unable to categorize expense right now." });
  }
}

async function parseExpense(request, response) {
  const text = request.body && (request.body.text || request.body.description);

  try {
    const result = await aiService.parseExpenseText(text, {
      userId: request.user && request.user.id,
    });
    const body = {
      amount: result.amount,
      description: result.description,
      category: result.category,
      source: result.source,
      amountMissing: Boolean(result.amountMissing),
    };

    if (result.reason) body.reason = result.reason;
    if (result.amountAmbiguous) body.amountAmbiguous = true;
    if (result.categoryUncertain) body.categoryUncertain = true;
    if (result.model && result.source === "ai") body.model = result.model;
    if (typeof result.latencyMs === "number") body.latencyMs = result.latencyMs;

    return response.status(200).json(body);
  } catch (error) {
    if (error.statusCode === 400) {
      return response.status(400).json({ message: error.message });
    }
    return response.status(500).json({ message: "Unable to parse expense right now." });
  }
}

async function recordCorrection(request, response) {
  const description = request.body && request.body.description;
  const category = request.body && request.body.category;

  try {
    const result = await aiService.recordCorrection(
      request.user.id,
      description,
      category
    );
    return response.status(200).json(result);
  } catch (error) {
    if (error.statusCode === 400) {
      return response.status(400).json({ message: error.message });
    }
    if (error.statusCode === 503) {
      return response.status(503).json({ message: "AI personalization is unavailable." });
    }
    return response.status(500).json({ message: "Unable to save the category correction." });
  }
}

async function insights(request, response) {
  try {
    const result = await aiService.generateInsights(request.user.id);
    return response.status(200).json(result);
  } catch (error) {
    return response.status(500).json({ message: "Unable to generate insights right now." });
  }
}

async function status(request, response) {
  try {
    return response.status(200).json(await aiService.getStatus());
  } catch {
    return response.status(200).json({
      enabled: false,
      provider: "minilm",
      model: "Xenova/all-MiniLM-L6-v2",
      available: false,
      fallbackAvailable: true,
      state: "error",
      reason: "status_unavailable",
    });
  }
}

module.exports = { categorize, parseExpense, recordCorrection, insights, status };
