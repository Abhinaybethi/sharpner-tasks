"use strict";

const crypto = require("node:crypto");
const AiCorrection = require("../../models/aiCorrection");
const { sequelize } = require("../../config/database");

const MAX_USER_EXAMPLES = 200;
const MAX_VECTOR_LENGTH = 2048;

function normalizeDescription(description) {
  return String(description || "").trim().replace(/\s+/g, " ").toLowerCase();
}

function hashDescription(description) {
  return crypto.createHash("sha256").update(normalizeDescription(description)).digest("hex");
}

function getEncryptionKey() {
  const secret =
    process.env.AI_CORRECTION_SECRET ||
    process.env.JWT_SECRET ||
    "expense-tracker-local-ai-correction-key";
  return crypto.createHash("sha256").update(String(secret)).digest();
}

function encryptEmbedding(vector) {
  if (!Array.isArray(vector) || vector.length === 0 || vector.length > MAX_VECTOR_LENGTH) {
    throw new Error("Invalid embedding vector.");
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getEncryptionKey(), iv);
  const plaintext = Buffer.from(JSON.stringify(vector), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString("base64"), tag.toString("base64"), encrypted.toString("base64")].join(".");
}

function decryptEmbedding(payload) {
  try {
    const [ivPart, tagPart, dataPart] = String(payload || "").split(".");
    if (!ivPart || !tagPart || !dataPart) return null;
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      getEncryptionKey(),
      Buffer.from(ivPart, "base64")
    );
    decipher.setAuthTag(Buffer.from(tagPart, "base64"));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataPart, "base64")),
      decipher.final(),
    ]);
    const vector = JSON.parse(decrypted.toString("utf8"));
    return Array.isArray(vector) && vector.length > 0 ? vector : null;
  } catch {
    // A changed secret or a damaged row must never break categorization.
    return null;
  }
}

async function saveCorrection({ userId, description, category, embedding }) {
  const descriptionHash = hashDescription(description);
  // Encryption is CPU-bound and happens before the short transaction.
  const encrypted = encryptEmbedding(embedding);

  return sequelize.transaction(async (transaction) => {
    const existing = await AiCorrection.findOne({
      where: { userId, descriptionHash },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (existing) {
      await existing.update({ category, embedding: encrypted }, { transaction });
      return { created: false };
    }

    await AiCorrection.create(
      {
        userId,
        descriptionHash,
        category,
        embedding: encrypted,
      },
      { transaction }
    );
    return { created: true };
  });
}

async function loadCorrections(userId) {
  const rows = await AiCorrection.findAll({
    where: { userId },
    order: [
      ["updatedAt", "DESC"],
      ["id", "DESC"],
    ],
    limit: MAX_USER_EXAMPLES,
    attributes: ["category", "embedding"],
  });

  const examples = [];
  for (const row of rows) {
    const embedding = decryptEmbedding(row.get("embedding"));
    if (embedding) {
      examples.push({ category: row.get("category"), embedding });
    }
  }
  return examples;
}

module.exports = {
  AiCorrection,
  normalizeDescription,
  hashDescription,
  encryptEmbedding,
  decryptEmbedding,
  saveCorrection,
  loadCorrections,
};
