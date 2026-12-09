"use strict";

require("dotenv").config();

const crypto = require("node:crypto");
const express = require("express");
const morgan = require("morgan");
const path = require("path");
const cookieParser = require("cookie-parser");
const userRoutes = require("./routes/user");
const forgotPasswordRoutes = require("./routes/forgotPassword");
const expenseRoutes = require("./routes/expense");
const premiumRoutes = require("./routes/premium");
const aiRoutes = require("./routes/ai");
const { validateAuthConfig } = require("./config/auth");
const { validatePaymentConfig } = require("./config/payments");
const { authenticate } = require("./middleware/authenticate");
const {
  generateCsrfToken,
  setCsrfCookie,
} = require("./middleware/csrf");
const { initializeDatabase } = require("./config/database");
const aiService = require("./services/ai/aiService");
const {
  ensureLogDir,
  sanitizePath,
  accessLogStream,
  logError,
} = require("./utils/logger");
const { validateRuntimeConfig } = require("./config/env");

const app = express();
app.set("trust proxy", "loopback");
const publicDirectory = path.join(__dirname, "public");
const viewsDirectory = path.join(__dirname, "views");

// Every request gets a correlation id used by access and error logs.
app.use((request, response, next) => {
  const incoming = request.headers["x-request-id"];
  const requestId =
    typeof incoming === "string" && /^[A-Za-z0-9._-]{1,100}$/.test(incoming)
      ? incoming
      : crypto.randomUUID();

  request.requestId = requestId;
  // Capture the full path before routers trim req.url to their mount point.
  request.originalPath = sanitizePath(request.path);
  response.setHeader("X-Request-Id", requestId);
  next();
});

// HTTP access logging. Only the path is logged; query strings, headers,
// cookies and bodies are deliberately excluded. Logs are written
// asynchronously to logs/access.log.
morgan.token("request-id", (request) => request.requestId || "-");
morgan.token(
  "safe-path",
  (request) => request.originalPath || sanitizePath(request.path)
);
morgan.token("timestamp", () => new Date().toISOString());

app.use(
  morgan(
    ':timestamp requestId=:request-id method=:method path=:safe-path status=:status responseTime=:response-time ms',
    { stream: accessLogStream }
  )
);

app.use(
  express.json({
    limit: "100kb",
    // Cashfree signs the exact bytes it sends. Preserve the raw body before
    // parsing so webhook verification does not depend on re-serialisation.
    verify(request, response, buffer) {
      request.rawBody = buffer.toString("utf8");
    },
  })
);
app.use(cookieParser());

// Authenticated helpers. The CSRF endpoint returns the same token it stores
// in the cookie so the browser can send it as X-CSRF-Token.
app.get("/api/csrf-token", authenticate, (request, response) => {
  const csrfToken = generateCsrfToken();
  setCsrfCookie(response, csrfToken);
  response.json({ csrfToken });
});

app.get("/api/me", authenticate, (request, response) => {
  response.json({
    user: {
      id: request.user.id,
      name: request.user.name,
      email: request.user.email,
      isPremium: request.user.isPremium === true,
    },
  });
});

app.use("/user", userRoutes);

// Password reset workflow (forgot password + token verification + password reset).
// All routes are under /password so the email link format is
//   http://localhost:3000/password/resetpassword/:requestId
app.use("/password", forgotPasswordRoutes);

// Public page routes (unauthenticated).
app.get(["/", "/signup"], (request, response) => {
  response.sendFile(path.join(publicDirectory, "signup.html"));
});

app.get("/login", (request, response) => {
  response.sendFile(path.join(publicDirectory, "login.html"));
});

// HTML password-reset page reached from the emailed link. The page validates
// the one-time token through /password/resetpassword/:requestId and never
// receives the token from the server on this request.
app.get("/password/reset/:requestId", (request, response) => {
  response.set("Cache-Control", "no-store");
  response.set("Referrer-Policy", "no-referrer");
  response.sendFile(path.join(publicDirectory, "reset-password.html"));
});

// Protected dashboard. The HTML lives outside public/, and the route is
// registered before static middleware, so direct static access cannot bypass
// authentication.
app.get("/expense/dashboard", authenticate, (request, response) => {
  response.sendFile(path.join(viewsDirectory, "expense.html"));
});

// All expense APIs require authentication inside the router.
app.use("/expense", expenseRoutes);

// Premium status/order routes authenticate inside the router. The Cashfree
// webhook is signature-verified and intentionally does not require JWT/CSRF.
app.use("/api/premium", premiumRoutes);

// Authenticated AI endpoints. AI failures are handled inside the router and
// never change the existing expense or premium behaviour.
app.use("/ai", aiRoutes);

app.use(express.static(publicDirectory));

app.use((request, response) => {
  response.status(404).json({ message: "Route not found" });
});

app.use((error, request, response, next) => {
  if (error.type === "entity.parse.failed") {
    return response.status(400).json({ message: "Invalid JSON body." });
  }

  // Structured error log: request id, sanitized message and safe context only.
  // No stack trace, request body, headers or cookies are written.
  logError({
    requestId: request.requestId,
    name: error.name,
    message: error.message,
    method: request.method,
    path: request.originalPath || request.path,
    statusCode: 500,
  });

  console.error("Unhandled request error:", error.name);
  return response.status(500).json({ message: "Unexpected server error." });
});

async function startServer(port = process.env.PORT || 3000) {
  // Create logs/ before the first request so logging never fails on a fresh
  // deployment.
  ensureLogDir();

  // Fail fast if required runtime configuration is missing.
  validateRuntimeConfig();
  // Fail fast if JWT configuration is missing or still a placeholder.
  validateAuthConfig();
  // Rejects production mode. Missing Sandbox credentials only disable premium
  // purchases; expenses continue to work.
  validatePaymentConfig();
  await initializeDatabase();

  const warmupSetting = String(process.env.AI_WARMUP_ON_START || "true").trim().toLowerCase();
  const aiEnabledSetting = String(process.env.AI_ENABLED || "true").trim().toLowerCase();
  const aiEnabled =
    aiEnabledSetting !== "false" && aiEnabledSetting !== "0" && aiEnabledSetting !== "no";
  if (
    aiEnabled &&
    process.env.NODE_ENV !== "test" &&
    warmupSetting !== "false" &&
    warmupSetting !== "0" &&
    warmupSetting !== "no"
  ) {
    // Warm the model in the background so HTTP startup is not delayed by the
    // first-run download. Requests still await the same load promise.
    void (async () => {
      try {
        await aiService.warmup();
      } catch (error) {
        console.error("AI warmup failed:", error.message);
      }
    })();
  }

  return app.listen(port, () => {
    console.log(`Expense Tracker is running at http://localhost:${port}/signup`);
  });
}

if (require.main === module) {
  void (async () => {
    try {
      await startServer();
    } catch (error) {
      console.error("Server startup failed:", error.message);
      process.exit(1);
    }
  })();
}

module.exports = app;
module.exports.startServer = startServer;
module.exports.initializeDatabase = initializeDatabase;
