"use strict";

const fs = require("node:fs");
const path = require("node:path");

const LOG_DIR = process.env.LOG_DIR
  ? path.resolve(process.env.LOG_DIR)
  : path.join(__dirname, "..", "logs");
const ACCESS_LOG_PATH = path.join(LOG_DIR, "access.log");
const ERROR_LOG_PATH = path.join(LOG_DIR, "error.log");

function positiveIntegerFromEnv(name, fallback) {
  const value = Number.parseInt(process.env[name], 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

const DEFAULT_MAX_BYTES = positiveIntegerFromEnv(
  "LOG_MAX_BYTES",
  5 * 1024 * 1024 // 5 MB per file
);
const DEFAULT_MAX_FILES = positiveIntegerFromEnv("LOG_MAX_FILES", 5);

function ensureLogDir() {
  fs.mkdirSync(LOG_DIR, { recursive: true });
}

function sanitizeLogValue(value, maxLength = 500) {
  if (value === null || value === undefined) return "";
  const text = String(value)
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[\x00-\x1f\x7f]/g, "")
    .trim();
  return text.length > maxLength ? `${text.slice(0, maxLength)}...` : text;
}

// Redacts obvious secret material if it ever reaches a log message.
function redactSensitiveText(value) {
  let text = sanitizeLogValue(value, 2000);
  text = text.replace(
    /(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi,
    "$1[REDACTED]"
  );
  text = text.replace(
    /([?&](?:token|resetToken|password|secret|api[_-]?key|authorization)=)[^&\s]*/gi,
    "$1[REDACTED]"
  );
  // Long opaque tokens (e.g. reset tokens accidentally included in a path).
  text = text.replace(/\b[A-Za-z0-9_-]{32,}\b/g, (match) => {
    // Keep UUID-shaped request IDs readable; redact other long opaque values.
    if (
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        match
      )
    ) {
      return match;
    }
    return "[REDACTED_TOKEN]";
  });
  return text;
}

function sanitizePath(requestPath) {
  const raw = typeof requestPath === "string" ? requestPath : "/";
  // Strip query string / fragment defensively (req.path normally has none).
  const withoutQuery = raw.split("?")[0].split("#")[0] || "/";
  const normalized = withoutQuery.startsWith("/")
    ? withoutQuery
    : `/${withoutQuery}`;

  return redactSensitiveText(normalized).slice(0, 500) || "/";
}

function rotateIfNeeded(filePath, maxBytes, maxFiles) {
  let stats;
  try {
    stats = fs.statSync(filePath);
  } catch (error) {
    if (error && error.code === "ENOENT") return;
    throw error;
  }

  if (stats.size < maxBytes) return;

  if (maxFiles <= 1) {
    fs.rmSync(filePath, { force: true });
    return;
  }

  for (let index = maxFiles - 1; index >= 1; index -= 1) {
    const source = `${filePath}.${index}`;
    const target = `${filePath}.${index + 1}`;
    if (fs.existsSync(source)) {
      if (index + 1 >= maxFiles) {
        fs.rmSync(source, { force: true });
      } else {
        fs.renameSync(source, target);
      }
    }
  }

  fs.renameSync(filePath, `${filePath}.1`);
}

/**
 * Small append-only rotating writer. Writes are asynchronous (fs.appendFile)
 * and serialized per stream so rotation cannot interleave entries.
 */
function createRotatingWriteStream(
  filePath,
  { maxBytes = DEFAULT_MAX_BYTES, maxFiles = DEFAULT_MAX_FILES } = {}
) {
  ensureLogDir();
  let queue = Promise.resolve();
  let closed = false;

  function enqueue(line) {
    if (closed) return;
    queue = queue
      .then(async () => {
        ensureLogDir();
        rotateIfNeeded(filePath, maxBytes, maxFiles);
        await fs.promises.appendFile(filePath, line, "utf8");
      })
      .catch(() => {
        // Log writing must never crash the application.
      });
  }

  return {
    write(chunk) {
      enqueue(typeof chunk === "string" ? chunk : String(chunk));
    },
    end() {
      closed = true;
    },
    // Exposed for focused tests.
    _flush() {
      return queue;
    },
  };
}

const accessLogStream = createRotatingWriteStream(ACCESS_LOG_PATH);
const errorLogStream = createRotatingWriteStream(ERROR_LOG_PATH);

function writeJsonLine(stream, entry) {
  try {
    stream.write(`${JSON.stringify(entry)}\n`);
  } catch {
    // Logging failures are handled safely.
  }
}

function logError({
  requestId,
  message,
  name,
  method,
  path: requestPath,
  statusCode,
  context,
}) {
  const entry = {
    timestamp: new Date().toISOString(),
    level: "error",
    requestId: sanitizeLogValue(requestId || "-", 100) || "-",
    message: redactSensitiveText(message || "Unexpected server error."),
  };

  if (name) entry.name = sanitizeLogValue(name, 100);
  if (method) entry.method = sanitizeLogValue(method, 16).toUpperCase();
  if (requestPath) entry.path = sanitizePath(requestPath);
  if (statusCode !== undefined && statusCode !== null) {
    entry.statusCode = Number(statusCode);
  }
  if (context && typeof context === "object" && !Array.isArray(context)) {
    const safeContext = {};
    for (const [key, value] of Object.entries(context)) {
      if (/password|token|secret|authorization|cookie|body/i.test(key)) {
        continue;
      }
      safeContext[sanitizeLogValue(key, 50)] = sanitizeLogValue(value, 200);
    }
    if (Object.keys(safeContext).length > 0) {
      entry.context = safeContext;
    }
  }

  writeJsonLine(errorLogStream, entry);
  return entry;
}

module.exports = {
  LOG_DIR,
  ACCESS_LOG_PATH,
  ERROR_LOG_PATH,
  ensureLogDir,
  sanitizePath,
  redactSensitiveText,
  createRotatingWriteStream,
  accessLogStream,
  logError,
  // For focused tests.
  _errorLogStream: errorLogStream,
};
