"use strict";

const CATEGORY_KEYWORDS = [
  { category: "Food", patterns: [/\b(lunch|dinner|breakfast|meal|food|restaurant|cafe|coffee|snack|pizza|burger|domino|zomato|swiggy|biryani|chai|tea|khana|khaana|nashta)\b/i] },
  { category: "Petrol", patterns: [/\b(petrol|diesel|fuel|gas station|gasoline|cng|pump)\b/i] },
  { category: "Salary", patterns: [/\b(salary|payroll|wages|stipend|income credited|paycheck)\b/i] },
  { category: "Shopping", patterns: [/\b(shopping|amazon|flipkart|myntra|shoes|clothes|clothing|purchase|bought|mall|store|kapde|kharida)\b/i] },
  { category: "Travel", patterns: [/\b(uber|ola|taxi|cab|ride|flight|train|bus|metro|travel|trip|hotel|booking|auto|rickshaw)\b/i] },
  { category: "Utilities", patterns: [/\b(electricity|water bill|gas bill|utility|utilities|internet|wifi|broadband|mobile bill|recharge|bijli|paani)\b/i] },
  { category: "Entertainment", patterns: [/\b(netflix|spotify|movie|cinema|game|gaming|entertainment|prime video|hotstar|concert)\b/i] },
  { category: "Healthcare", patterns: [/\b(doctor|hospital|medicine|pharmacy|medical|health|clinic|dentist|test|dawai)\b/i] },
  { category: "Education", patterns: [/\b(course|tuition|school|college|book|education|class|udemy|exam|fees)\b/i] },
  { category: "Rent", patterns: [/\b(rent|lease|landlord|housing|kiraya)\b/i] },
];

function normalizeDescription(description) {
  return String(description || "").trim().replace(/\s+/g, " ").toLowerCase();
}

function categorize(description) {
  const normalized = normalizeDescription(description);
  if (!normalized) {
    return { category: "Other", source: "fallback", reason: "empty_description" };
  }

  for (const entry of CATEGORY_KEYWORDS) {
    if (entry.patterns.some((pattern) => pattern.test(normalized))) {
      return { category: entry.category, source: "fallback" };
    }
  }

  return { category: "Other", source: "fallback", reason: "no_keyword_match" };
}

function parseExpense(text) {
  const raw = String(text || "").trim();
  const normalized = raw.toLowerCase();

  const amountMatch = normalized.match(/(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d{1,2})?)/i);
  const amount = amountMatch ? amountMatch[1] : null;

  const description = raw
    .replace(/^(spent|paid|bought|pay|spend)\s+/i, "")
    .replace(/\b(rs\.?|inr|rupees|rupaye|₹)\b/gi, "")
    .replace(/\b\d+(?:\.\d{1,2})?\b/g, "")
    .replace(/\s+/g, " ")
    .replace(/^[\s,.-]+|[\s,.-]+$/g, "")
    .trim();

  const categoryResult = categorize(description || raw);

  return {
    amount: amount ? String(amount) : null,
    description: description || raw.slice(0, 255),
    category: categoryResult.category,
    source: "fallback",
    amountMissing: !amount,
  };
}

module.exports = { categorize, parseExpense, normalizeDescription };
