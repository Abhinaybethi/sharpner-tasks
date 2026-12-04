"use strict";

// Exactly five focused tests for the embedded on-device AI engine.
//
// 1. Real quantized MiniLM classifies a held-out set of unseen descriptions.
// 2. Deterministic amount parsing extracts rupees and refuses ambiguous/missing amounts.
// 3. Manual corrections are stored encrypted, are user-scoped, and personalize future guesses.
// 4. Insights are computed from SQL statistics with real anomaly/subscription detection.
// 5. A real browser drives the workflow; a child process proves offline model use and a
//    simulated model failure proves the manual fallback path.
require("dotenv").config();
process.env.NODE_ENV = "test";
process.env.TEST_DB_NAME = process.env.TEST_DB_NAME || "expense_tracker_test";

if (process.env.TEST_DB_NAME === process.env.DB_NAME) {
  throw new Error(
    "TEST_DB_NAME must not be the same as DB_NAME. Configure a separate test database."
  );
}

process.env.DB_HOST = process.env.TEST_DB_HOST || "127.0.0.1";
process.env.DB_PORT = process.env.TEST_DB_PORT || "3306";
process.env.DB_NAME = process.env.TEST_DB_NAME;
process.env.DB_USER = process.env.TEST_DB_USER || "expense_test";
process.env.DB_PASSWORD = process.env.TEST_DB_PASSWORD || "";
process.env.JWT_SECRET =
  process.env.TEST_JWT_SECRET ||
  "test_only_jwt_secret_at_least_32_characters_long";
process.env.JWT_EXPIRES_IN = "1h";
process.env.AUTH_RATE_LIMIT_MAX = "10000";
process.env.AI_RATE_LIMIT_MAX = "10000";
process.env.CASHFREE_ENVIRONMENT = "SANDBOX";
process.env.CASHFREE_CLIENT_ID = "test_cashfree_client_id";
process.env.CASHFREE_CLIENT_SECRET = "test_cashfree_client_secret";
process.env.CASHFREE_CUSTOMER_PHONE = "9999999999";
process.env.PREMIUM_PRICE = "499.00";
process.env.PREMIUM_CURRENCY = "INR";

process.env.AI_ENABLED = "true";
process.env.AI_PROVIDER = "minilm";
process.env.AI_MODEL = process.env.AI_MODEL || "Xenova/all-MiniLM-L6-v2";
process.env.AI_MODEL_DTYPE = "q8";
process.env.AI_MODEL_CACHE_DIR = process.env.AI_MODEL_CACHE_DIR || ".cache/transformers";
process.env.AI_ALLOW_MODEL_DOWNLOAD = "true";
process.env.AI_WARMUP_ON_START = "false";
process.env.AI_MAX_CONCURRENCY = "2";
process.env.AI_SIMILARITY_THRESHOLD = process.env.AI_SIMILARITY_THRESHOLD || "0.32";
process.env.AI_SIMILARITY_MARGIN = process.env.AI_SIMILARITY_MARGIN || "0.03";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const mysql = require("mysql2/promise");

const app = require("../app");
const { sequelize, initializeDatabase } = require("../config/database");
const minilmProvider = require("../services/ai/minilmProvider");
const aiService = require("../services/ai/aiService");

const TEST_DB_NAME = process.env.DB_NAME;
const PROJECT_ROOT = path.resolve(__dirname, "..");
const baseUrl = { value: "" };
const runId = Date.now();
let server;
let emailCounter = 0;
let chrome;

async function ensureTestDatabase() {
  if (!/^[A-Za-z0-9_]+$/.test(TEST_DB_NAME)) {
    throw new Error("TEST_DB_NAME may only contain letters, numbers and underscores.");
  }

  const connectionOptions = {
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    allowPublicKeyRetrieval: true,
  };

  try {
    const existing = await mysql.createConnection({ ...connectionOptions, database: TEST_DB_NAME });
    await existing.query("SELECT 1");
    await existing.end();
    return;
  } catch (error) {
    if (error.code !== "ER_BAD_DB_ERROR") throw error;
  }

  const admin = await mysql.createConnection(connectionOptions);
  try {
    await admin.query(
      `CREATE DATABASE IF NOT EXISTS \`${TEST_DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
  } finally {
    await admin.end();
  }
}

function createCookieJar() {
  const cookies = new Map();

  return {
    cookies,
    async fetchWithCookies(url, options = {}) {
      const cookieHeader = [...cookies.entries()]
        .map(([name, value]) => `${name}=${value}`)
        .join("; ");
      const headers = { ...(options.headers || {}) };
      if (!headers.Cookie && cookieHeader) headers.Cookie = cookieHeader;

      const response = await fetch(url, { ...options, headers });
      const setCookieHeaders =
        typeof response.headers.getSetCookie === "function"
          ? response.headers.getSetCookie()
          : [];

      for (const cookieHeaderValue of setCookieHeaders) {
        const pair = cookieHeaderValue.split(";")[0];
        const index = pair.indexOf("=");
        if (index > 0) cookies.set(pair.slice(0, index), pair.slice(index + 1));
      }

      return response;
    },
  };
}

function makeEmail(prefix) {
  emailCounter += 1;
  return `${prefix}.${runId}.${emailCounter}@example.com`;
}

async function createLoggedInUser(prefix) {
  const jar = createCookieJar();
  const email = makeEmail(prefix);
  const password = "FocusedAi!2026";
  const name = `AI ${prefix}`;

  const signupResponse = await jar.fetchWithCookies(`${baseUrl.value}/user/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, email, password }),
  });
  assert.equal(signupResponse.status, 201);

  const loginResponse = await jar.fetchWithCookies(`${baseUrl.value}/user/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(loginResponse.status, 200);

  const meResponse = await jar.fetchWithCookies(`${baseUrl.value}/api/me`);
  assert.equal(meResponse.status, 200);
  const me = await meResponse.json();

  return { jar, user: me.user, email, password };
}

async function getCsrfToken(jar) {
  const response = await jar.fetchWithCookies(`${baseUrl.value}/api/csrf-token`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(body.csrfToken);
  return body.csrfToken;
}

async function postJson(jar, endpoint, body) {
  const csrfToken = await getCsrfToken(jar);
  return jar.fetchWithCookies(`${baseUrl.value}${endpoint}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-CSRF-Token": csrfToken,
    },
    body: JSON.stringify(body || {}),
  });
}

async function addExpense(jar, body) {
  const response = await postJson(jar, "/expense/add-expense", body);
  const json = await response.json();
  return { response, json };
}

function chromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);

  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

async function waitForFile(filePath, timeoutMs = 15000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (fs.existsSync(filePath)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${filePath}`);
}

class CdpClient {
  constructor(webSocket) {
    this.socket = webSocket;
    this.nextId = 1;
    this.pending = new Map();
    this.events = new Map();

    webSocket.addEventListener("message", (event) => {
      const message = JSON.parse(typeof event.data === "string" ? event.data : String(event.data));
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
        return;
      }
      if (message.method && this.events.has(message.method)) {
        for (const listener of this.events.get(message.method)) listener(message.params);
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, listener) {
    if (!this.events.has(method)) this.events.set(method, new Set());
    this.events.get(method).add(listener);
  }

  async evaluate(expression, awaitPromise = true) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.text || "Browser evaluation failed.");
    }
    return result.result ? result.result.value : undefined;
  }
}

async function launchBrowser() {
  const executable = chromeExecutable();
  assert.ok(executable, "A Chrome or Edge executable is required for the browser test.");

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "expense-ai-browser-"));
  const child = spawn(
    executable,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    { stdio: "ignore" }
  );

  const portFile = path.join(userDataDir, "DevToolsActivePort");
  await waitForFile(portFile);
  const [port] = fs.readFileSync(portFile, "utf8").split(/\r?\n/);
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
  const target = targets.find((entry) => entry.type === "page");
  assert.ok(target && target.webSocketDebuggerUrl, "Chrome page target was not available.");

  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });

  const client = new CdpClient(socket);
  await client.send("Page.enable");
  await client.send("Runtime.enable");

  return { child, client, userDataDir };
}

async function waitForBrowser(client, expression, timeoutMs = 30000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const value = await client.evaluate(expression).catch(() => false);
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out waiting for browser condition: ${expression}`);
}

function runOfflineChild() {
  const script = `
    const provider = require("./services/ai/minilmProvider");
    (async () => {
      const warm = await provider.warmup();
      const prediction = await provider.predict("Lunch at Domino's pizza");
      const status = provider.getStatus();
      console.log(JSON.stringify({
        state: warm.status,
        offlineReady: status.offlineReady,
        allowRemoteModels: status.allowRemoteModels,
        category: prediction.category,
        latencyMs: prediction.latencyMs,
      }));
    })().catch((error) => {
      console.error(error && error.stack ? error.stack : String(error));
      process.exit(1);
    });
  `;

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", script], {
      cwd: PROJECT_ROOT,
      env: {
        ...process.env,
        NODE_ENV: "production",
        AI_ALLOW_MODEL_DOWNLOAD: "false",
        AI_MODEL_CACHE_DIR: path.resolve(PROJECT_ROOT, ".cache", "transformers"),
        HF_HUB_OFFLINE: "1",
        TRANSFORMERS_OFFLINE: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`Offline child exited with ${code}: ${stderr}`));
        return;
      }
      const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop();
      try {
        resolve(JSON.parse(line));
      } catch (error) {
        reject(new Error(`Could not parse offline child output: ${stdout}\n${stderr}`));
      }
    });
  });
}

before(async () => {
  await ensureTestDatabase();
  await initializeDatabase();
  aiService.clearAiCaches();
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl.value = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (chrome) {
    chrome.child.kill();
    try {
      fs.rmSync(chrome.userDataDir, { recursive: true, force: true });
    } catch {
      // Temporary browser profile cleanup is best effort.
    }
  }
  if (server) {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
  await sequelize.close();
});

test("real quantized MiniLM classifies unseen descriptions at 90%+ accuracy", { timeout: 180000 }, async (t) => {
  const warm = await minilmProvider.warmup();
  assert.equal(warm.status, "ready");
  assert.ok(warm.modelSizeBytes > 0, "Model cache should contain downloaded files.");
  t.diagnostic(`warm-up ${warm.warmupMs}ms, cache ${warm.modelSizeBytes} bytes in ${warm.modelFileCount} files`);

  const cases = [
    ["Pizza and garlic bread from Domino's", "Food"],
    ["Ordered paneer butter masala from Swiggy", "Food"],
    ["Evening tea and biscuits at office canteen", "Food"],
    ["Family dinner at Barbeque Nation", "Food"],
    ["Cold coffee from Cafe Coffee Day", "Food"],
    ["Filled petrol in my scooter at HP pump", "Petrol"],
    ["Diesel refill for the truck", "Petrol"],
    ["CNG top up at Indraprastha gas station", "Petrol"],
    ["Fuel bill from Bharat Petroleum", "Petrol"],
    ["Petrol for the car before road trip", "Petrol"],
    ["November salary credited to bank", "Salary"],
    ["Payroll deposit from employer", "Salary"],
    ["Freelance invoice payment received", "Salary"],
    ["Monthly stipend for internship", "Salary"],
    ["Annual performance bonus", "Salary"],
    ["Ordered a smartwatch from Flipkart", "Shopping"],
    ["Bought kurta from FabIndia", "Shopping"],
    ["New headphones from Croma", "Shopping"],
    ["Purchased sofa from Pepperfry", "Shopping"],
    ["Online order for kitchen mixer", "Shopping"],
    ["Ola cab from airport to hotel", "Travel"],
    ["Flight ticket to Mumbai", "Travel"],
    ["IRCTC ticket for train to Hyderabad", "Travel"],
    ["Metro recharge card at station", "Travel"],
    ["Hotel stay in Jaipur", "Travel"],
    ["Electricity bill for apartment", "Utilities"],
    ["Jio fiber internet recharge", "Utilities"],
    ["Gas cylinder booking", "Utilities"],
    ["Water bill from municipality", "Utilities"],
    ["Airtel postpaid bill", "Utilities"],
    ["Netflix monthly plan renewal", "Entertainment"],
    ["Movie show at INOX", "Entertainment"],
    ["Spotify music subscription", "Entertainment"],
    ["Prime Video membership", "Entertainment"],
    ["Tickets for a live concert", "Entertainment"],
    ["Consultation with physician", "Healthcare"],
    ["Medicines from Apollo Pharmacy", "Healthcare"],
    ["Dental cleaning at clinic", "Healthcare"],
    ["Blood test at Metropolis lab", "Healthcare"],
    ["Health insurance premium payment", "Healthcare"],
    ["Semester fee for college", "Education"],
    ["Coursera specialization purchase", "Education"],
    ["School tuition fee", "Education"],
    ["Books for engineering semester", "Education"],
    ["IELTS exam registration", "Education"],
    ["House rent for December", "Rent"],
    ["PG room rent payment", "Rent"],
    ["Office space rent", "Rent"],
    ["Flat lease amount", "Rent"],
    ["Hostel accommodation rent", "Rent"],
    ["ATM cash withdrawal", "Other"],
    ["Bank service charge", "Other"],
    ["Donation to orphanage", "Other"],
    ["Pet food from pet store", "Other"],
    ["Income tax payment", "Other"],
  ];

  const results = [];
  for (const [description, expected] of cases) {
    const prediction = await minilmProvider.predict(description);
    assert.ok(
      aiService.ALLOWED_CATEGORIES.includes(prediction.category),
      `Model returned a category outside the allowlist: ${prediction.category}`
    );
    results.push({
      description,
      expected,
      actual: prediction.category,
      correct: prediction.category === expected,
      uncertain: prediction.uncertain,
      latencyMs: prediction.latencyMs,
    });
  }

  const correct = results.filter((result) => result.correct).length;
  const accuracy = correct / results.length;
  const latencies = results.map((result) => result.latencyMs);
  const averageLatency = Math.round(latencies.reduce((sum, value) => sum + value, 0) / latencies.length);
  const maxLatency = Math.max(...latencies);

  t.diagnostic(
    `accuracy ${correct}/${results.length} = ${(accuracy * 100).toFixed(1)}%, warm latency avg ${averageLatency}ms max ${maxLatency}ms, uncertain ${results.filter((r) => r.uncertain).length}`
  );
  for (const miss of results.filter((result) => !result.correct)) {
    t.diagnostic(`miss: "${miss.description}" expected ${miss.expected}, got ${miss.actual}`);
  }

  assert.ok(
    accuracy >= 0.9,
    `Held-out accuracy ${(accuracy * 100).toFixed(1)}% is below the 90% target.`
  );
  assert.ok(averageLatency < 200, `Average warm latency ${averageLatency}ms exceeded 200ms.`);

  const statusUser = await createLoggedInUser("status");
  const statusResponse = await statusUser.jar.fetchWithCookies(`${baseUrl.value}/ai/status`);
  assert.equal(statusResponse.status, 200);
  const status = await statusResponse.json();
  assert.equal(status.enabled, true);
  assert.equal(status.provider, "minilm");
  assert.equal(status.model, "Xenova/all-MiniLM-L6-v2");
  assert.equal(status.available, true);
  assert.equal(status.dtype, "q8");
  assert.equal(status.device, "cpu");
  assert.equal(status.dimensions, 384);
  assert.ok(status.modelSizeBytes > 20 * 1024 * 1024, "Quantized model should be over 20 MB.");
  t.diagnostic(`status: ${JSON.stringify(status)}`);
});

test("smart entry parses rupee amounts deterministically and never invents ambiguous or missing amounts", { timeout: 120000 }, async (t) => {
  const { jar } = await createLoggedInUser("parse");

  async function parse(text) {
    const response = await postJson(jar, "/ai/parse-expense", { text });
    assert.equal(response.status, 200, `parse failed for: ${text}`);
    return response.json();
  }

  const withAmount = await parse("Spent \u20b91,249.50 on dinner at Taj");
  assert.equal(Number(withAmount.amount), 1249.5);
  assert.equal(withAmount.amountMissing, false);
  assert.match(withAmount.description.toLowerCase(), /dinner/);
  assert.equal(withAmount.category, "Food");

  const rsPrefix = await parse("Paid Rs 2,500 for petrol at Indian Oil");
  assert.equal(Number(rsPrefix.amount), 2500);
  assert.equal(rsPrefix.category, "Petrol");
  assert.doesNotMatch(rsPrefix.description, /2,500|Rs/i);

  const indianCommas = await parse("INR 1,20,000 for house rent");
  assert.equal(Number(indianCommas.amount), 120000);
  assert.equal(indianCommas.category, "Rent");

  const suffix = await parse("Netflix subscription 199");
  assert.equal(Number(suffix.amount), 199);
  assert.equal(suffix.category, "Entertainment");

  const multiplier = await parse("Bought 2 shirts for 1.2k from Amazon");
  assert.equal(Number(multiplier.amount), 1200);
  assert.equal(multiplier.category, "Shopping");
  assert.match(multiplier.description, /shirts/i);
  assert.match(multiplier.description, /Amazon/i);
  assert.doesNotMatch(multiplier.description, /1\.2k|2 shirts/i);

  const lakh = await parse("Transfer INR 2.5 lakh for rent");
  assert.equal(Number(lakh.amount), 250000);
  assert.equal(lakh.category, "Rent");

  const thousands = await parse("Spent 75,000 on new furniture");
  assert.equal(Number(thousands.amount), 75000);

  const dashed = await parse("Paid 500/- for electricity bill");
  assert.equal(Number(dashed.amount), 500);
  assert.equal(dashed.category, "Utilities");

  const salary = await parse("Salary 50k credited");
  assert.equal(Number(salary.amount), 50000);
  assert.equal(salary.category, "Salary");

  const missing = await parse("Uber ride to office");
  assert.equal(missing.amount, null);
  assert.equal(missing.amountMissing, true);
  assert.equal(missing.category, "Travel");

  const ambiguous = await parse("Paid 250 and 350 for two cabs");
  assert.equal(ambiguous.amount, null);
  assert.equal(ambiguous.amountMissing, true);
  assert.equal(ambiguous.amountAmbiguous, true);

  const twoCurrencies = await parse("Paid Rs 300 and \u20b9450 for two tickets");
  assert.equal(twoCurrencies.amount, null);
  assert.equal(twoCurrencies.amountAmbiguous, true);

  t.diagnostic(
    `parsed ${JSON.stringify({
      withAmount,
      indianCommas,
      multiplier,
      missing,
      ambiguous,
    })}`
  );
});

test("manual correction is encrypted, user-scoped and personalizes future categorization", { timeout: 120000 }, async (t) => {
  aiService.clearAiCaches();
  const owner = await createLoggedInUser("personalize-owner");
  const other = await createLoggedInUser("personalize-other");
  const description = "Brightpath subscription";

  const before = await postJson(owner.jar, "/ai/categorize", { description });
  assert.equal(before.status, 200);
  const beforeBody = await before.json();
  assert.equal(beforeBody.source, "ai");
  assert.notEqual(beforeBody.category, "Education");
  t.diagnostic(`base guess: ${JSON.stringify(beforeBody)}`);

  const invalid = await postJson(owner.jar, "/ai/corrections", {
    description,
    category: "AdminOverride",
  });
  assert.equal(invalid.status, 400, "Allowlist must reject arbitrary categories.");

  const correction = await postJson(owner.jar, "/ai/corrections", {
    description,
    category: "Education",
  });
  assert.equal(correction.status, 200);
  assert.equal((await correction.json()).recorded, true);

  const after = await postJson(owner.jar, "/ai/categorize", { description });
  assert.equal(after.status, 200);
  const afterBody = await after.json();
  assert.equal(afterBody.category, "Education", "The confirmed correction should personalize the guess.");
  assert.equal(afterBody.source, "ai");
  t.diagnostic(`personalized guess: ${JSON.stringify(afterBody)}`);

  const otherGuess = await postJson(other.jar, "/ai/categorize", { description });
  assert.equal(otherGuess.status, 200);
  const otherBody = await otherGuess.json();
  assert.notEqual(
    otherBody.category,
    "Education",
    "Corrections must never leak between users."
  );

  const [rows] = await sequelize.query(
    "SELECT description_hash AS descriptionHash, category, embedding FROM ai_corrections WHERE user_id = :userId",
    { replacements: { userId: owner.user.id } }
  );
  assert.equal(rows.length, 1);
  const expectedHash = crypto
    .createHash("sha256")
    .update(description.trim().replace(/\s+/g, " ").toLowerCase())
    .digest("hex");
  assert.equal(rows[0].descriptionHash, expectedHash);
  assert.equal(rows[0].category, "Education");
  assert.doesNotMatch(
    JSON.stringify(rows[0]),
    /brightpath/i,
    "Raw descriptions must not be persisted."
  );
  assert.equal(rows[0].embedding.split(".").length, 3, "Embedding must be AES-GCM ciphertext.");
  t.diagnostic(`stored correction row: ${JSON.stringify({ ...rows[0], embedding: "<ciphertext>" })}`);
});

test("insights use accurate SQL metrics with anomaly and recurring-subscription detection", { timeout: 120000 }, async (t) => {
  aiService.clearAiCaches();
  const owner = await createLoggedInUser("insights-owner");
  const other = await createLoggedInUser("insights-other");

  const ownerExpenses = [
    { amount: "250.00", description: "Owner food", category: "Food", previousMonth: true },
    { amount: "100.00", description: "Owner travel", category: "Travel" },
    { amount: "199.00", description: "Netflix subscription", category: "Entertainment", previousMonth: true },
    { amount: "199.00", description: "Netflix subscription", category: "Entertainment" },
    { amount: "150.00", description: "Water bill", category: "Utilities" },
    { amount: "300.00", description: "Shoes purchase", category: "Shopping" },
    { amount: "180.00", description: "Groceries", category: "Food" },
    { amount: "220.00", description: "Medicines", category: "Healthcare" },
    { amount: "20000.00", description: "Jewellery purchase", category: "Other" },
  ];

  for (const expense of ownerExpenses) {
    const { response, json } = await addExpense(owner.jar, {
      amount: expense.amount,
      description: expense.description,
      category: expense.category,
    });
    assert.equal(response.status, 201);
    if (expense.previousMonth) {
      await sequelize.query(
        "UPDATE expenses SET created_at = DATE_SUB(CURRENT_DATE(), INTERVAL 1 MONTH) WHERE id = :id",
        { replacements: { id: json.expense.id } }
      );
    }
  }

  const otherExpense = await addExpense(other.jar, {
    amount: "99999.00",
    description: "Other user secret expense",
    category: "Shopping",
  });
  assert.equal(otherExpense.response.status, 201);

  const response = await owner.jar.fetchWithCookies(`${baseUrl.value}/ai/insights`);
  assert.equal(response.status, 200);
  const body = await response.json();

  assert.equal(body.source, "deterministic");
  assert.equal(body.metrics.transactionCount, 9);
  assert.equal(body.metrics.totalExpenses, 21598);
  assert.equal(body.metrics.currentMonthExpenses, 21149);
  assert.equal(body.metrics.previousMonthExpenses, 449);
  assert.equal(body.metrics.averageAmount, 2399.78);
  assert.equal(body.metrics.largestAmount, 20000);
  const expectedChange =
    Math.round((((21149 - 449) / 449) * 100 + Number.EPSILON) * 100) / 100;
  assert.equal(body.metrics.percentageChange, expectedChange);

  assert.equal(body.metrics.highestCategory.category, "Other");
  assert.equal(body.metrics.highestCategory.amount, 20000);
  assert.deepEqual(
    body.metrics.categoryBreakdown.map((entry) => [entry.category, entry.amount]),
    [
      ["Other", 20000],
      ["Food", 430],
      ["Entertainment", 398],
      ["Shopping", 300],
      ["Healthcare", 220],
      ["Utilities", 150],
      ["Travel", 100],
    ]
  );
  assert.doesNotMatch(JSON.stringify(body), /99999|Other user secret/, "Other users' data must not leak.");

  assert.ok(body.anomalies.length >= 1, "The large purchase should be flagged as an anomaly.");
  assert.equal(body.anomalies[0].amount, 20000);
  assert.match(body.anomalies[0].description, /jewellery/i);
  assert.ok(body.anomalies[0].zScore > 2);

  const netflix = body.recurring.find((item) => /netflix/i.test(item.description));
  assert.ok(netflix, "Netflix should be detected as recurring.");
  assert.equal(netflix.category, "Entertainment");
  assert.equal(netflix.cadence, "monthly");
  assert.equal(netflix.isSubscription, true);
  assert.equal(netflix.occurrences, 2);
  assert.equal(netflix.averageAmount, 199);
  assert.ok(body.possibleSubscriptions.some((item) => /netflix/i.test(item.description)));

  assert.equal(typeof body.summary, "string");
  assert.match(body.summary, /transactions/i);
  assert.ok(Array.isArray(body.suggestions));
  assert.ok(body.suggestions.length >= 1 && body.suggestions.length <= 3);
  assert.doesNotMatch(JSON.stringify(body.suggestions), /99999/);

  t.diagnostic(
    `insights: ${JSON.stringify({
      metrics: body.metrics,
      anomalies: body.anomalies,
      recurring: body.recurring,
      summary: body.summary,
    })}`
  );
});

test("real browser workflow works offline and falls back safely when the model fails", { timeout: 180000 }, async (t) => {
  const offline = await runOfflineChild();
  assert.equal(offline.state, "ready");
  assert.equal(offline.offlineReady, true, "Model must be usable with remote download disabled.");
  assert.equal(offline.allowRemoteModels, false);
  assert.ok(aiService.ALLOWED_CATEGORIES.includes(offline.category));
  t.diagnostic(`offline child process: ${JSON.stringify(offline)}`);

  const { jar, email, password } = await createLoggedInUser("browser");
  assert.ok(jar);

  chrome = await launchBrowser();
  const { client } = chrome;

  await client.send("Page.navigate", { url: `${baseUrl.value}/login` });
  await waitForBrowser(client, "document.readyState === 'complete'");

  const loginStatus = await client.evaluate(`(async () => {
    const response = await fetch("/user/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(${JSON.stringify({ email, password })})
    });
    return response.status;
  })()`);
  assert.equal(loginStatus, 200);

  await client.send("Page.navigate", { url: `${baseUrl.value}/expense/dashboard` });
  await waitForBrowser(client, "Boolean(document.getElementById('expense-description'))");
  await waitForBrowser(client, "document.querySelectorAll('#expense-category option').length === 12");

  const suggestion = await client.evaluate(`(async () => {
    const input = document.getElementById("expense-description");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, "Lunch at Domino's");
    input.dispatchEvent(new Event("input", { bubbles: true }));

    const startedAt = Date.now();
    while (Date.now() - startedAt < 30000) {
      const category = document.getElementById("expense-category").value;
      const badge = document.getElementById("ai-suggested-badge");
      if (category === "Food" && badge && !badge.hidden && badge.textContent.includes("AI")) {
        return { category, badge: badge.textContent, elapsedMs: Date.now() - startedAt };
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return null;
  })()`);
  assert.ok(suggestion, "The browser did not receive an AI category suggestion.");
  t.diagnostic(`browser suggestion: ${JSON.stringify(suggestion)}`);

  const override = await client.evaluate(`(async () => {
    const select = document.getElementById("expense-category");
    select.value = "Travel";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return {
      category: select.value,
      badgeHidden: document.getElementById("ai-suggested-badge").hidden
    };
  })()`);
  assert.equal(override.category, "Travel");
  assert.equal(override.badgeHidden, true);

  const smart = await client.evaluate(`(async () => {
    const input = document.getElementById("smart-expense-input");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, "Spent 350 rupees on lunch at Domino's");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    document.getElementById("smart-add-button").click();

    const startedAt = Date.now();
    while (Date.now() - startedAt < 30000) {
      const amount = document.getElementById("expense-amount").value;
      const description = document.getElementById("expense-description").value;
      const category = document.getElementById("expense-category").value;
      const status = document.getElementById("smart-add-status").textContent;
      if (amount === "350" && description.toLowerCase().includes("lunch") && category === "Food" && /filled/.test(status)) {
        return { amount, description, category, status };
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return null;
  })()`);
  assert.ok(smart, "Smart Add did not populate the existing expense form.");
  t.diagnostic(`browser smart add: ${JSON.stringify(smart)}`);

  const save = await client.evaluate(`(async () => {
    document.getElementById("expense-submit").click();
    const startedAt = Date.now();
    while (Date.now() - startedAt < 30000) {
      const status = document.getElementById("expense-status");
      const rows = document.querySelectorAll("#expense-table-body tr").length;
      if (status && !status.hidden && status.textContent.includes("Expense added successfully") && rows >= 1) {
        return { message: status.textContent, rows };
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return null;
  })()`);
  assert.ok(save, "The browser did not save the reviewed expense.");
  t.diagnostic(`browser save: ${JSON.stringify(save)}`);

  const screenshot = await client.send("Page.captureScreenshot", { format: "png" });
  const screenshotPath = path.join(os.tmpdir(), `expense-ai-browser-${runId}.png`);
  fs.writeFileSync(screenshotPath, Buffer.from(screenshot.data, "base64"));
  t.diagnostic(`browser screenshot: ${screenshotPath}`);

  // Model failure must degrade to the deterministic keyword fallback, not throw.
  const originalPredict = minilmProvider.predict;
  aiService.clearAiCaches();
  try {
    minilmProvider.predict = async () => {
      throw new Error("simulated model failure");
    };
    const failed = await aiService.categorizeExpense("Lunch at a local restaurant");
    assert.equal(failed.source, "fallback");
    assert.equal(failed.aiError, true);
    assert.ok(aiService.ALLOWED_CATEGORIES.includes(failed.category));
    t.diagnostic(`model failure fallback: ${JSON.stringify(failed)}`);
  } finally {
    minilmProvider.predict = originalPredict;
    aiService.clearAiCaches();
  }
});
