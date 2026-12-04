"use strict";

const { sequelize } = require("../../config/database");
const minilmProvider = require("./minilmProvider");
const fallbackProvider = require("./fallbackProvider");
const { parseExpenseText: parseAmountText } = require("./amountParser");
const { saveCorrection, loadCorrections } = require("./correctionStore");
const {
  ALLOWED_CATEGORIES: ALLOWED_CATEGORY_LIST,
  MAX_DESCRIPTION_LENGTH,
  validateDescription,
  validateCategory,
} = require("../../utils/expenseValidation");

const ALLOWED_CATEGORIES = new Set(ALLOWED_CATEGORY_LIST);
const CATEGORY_CACHE_MAX = 500;
const INSIGHTS_CACHE_TTL_MS = 60 * 1000;
const INSIGHTS_CACHE_MAX = 100;
const PERSONAL_CACHE_TTL_MS = 5 * 60 * 1000;
const PERSONAL_CACHE_MAX = 200;

const categoryCache = new Map(); // `${userId||0}:${normalizedDescription}` -> { expiresAt, value }
const insightsCache = new Map(); // userId -> { expiresAt, payload }
const personalCache = new Map(); // userId -> { expiresAt, examples }

function isAiEnabled() {
  const raw = String(process.env.AI_ENABLED || "true").trim().toLowerCase();
  return raw !== "false" && raw !== "0" && raw !== "no";
}

function getProviderName() {
  return String(process.env.AI_PROVIDER || "minilm").trim().toLowerCase() || "minilm";
}

function isEmbeddedProvider() {
  return ["minilm", "embedded", "local"].includes(getProviderName());
}

function getModelName() {
  return minilmProvider.getModelId();
}

function normalizeDescription(description) {
  return String(description || "").trim().replace(/\s+/g, " ").toLowerCase();
}

function setBoundedCache(map, key, value, maxSize) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > maxSize) {
    map.delete(map.keys().next().value);
  }
}

function categoryCacheKey(description, userId) {
  return `${userId || 0}:${normalizeDescription(description)}`;
}

function getCachedCategory(description, userId) {
  const key = categoryCacheKey(description, userId);
  const cached = categoryCache.get(key);
  if (!cached) return null;
  if (cached.expiresAt <= Date.now()) {
    categoryCache.delete(key);
    return null;
  }
  categoryCache.delete(key);
  categoryCache.set(key, cached);
  return { ...cached.value, cached: true };
}

function cacheCategory(description, userId, value) {
  const key = categoryCacheKey(description, userId);
  if (!key.endsWith(":")) {
    setBoundedCache(
      categoryCache,
      key,
      { expiresAt: Date.now() + 10 * 60 * 1000, value },
      CATEGORY_CACHE_MAX
    );
  }
}

function clearUserCategoryCache(userId) {
  const prefix = `${userId || 0}:`;
  for (const key of [...categoryCache.keys()]) {
    if (key.startsWith(prefix)) categoryCache.delete(key);
  }
}

function invalidateInsightsForUser(userId) {
  insightsCache.delete(Number(userId));
}

function clearAiCaches() {
  categoryCache.clear();
  insightsCache.clear();
  personalCache.clear();
  minilmProvider.clearEmbeddingCache();
}

function validateCategoryValue(category) {
  return typeof category === "string" && ALLOWED_CATEGORIES.has(category);
}

function sanitizeDescription(description) {
  if (typeof description !== "string") return "";
  return description.trim().replace(/\s+/g, " ").slice(0, MAX_DESCRIPTION_LENGTH);
}

function fallbackCategory(description, reason, extra = {}) {
  return {
    ...fallbackProvider.categorize(description),
    ...(reason ? { reason } : {}),
    ...extra,
  };
}

async function getPersonalExamples(userId) {
  if (!userId) return [];
  const numericUserId = Number(userId);
  const cached = personalCache.get(numericUserId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.examples;
  }

  let examples = [];
  try {
    examples = await loadCorrections(numericUserId);
  } catch {
    // Personalization is optional. A store failure must not break categorization.
    examples = [];
  }
  setBoundedCache(
    personalCache,
    numericUserId,
    { expiresAt: Date.now() + PERSONAL_CACHE_TTL_MS, examples },
    PERSONAL_CACHE_MAX
  );
  return examples;
}

async function categorizeExpense(description, options = {}) {
  const cleanDescription = sanitizeDescription(description);
  const descriptionError = validateDescription(cleanDescription);
  if (descriptionError) {
    const error = new Error(descriptionError);
    error.statusCode = 400;
    throw error;
  }

  const userId = options.userId ? Number(options.userId) : null;
  const cached = getCachedCategory(cleanDescription, userId);
  if (cached) return cached;

  if (!isAiEnabled() || !isEmbeddedProvider()) {
    const fallback = fallbackCategory(cleanDescription);
    cacheCategory(cleanDescription, userId, fallback);
    return fallback;
  }

  const startedAt = Date.now();
  try {
    const userExamples = await getPersonalExamples(userId);
    const prediction = await minilmProvider.predict(cleanDescription, { userExamples });

    if (!validateCategoryValue(prediction.category)) {
      const fallback = fallbackCategory(cleanDescription, "invalid_ai_category");
      cacheCategory(cleanDescription, userId, fallback);
      return fallback;
    }

    const response = {
      category: prediction.category,
      source: "ai",
      model: getModelName(),
      latencyMs: prediction.latencyMs,
      uncertain: prediction.uncertain === true,
      reason: prediction.reason || undefined,
      totalLatencyMs: Date.now() - startedAt,
    };
    cacheCategory(cleanDescription, userId, {
      category: response.category,
      source: response.source,
      model: response.model,
      uncertain: response.uncertain,
      reason: response.reason,
    });
    return response;
  } catch {
    const fallback = fallbackCategory(cleanDescription, "model_unavailable", {
      aiError: true,
    });
    cacheCategory(cleanDescription, userId, {
      category: fallback.category,
      source: fallback.source,
      reason: fallback.reason,
      aiError: true,
    });
    return fallback;
  }
}

async function parseExpenseText(text, options = {}) {
  const cleanText = sanitizeDescription(text);
  if (!cleanText) {
    const error = new Error("Description is required.");
    error.statusCode = 400;
    throw error;
  }

  const startedAt = Date.now();
  const parsed = parseAmountText(cleanText);
  let description = sanitizeDescription(parsed.description || cleanText);
  if (validateDescription(description)) description = cleanText;

  const categoryResult = await categorizeExpense(description, options);
  const amountReason = parsed.amountMissing ? parsed.reason : categoryResult.reason;

  return {
    amount: parsed.amount,
    description,
    category: categoryResult.category,
    source: categoryResult.source,
    model: categoryResult.source === "ai" ? categoryResult.model : undefined,
    latencyMs: Date.now() - startedAt,
    amountMissing: parsed.amountMissing,
    reason: amountReason || undefined,
    amountAmbiguous: parsed.ambiguous === true,
    categoryUncertain: categoryResult.uncertain === true,
  };
}

async function recordCorrection(userId, description, category) {
  const cleanDescription = sanitizeDescription(description);
  const descriptionError = validateDescription(cleanDescription);
  if (descriptionError) {
    const error = new Error(descriptionError);
    error.statusCode = 400;
    throw error;
  }

  const categoryError = validateCategory(category);
  if (categoryError) {
    const error = new Error(categoryError);
    error.statusCode = 400;
    throw error;
  }

  if (!isAiEnabled() || !isEmbeddedProvider()) {
    const error = new Error("AI is disabled.");
    error.statusCode = 503;
    throw error;
  }

  const [embedding] = await minilmProvider.embedTexts([cleanDescription]);
  await saveCorrection({
    userId: Number(userId),
    description: cleanDescription,
    category,
    embedding,
  });

  personalCache.delete(Number(userId));
  clearUserCategoryCache(userId);
  return { recorded: true };
}

function toNumber(value) {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
}

function round2(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function monthKey(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

function detectAnomalies(rows, stats) {
  const count = Number(stats.transactionCount || 0);
  const average = toNumber(stats.averageAmount);
  const stddev = toNumber(stats.stddevAmount);
  if (count < 4 || average <= 0 || stddev <= 0) return [];

  const threshold = average + 2 * stddev;
  return rows
    .map((row) => {
      const amount = round2(toNumber(row.amount));
      return {
        id: row.id,
        amount,
        description: row.description,
        category: row.category,
        date: row.createdAt,
        zScore: round2((amount - average) / stddev),
      };
    })
    .filter((row) => row.amount >= threshold && row.amount >= average * 1.5)
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 3);
}

function detectRecurring(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = `${normalizeDescription(row.description)}|${row.category}`;
    if (!normalizeDescription(row.description)) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }

  const recurring = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const months = new Set(group.map((row) => monthKey(row.createdAt)));
    if (months.size < 2) continue;

    const amounts = group.map((row) => round2(toNumber(row.amount))).sort((a, b) => a - b);
    const medianAmount = round2(median(amounts));
    const maxAmount = amounts[amounts.length - 1];
    const minAmount = amounts[0];
    const tolerance = Math.max(10, medianAmount * 0.25);
    if (maxAmount - minAmount > tolerance) continue;

    const dates = group
      .map((row) => (row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt)))
      .filter((date) => !Number.isNaN(date.getTime()))
      .sort((a, b) => a - b);
    if (dates.length < 2) continue;

    const gaps = [];
    for (let i = 1; i < dates.length; i += 1) {
      gaps.push((dates[i].getTime() - dates[i - 1].getTime()) / (24 * 60 * 60 * 1000));
    }
    const averageGapDays = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
    let cadence = null;
    if (averageGapDays >= 18 && averageGapDays <= 45) cadence = "monthly";
    else if (averageGapDays >= 70 && averageGapDays <= 110) cadence = "quarterly";
    if (!cadence) continue;

    const description = group[0].description;
    const isSubscription =
      ["Entertainment", "Utilities", "Education", "Healthcare"].includes(group[0].category) ||
      /subscription|premium|membership|plan|recharge|bill|pass/i.test(description);

    recurring.push({
      description,
      category: group[0].category,
      averageAmount: round2(amounts.reduce((sum, amount) => sum + amount, 0) / amounts.length),
      occurrences: group.length,
      months: months.size,
      averageGapDays: round2(averageGapDays),
      cadence,
      isSubscription,
    });
  }

  return recurring
    .sort((a, b) => {
      if (a.isSubscription !== b.isSubscription) return a.isSubscription ? -1 : 1;
      if (b.occurrences !== a.occurrences) return b.occurrences - a.occurrences;
      return b.averageAmount - a.averageAmount;
    })
    .slice(0, 5);
}

async function getDeterministicMetrics(userId) {
  const [totals] = await sequelize.query(
    `SELECT
      CAST(COALESCE(SUM(amount), 0) AS DECIMAL(18,2)) AS totalExpenses,
      COUNT(*) AS transactionCount,
      CAST(COALESCE(AVG(amount), 0) AS DECIMAL(18,2)) AS averageAmount,
      CAST(COALESCE(STDDEV_POP(amount), 0) AS DECIMAL(18,2)) AS stddevAmount,
      CAST(COALESCE(MAX(amount), 0) AS DECIMAL(18,2)) AS largestAmount,
      CAST(COALESCE(SUM(CASE WHEN YEAR(created_at) = YEAR(CURRENT_DATE()) AND MONTH(created_at) = MONTH(CURRENT_DATE()) THEN amount ELSE 0 END), 0) AS DECIMAL(18,2)) AS currentMonthExpenses,
      CAST(COALESCE(SUM(CASE WHEN YEAR(created_at) = YEAR(DATE_SUB(CURRENT_DATE(), INTERVAL 1 MONTH)) AND MONTH(created_at) = MONTH(DATE_SUB(CURRENT_DATE(), INTERVAL 1 MONTH)) THEN amount ELSE 0 END), 0) AS DECIMAL(18,2)) AS previousMonthExpenses
    FROM expenses
    WHERE user_id = :userId`,
    { replacements: { userId }, type: sequelize.QueryTypes.SELECT }
  );

  const categoryRows = await sequelize.query(
    `SELECT category, CAST(COALESCE(SUM(amount), 0) AS DECIMAL(18,2)) AS total
     FROM expenses
     WHERE user_id = :userId
     GROUP BY category
     ORDER BY total DESC, category ASC`,
    { replacements: { userId }, type: sequelize.QueryTypes.SELECT }
  );

  const expenseRows = await sequelize.query(
    `SELECT id, amount, description, category, created_at AS createdAt
     FROM expenses
     WHERE user_id = :userId
     ORDER BY created_at ASC, id ASC`,
    { replacements: { userId }, type: sequelize.QueryTypes.SELECT }
  );

  const totalExpenses = round2(toNumber(totals.totalExpenses));
  const currentMonthExpenses = round2(toNumber(totals.currentMonthExpenses));
  const previousMonthExpenses = round2(toNumber(totals.previousMonthExpenses));
  const transactionCount = Number(totals.transactionCount || 0);
  const averageAmount = round2(toNumber(totals.averageAmount));
  const largestAmount = round2(toNumber(totals.largestAmount));

  let percentageChange = null;
  if (previousMonthExpenses > 0) {
    percentageChange = round2(((currentMonthExpenses - previousMonthExpenses) / previousMonthExpenses) * 100);
  }

  const categoryBreakdown = categoryRows.map((row) => ({
    category: row.category,
    amount: round2(toNumber(row.total)),
  }));

  const highestCategory = categoryBreakdown.length > 0 ? categoryBreakdown[0] : null;
  const anomalies = detectAnomalies(expenseRows, {
    transactionCount,
    averageAmount,
    stddevAmount: totals.stddevAmount,
  });
  const recurring = detectRecurring(expenseRows);

  return {
    totalExpenses,
    categoryBreakdown,
    highestCategory,
    currentMonthExpenses,
    previousMonthExpenses,
    percentageChange,
    transactionCount,
    averageAmount,
    largestAmount,
    anomalies,
    recurring,
  };
}

function formatInr(value) {
  return `₹${round2(toNumber(value)).toFixed(2)}`;
}

function buildInsightText(metrics, anomalies, recurring) {
  if (metrics.transactionCount === 0) {
    return {
      summary: "There is not enough expense data yet to generate spending insights.",
      suggestions: ["Add a few expenses to start tracking spending patterns."],
    };
  }

  const top = metrics.highestCategory;
  const subscriptions = recurring.filter((item) => item.isSubscription);
  const changeText =
    metrics.percentageChange === null
      ? "There is no previous-month comparison available."
      : metrics.percentageChange > 0
        ? `Spending is up ${metrics.percentageChange}% compared with last month.`
        : metrics.percentageChange < 0
          ? `Spending is down ${Math.abs(metrics.percentageChange)}% compared with last month.`
          : "Spending is unchanged compared with last month.";

  const anomalyText =
    anomalies.length > 0
      ? ` ${anomalies.length} unusually large expense${anomalies.length === 1 ? "" : "s"} stood out statistically.`
      : "";
  const recurringText =
    subscriptions.length > 0
      ? ` ${subscriptions.length} possible recurring subscription${subscriptions.length === 1 ? "" : "s"} detected.`
      : "";

  const summary =
    `You have ${metrics.transactionCount} transactions totaling ${formatInr(metrics.totalExpenses)}. ` +
    `${top ? `${top.category} is your highest spending category at ${formatInr(top.amount)}.` : ""} ` +
    `${changeText}${anomalyText}${recurringText}`.trim();

  const suggestions = [];
  if (top && metrics.totalExpenses > 0) {
    const share = round2((top.amount / metrics.totalExpenses) * 100);
    suggestions.push(
      `${top.category} is ${share}% of your spending (${formatInr(top.amount)}); set a monthly limit for it.`
    );
  }
  if (anomalies.length > 0) {
    const largest = anomalies[0];
    suggestions.push(
      `Review the unusually large ${formatInr(largest.amount)} expense for "${largest.description}" and confirm it was planned.`
    );
  }
  if (subscriptions.length > 0) {
    const total = subscriptions.reduce((sum, item) => sum + item.averageAmount, 0);
    suggestions.push(
      `${subscriptions.length} recurring subscription${subscriptions.length === 1 ? "" : "s"} cost about ${formatInr(total)} per cycle; cancel any you no longer use.`
    );
  }
  if (metrics.percentageChange !== null && metrics.percentageChange > 0) {
    suggestions.push("Compare this month's largest categories with last month and cut one non-essential expense.");
  }
  suggestions.push("Track expenses consistently so future insights stay accurate.");

  return { summary, suggestions: suggestions.slice(0, 3) };
}

async function generateInsights(userId) {
  const cached = insightsCache.get(Number(userId));
  if (cached && cached.expiresAt > Date.now()) {
    return { ...cached.payload, cached: true };
  }

  const startedAt = Date.now();
  const analysis = await getDeterministicMetrics(userId);
  const { anomalies, recurring, ...metrics } = analysis;
  const text = buildInsightText(metrics, anomalies, recurring);

  const payload = {
    metrics,
    anomalies,
    recurring,
    possibleSubscriptions: recurring.filter((item) => item.isSubscription),
    ...text,
    source: "deterministic",
    latencyMs: Date.now() - startedAt,
    generatedAt: new Date().toISOString(),
  };
  setBoundedCache(
    insightsCache,
    Number(userId),
    { expiresAt: Date.now() + INSIGHTS_CACHE_TTL_MS, payload },
    INSIGHTS_CACHE_MAX
  );
  return payload;
}

async function warmup() {
  return minilmProvider.warmup();
}

function getStatus() {
  const enabled = isAiEnabled();
  const provider = getProviderName();
  const embedded = isEmbeddedProvider();
  const providerStatus = minilmProvider.getStatus();
  const available = enabled && embedded && providerStatus.available;

  return {
    enabled,
    provider,
    model: getModelName(),
    available,
    fallbackAvailable: true,
    reason: !enabled
      ? "disabled"
      : !embedded
        ? "unsupported_provider"
        : providerStatus.reason,
    state: !enabled ? "disabled" : providerStatus.state,
    warmingUp: enabled && embedded && providerStatus.warmingUp,
    dtype: providerStatus.dtype,
    device: providerStatus.device,
    dimensions: providerStatus.dimensions,
    warmupMs: providerStatus.warmupMs,
    lastLatencyMs: providerStatus.lastLatencyMs,
    inferenceCount: providerStatus.inferenceCount,
    modelSizeBytes: providerStatus.modelSizeBytes,
    modelFileCount: providerStatus.modelFileCount,
    cacheEntries: providerStatus.cacheEntries,
    categories: providerStatus.categories,
    offlineReady: providerStatus.offlineReady,
    allowRemoteModels: providerStatus.allowRemoteModels,
    loadedAt: providerStatus.loadedAt,
  };
}

module.exports = {
  ALLOWED_CATEGORIES: ALLOWED_CATEGORY_LIST,
  categorizeExpense,
  parseExpenseText,
  generateInsights,
  getStatus,
  warmup,
  recordCorrection,
  invalidateInsightsForUser,
  clearAiCaches,
  getDeterministicMetrics,
  validateCategoryValue,
  normalizeDescription,
};
