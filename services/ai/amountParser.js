"use strict";

const MAX_SAFE_AMOUNT = 9999999999.99;
const CURRENCY_PREFIX = /(?:₹|rs\.?|inr|rupees?|rupaye?|rupaiya)\s*$/i;
const CURRENCY_SUFFIX = /^\s*(?:\/-|rupees?|rupaye?|rupaiya|rs\.?|inr)/i;
const MULTIPLIER_VALUES = {
  k: 1000,
  thousand: 1000,
  lakh: 100000,
  lac: 100000,
  cr: 10000000,
  crore: 10000000,
};

function parseNumberToken(token) {
  const cleaned = String(token || "").replace(/,/g, "");
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

function formatAmount(value) {
  const rounded = Math.round((value + Number.EPSILON) * 100) / 100;
  if (!Number.isFinite(rounded) || rounded <= 0 || rounded > MAX_SAFE_AMOUNT) {
    return null;
  }
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

function cleanDescription(text, spans) {
  let result = String(text || "");
  // Remove the amount spans from the end so earlier indexes stay valid.
  for (const span of [...spans].sort((a, b) => b.start - a.start)) {
    result = `${result.slice(0, span.start)} ${result.slice(span.end)}`;
  }

  result = result
    .replace(/[₹]/g, " ")
    .replace(/\b(?:rs\.?|inr|rupees?|rupaye?|rupaiya)\b/gi, " ")
    .replace(/\/-/g, " ")
    .replace(/\b(?:approx(?:imately)?|around|about|only|just)\b/gi, " ")
    .replace(/\b(?:for|on|at|of)\s+((?:from|to|in|with)\b)/gi, "$1")
    .replace(/^\s*(?:i\s+)?(?:spent|paid|pay|spend|bought|purchased|cost|charged|debited|transferred|transfer|sent|send)\b\s*/i, "")
    .replace(/^\s*(?:and|then|also)\b\s*/i, "")
    .replace(/^\s*(?:on|for|at|of)\b\s*/i, "")
    .replace(/\s+(?:on|for|at|of)\s*$/i, "")
    .replace(/^[\s,.;:!?\-–—]+|[\s,.;:!?\-–—]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

  return result.slice(0, 255);
}

/**
 * Deterministic rupee amount extraction. It deliberately does not use the
 * neural model for arithmetic: it only recognises explicit money tokens and
 * rejects ambiguous sentences instead of guessing.
 */
function parseExpenseText(text) {
  const raw = String(text || "").trim();
  if (!raw) {
    return {
      amount: null,
      description: "",
      amountMissing: true,
      ambiguous: false,
      reason: "empty_description",
    };
  }

  const candidates = [];
  const spans = [];
  const numberPattern = /(\d[\d,]*(?:\.\d{1,2})?)(?:\s*(k|thousand|lakh|lac|cr|crore))?(?:\s*(?:\/-|rupees?|rupaye?|rupaiya|rs\.?|inr))?/gi;
  let match;

  while ((match = numberPattern.exec(raw)) !== null) {
    const before = raw.slice(Math.max(0, match.index - 24), match.index);
    const after = raw.slice(match.index + match[0].length, match.index + match[0].length + 24);
    const hasPrefix = CURRENCY_PREFIX.test(before);
    const hasSuffix = CURRENCY_SUFFIX.test(after);
    const suffixInMatch = /(?:\/-|rupees?|rupaye?|rupaiya|rs\.?|inr)\s*$/i.test(match[0]);
    const multiplierName = match[2] ? match[2].toLowerCase() : "";
    const multiplier = MULTIPLIER_VALUES[multiplierName] || 1;
    const numeric = parseNumberToken(match[1]);

    if (numeric === null) continue;

    const value = numeric * multiplier;
    const explicit = Boolean(hasPrefix || hasSuffix || suffixInMatch || multiplierName);
    const hasComma = match[1].includes(",");
    const hasDecimal = match[1].includes(".");

    // Plain small integers are usually counts ("2 shirts", "3 coffees").
    // A single small amount is still accepted when the sentence has no other
    // money-like number, so "paid 5" remains usable.
    const moneyLike = explicit || hasComma || hasDecimal || value >= 10;

    candidates.push({
      value,
      explicit,
      moneyLike,
      start: match.index,
      end: match.index + match[0].length,
      raw: match[0].trim(),
    });
    spans.push({ start: match.index, end: match.index + match[0].length });
  }

  const explicitCandidates = candidates.filter((candidate) => candidate.explicit);
  const moneyCandidates = candidates.filter((candidate) => candidate.moneyLike);
  const distinct = (items) => [...new Set(items.map((item) => Math.round(item.value * 100) / 100))];

  let chosen = null;
  let ambiguous = false;
  let reason = "";

  if (explicitCandidates.length > 0) {
    const values = distinct(explicitCandidates);
    if (values.length > 1) {
      ambiguous = true;
      reason = "ambiguous_amount";
    } else {
      chosen = values[0];
      // A different large unmarked number next to an explicit amount usually
      // means the sentence contains two competing amounts.
      const competing = moneyCandidates.filter(
        (candidate) =>
          !candidate.explicit &&
          Math.round(candidate.value * 100) / 100 !== Math.round(chosen * 100) / 100 &&
          candidate.value >= 100
      );
      if (competing.length > 0) {
        ambiguous = true;
        reason = "ambiguous_amount";
      }
    }
  } else if (moneyCandidates.length > 0) {
    const values = distinct(moneyCandidates);
    if (values.length > 1) {
      ambiguous = true;
      reason = "ambiguous_amount";
    } else {
      chosen = values[0];
    }
  } else if (candidates.length === 1) {
    // A lone small number ("paid 5") is more useful than treating the whole
    // sentence as amount-less.
    chosen = candidates[0].value;
  } else if (candidates.length > 1) {
    ambiguous = true;
    reason = "ambiguous_amount";
  }

  const amount = ambiguous ? null : formatAmount(chosen);
  const amountMissing = amount === null;
  if (amountMissing && !reason) reason = "amount_missing";

  const description = cleanDescription(raw, spans);

  return {
    amount,
    description: description || raw.slice(0, 255),
    amountMissing,
    ambiguous,
    reason,
  };
}

module.exports = { parseExpenseText, formatAmount };
