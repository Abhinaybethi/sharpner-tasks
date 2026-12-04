"use strict";

// Exactly five focused UI redesign tests. They drive a real headless Chrome
// against the isolated test database. Test 4 exercises the real embedded MiniLM
// model (Xenova/all-MiniLM-L6-v2); test 5 stubs the provider to verify graceful failure.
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

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const mysql = require("mysql2/promise");

const app = require("../app");
const { sequelize, initializeDatabase } = require("../config/database");
const User = require("../models/user");
const minilmProvider = require("../services/ai/minilmProvider");
const aiService = require("../services/ai/aiService");

const TEST_DB_NAME = process.env.DB_NAME;
const baseUrl = { value: "" };
const runId = Date.now();
const screenshotDirectory = path.join(os.tmpdir(), "expense-ui-redesign");
let server;
let emailCounter = 0;
let chrome;
let desktopMetrics = { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false };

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
  const password = "UiRedesign!2026";
  const name = `UI ${prefix}`;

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

async function addExpense(jar, body) {
  const csrfToken = await getCsrfToken(jar);
  const response = await jar.fetchWithCookies(`${baseUrl.value}/expense/add-expense`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-CSRF-Token": csrfToken,
    },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 201);
  return response.json();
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
      throw new Error(
        result.exceptionDetails.exception?.description ||
          result.exceptionDetails.text ||
          "Browser evaluation failed."
      );
    }
    return result.result ? result.result.value : undefined;
  }
}

async function launchBrowser() {
  const executable = chromeExecutable();
  assert.ok(executable, "A Chrome or Edge executable is required for the browser tests.");

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "expense-ui-browser-"));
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
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) =>
    response.json()
  );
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
  await client.send("Network.enable");

  return { child, client, userDataDir };
}

async function waitForBrowser(client, expression, timeoutMs = 30000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const value = await client.evaluate(expression).catch(() => false);
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out waiting for browser condition: ${expression}`);
}

async function captureScreenshot(client, name) {
  const shot = await client.send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: true,
  });
  const filePath = path.join(screenshotDirectory, name);
  fs.writeFileSync(filePath, Buffer.from(shot.data, "base64"));
  return filePath;
}

async function loginInBrowser(email, password) {
  const { client } = chrome;
  await client.send("Network.clearBrowserCookies");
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
  await waitForBrowser(client, "document.readyState === 'complete'");
  await waitForBrowser(client, "Boolean(document.getElementById('expense-form'))");

  return client;
}

before(async () => {
  fs.mkdirSync(screenshotDirectory, { recursive: true });
  await ensureTestDatabase();
  await initializeDatabase();
  aiService.clearAiCaches();
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl.value = `http://127.0.0.1:${server.address().port}`;

  chrome = await launchBrowser();
  await chrome.client.send("Emulation.setDeviceMetricsOverride", desktopMetrics);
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

test("Test 1: redesigned login, signup and dashboard render correctly", async (t) => {
  const { client } = chrome;

  await client.send("Network.clearBrowserCookies");
  await client.send("Page.navigate", { url: `${baseUrl.value}/login` });
  await waitForBrowser(client, "document.readyState === 'complete'");

  const login = await client.evaluate(`(() => {
    const aside = document.querySelector('.auth-aside');
    const shell = document.querySelector('.auth-shell');
    return {
      turquoise: getComputedStyle(document.documentElement).getPropertyValue('--turquoise').trim().toLowerCase(),
      ocean: getComputedStyle(document.documentElement).getPropertyValue('--ocean').trim().toLowerCase(),
      hasForm: Boolean(document.getElementById('login-form')),
      hasEmail: Boolean(document.getElementById('login-email')),
      hasPassword: Boolean(document.getElementById('login-password')),
      hasToggle: Boolean(document.getElementById('login-password-toggle')),
      asides: document.querySelectorAll('.auth-aside').length,
      asideGradient: aside ? getComputedStyle(aside).backgroundImage.includes('gradient') : false,
      shellColumns: shell ? getComputedStyle(shell).gridTemplateColumns.split(' ').length : 0,
      chips: document.querySelectorAll('.auth-chip').length,
      noOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1
    };
  })()`);

  assert.equal(login.turquoise, "#02eac0");
  assert.equal(login.ocean, "#007de9");
  assert.equal(login.hasForm, true);
  assert.equal(login.hasEmail, true);
  assert.equal(login.hasPassword, true);
  assert.equal(login.hasToggle, true);
  assert.equal(login.asides, 1);
  assert.equal(login.asideGradient, true);
  assert.ok(login.shellColumns >= 2);
  assert.ok(login.chips >= 2);
  assert.equal(login.noOverflow, true);

  await client.send("Page.navigate", { url: `${baseUrl.value}/signup` });
  await waitForBrowser(client, "document.readyState === 'complete'");

  const signup = await client.evaluate(`(() => ({
    hasForm: Boolean(document.getElementById('signup-form')),
    hasName: Boolean(document.getElementById('full-name')),
    hasEmail: Boolean(document.getElementById('email')),
    hasPassword: Boolean(document.getElementById('password')),
    hasToggle: Boolean(document.getElementById('password-toggle')),
    hasSubmit: Boolean(document.getElementById('signup-submit')),
    asides: document.querySelectorAll('.auth-aside').length,
    chips: document.querySelectorAll('.auth-chip').length,
    noOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1
  }))()`);

  assert.equal(signup.hasForm, true);
  assert.equal(signup.hasName, true);
  assert.equal(signup.hasEmail, true);
  assert.equal(signup.hasPassword, true);
  assert.equal(signup.hasToggle, true);
  assert.equal(signup.hasSubmit, true);
  assert.equal(signup.asides, 1);
  assert.ok(signup.chips >= 2);
  assert.equal(signup.noOverflow, true);

  const user = await createLoggedInUser("render");
  await loginInBrowser(user.email, user.password);
  await waitForBrowser(
    client,
    "document.querySelectorAll('.summary-card').length === 4"
  );

  const dashboard = await client.evaluate(`(() => {
    const bar = document.querySelector('.app-bar');
    const summary = document.querySelector('.summary');
    const banner = document.getElementById('premium-banner');
    return {
      hasForm: Boolean(document.getElementById('expense-form')),
      summaryCards: document.querySelectorAll('.summary-card').length,
      hasAverage: Boolean(document.getElementById('average-amount')),
      hasTopCategory: Boolean(document.getElementById('top-category')),
      hasPremiumBanner: Boolean(banner) && !banner.hidden,
      hasInsights: Boolean(document.getElementById('insights-summary')),
      hasLeaderboard: Boolean(document.getElementById('leaderboard-panel')),
      navGradient: bar ? getComputedStyle(bar).backgroundImage.includes('gradient') : false,
      summaryColumns: summary ? getComputedStyle(summary).gridTemplateColumns.split(' ').length : 0,
      noOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1
    };
  })()`);

  assert.equal(dashboard.hasForm, true);
  assert.equal(dashboard.summaryCards, 4);
  assert.equal(dashboard.hasAverage, true);
  assert.equal(dashboard.hasTopCategory, true);
  assert.equal(dashboard.hasPremiumBanner, true);
  assert.equal(dashboard.hasInsights, true);
  assert.equal(dashboard.hasLeaderboard, true);
  assert.equal(dashboard.navGradient, true);
  assert.ok(dashboard.summaryColumns >= 2);
  assert.equal(dashboard.noOverflow, true);

  const screenshot = await captureScreenshot(client, `01-dashboard-desktop-${runId}.png`);
  t.diagnostic(`desktop dashboard screenshot: ${screenshot}`);
});

test("Test 2: expense CRUD works through the redesigned interface", async (t) => {
  const { client } = chrome;
  const user = await createLoggedInUser("crud");
  await loginInBrowser(user.email, user.password);

  const added = await client.evaluate(`(async () => {
    const setValue = (element, value, eventName) => {
      const prototype = element.tagName === 'SELECT'
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, 'value').set.call(element, value);
      element.dispatchEvent(new Event(eventName, { bubbles: true }));
    };

    setValue(document.getElementById('expense-amount'), '250', 'input');
    setValue(document.getElementById('expense-description'), 'Movie tickets', 'input');
    setValue(document.getElementById('expense-category'), 'Entertainment', 'change');
    document.getElementById('expense-submit').click();

    const startedAt = Date.now();
    while (Date.now() - startedAt < 30000) {
      const status = document.getElementById('expense-status');
      const rows = document.querySelectorAll('#expense-table-body tr').length;
      if (status && !status.hidden && /Expense added successfully/.test(status.textContent) && rows === 1) {
        return {
          message: status.textContent,
          rows,
          total: document.getElementById('total-amount').textContent,
          count: document.getElementById('transaction-count').textContent,
          average: document.getElementById('average-amount').textContent,
          topCategory: document.getElementById('top-category').textContent
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    return null;
  })()`);

  assert.ok(added, "The redesigned form did not add an expense.");
  assert.equal(added.rows, 1);
  assert.equal(added.total, "₹250.00");
  assert.equal(added.count, "1");
  assert.equal(added.average, "₹250.00");
  assert.equal(added.topCategory, "Entertainment");
  t.diagnostic(`add result: ${JSON.stringify(added)}`);

  const modal = await client.evaluate(`(async () => {
    document.querySelector('#expense-table-body .edit-button').click();
    const startedAt = Date.now();
    while (Date.now() - startedAt < 5000) {
      if (document.body.classList.contains('is-editing-expense')) {
        const panel = document.querySelector('.panel--form');
        return {
          title: document.getElementById('add-expense-title').textContent,
          backdropVisible: !document.getElementById('edit-modal-backdrop').hidden,
          closeVisible: !document.getElementById('edit-modal-close').hidden,
          position: getComputedStyle(panel).position,
          amount: document.getElementById('expense-amount').value,
          description: document.getElementById('expense-description').value,
          category: document.getElementById('expense-category').value,
          cancelHidden: document.getElementById('edit-cancel').hidden
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return null;
  })()`);

  assert.ok(modal, "The edit expense modal did not open.");
  assert.equal(modal.title, "Edit expense");
  assert.equal(modal.backdropVisible, true);
  assert.equal(modal.closeVisible, true);
  assert.equal(modal.position, "fixed");
  assert.equal(modal.amount, "250");
  assert.equal(modal.description, "Movie tickets");
  assert.equal(modal.category, "Entertainment");
  assert.equal(modal.cancelHidden, false);

  const modalScreenshot = await captureScreenshot(client, `02-edit-modal-${runId}.png`);
  t.diagnostic(`edit modal screenshot: ${modalScreenshot}`);

  const updated = await client.evaluate(`(async () => {
    const setValue = (element, value, eventName) => {
      const prototype = element.tagName === 'SELECT'
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, 'value').set.call(element, value);
      element.dispatchEvent(new Event(eventName, { bubbles: true }));
    };

    setValue(document.getElementById('expense-amount'), '300', 'input');
    setValue(document.getElementById('expense-description'), 'Movie tickets with friends', 'input');
    setValue(document.getElementById('expense-category'), 'Entertainment', 'change');
    document.getElementById('expense-submit').click();

    const startedAt = Date.now();
    while (Date.now() - startedAt < 30000) {
      const status = document.getElementById('expense-status');
      const rows = document.querySelectorAll('#expense-table-body tr');
      if (
        status && !status.hidden &&
        /Expense updated successfully/.test(status.textContent) &&
        !document.body.classList.contains('is-editing-expense') &&
        rows.length === 1 &&
        rows[0].textContent.includes('₹300.00')
      ) {
        return {
          message: status.textContent,
          total: document.getElementById('total-amount').textContent,
          row: rows[0].textContent
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    return null;
  })()`);

  assert.ok(updated, "The redesigned edit flow did not save the change.");
  assert.equal(updated.total, "₹300.00");
  assert.match(updated.row, /Movie tickets with friends/);
  t.diagnostic(`update result: ${JSON.stringify(updated)}`);

  const deleted = await client.evaluate(`(async () => {
    window.confirm = () => true;
    document.querySelector('#expense-table-body .delete-button').click();

    const startedAt = Date.now();
    while (Date.now() - startedAt < 30000) {
      const status = document.getElementById('expense-status');
      const rows = document.querySelectorAll('#expense-table-body tr').length;
      if (rows === 0 && status && !status.hidden && /Expense deleted successfully/.test(status.textContent)) {
        return {
          message: status.textContent,
          total: document.getElementById('total-amount').textContent,
          count: document.getElementById('transaction-count').textContent,
          emptyVisible: !document.getElementById('empty-state').hidden
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    return null;
  })()`);

  assert.ok(deleted, "The redesigned delete flow did not remove the expense.");
  assert.equal(deleted.total, "₹0.00");
  assert.equal(deleted.count, "0");
  assert.equal(deleted.emptyVisible, true);
  t.diagnostic(`delete result: ${JSON.stringify(deleted)}`);
});

test("Test 3: premium banner and optimized leaderboard render with ranks and progress bars", async (t) => {
  const { client } = chrome;
  const premium = await createLoggedInUser("premium-ui");
  const other = await createLoggedInUser("premium-other");

  await addExpense(premium.jar, {
    amount: "150.00",
    description: "Premium member expense",
    category: "Food",
  });
  await addExpense(other.jar, {
    amount: "900.00",
    description: "Other member expense",
    category: "Shopping",
  });

  await User.update(
    { isPremium: true, premiumActivatedAt: new Date() },
    { where: { id: premium.user.id } }
  );

  await loginInBrowser(premium.email, premium.password);
  await waitForBrowser(
    client,
    "Boolean(document.getElementById('premium-badge')) && !document.getElementById('premium-badge').hidden"
  );
  await waitForBrowser(
    client,
    "Boolean(document.getElementById('leaderboard-button')) && !document.getElementById('leaderboard-button').hidden"
  );

  const premiumState = await client.evaluate(`(() => ({
    bannerVisible: !document.getElementById('premium-banner').hidden,
    bannerPremium: document.getElementById('premium-banner').classList.contains('is-premium'),
    headlineVisible: !document.getElementById('premium-headline').hidden,
    headlineText: document.getElementById('premium-headline').textContent.trim(),
    badgeVisible: !document.getElementById('premium-badge').hidden
  }))()`);

  assert.equal(premiumState.bannerVisible, true);
  assert.equal(premiumState.bannerPremium, true);
  assert.equal(premiumState.headlineVisible, true);
  assert.equal(premiumState.headlineText, "You are a premium user now");
  assert.equal(premiumState.badgeVisible, true);

  const board = await client.evaluate(`(async () => {
    document.getElementById('leaderboard-button').click();
    const startedAt = Date.now();
    while (Date.now() - startedAt < 30000) {
      const rows = [...document.querySelectorAll('#leaderboard-body .leaderboard-row')];
      if (rows.length > 0 && !document.getElementById('leaderboard-panel').hidden) {
        const current = document.querySelector('#leaderboard-body .leaderboard-row.is-current-user');
        const first = rows[0];
        const firstBar = first.querySelector('.leaderboard-progress__bar');
        return {
          rows: rows.length,
          currentUserVisible: Boolean(current),
          progressBars: document.querySelectorAll('#leaderboard-body .leaderboard-progress__bar').length,
          firstRank: first.querySelector('.rank-badge') ? first.querySelector('.rank-badge').textContent.trim() : '',
          firstBarWidth: firstBar ? firstBar.getAttribute('style') || firstBar.style.width : '',
          ariaNow: first.querySelector('.leaderboard-progress')
            ? first.querySelector('.leaderboard-progress').getAttribute('aria-valuenow')
            : '',
          panelVisible: !document.getElementById('leaderboard-panel').hidden
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return null;
  })()`);

  assert.ok(board, "The leaderboard did not render for a premium member.");
  assert.ok(board.rows >= 2);
  assert.equal(board.currentUserVisible, true);
  assert.equal(board.progressBars, board.rows);
  assert.match(board.firstRank, /1/);
  assert.match(board.firstBarWidth, /%/);
  assert.ok(Number(board.ariaNow) > 0);
  assert.equal(board.panelVisible, true);

  const api = await client.evaluate(`(async () => {
    const response = await fetch('/api/premium/leaderboard');
    const body = await response.json();
    return {
      status: response.status,
      count: Array.isArray(body.leaderboard) ? body.leaderboard.length : 0,
      keys: body.leaderboard && body.leaderboard[0] ? Object.keys(body.leaderboard[0]).sort() : []
    };
  })()`);

  assert.equal(api.status, 200);
  assert.ok(api.count >= 2);
  assert.deepEqual(api.keys, ["name", "rank", "totalAmount", "userId"]);

  const screenshot = await captureScreenshot(client, `03-premium-leaderboard-${runId}.png`);
  t.diagnostic(`leaderboard result: ${JSON.stringify(board)}`);
  t.diagnostic(`premium leaderboard screenshot: ${screenshot}`);
});

test("Test 4: real embedded MiniLM categorization and smart expense entry work in the redesigned UI", { timeout: 240000 }, async (t) => {
  const { client } = chrome;
  const user = await createLoggedInUser("ai-ui");
  await loginInBrowser(user.email, user.password);

  await waitForBrowser(
    client,
    "document.getElementById('ai-provider-status').dataset.state === 'online'",
    25000
  );

  const suggestion = await client.evaluate(`(async () => {
    const input = document.getElementById('expense-description');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, "Lunch at Domino's");
    input.dispatchEvent(new Event('input', { bubbles: true }));

    const startedAt = Date.now();
    while (Date.now() - startedAt < 60000) {
      const category = document.getElementById('expense-category').value;
      const badge = document.getElementById('ai-suggested-badge');
      if (category === 'Food' && badge && !badge.hidden && /AI Suggested/i.test(badge.textContent)) {
        return {
          category,
          badge: badge.textContent.trim(),
          provider: document.getElementById('ai-provider-status').dataset.state,
          elapsedMs: Date.now() - startedAt
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return null;
  })()`);

  assert.ok(suggestion, "The redesigned dashboard did not receive a real AI suggestion.");
  assert.equal(suggestion.category, "Food");
  assert.equal(suggestion.badge, "AI Suggested");
  assert.equal(suggestion.provider, "online");
  t.diagnostic(`AI suggestion: ${JSON.stringify(suggestion)}`);

  const smart = await client.evaluate(`(async () => {
    const input = document.getElementById('smart-expense-input');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, "Spent 350 rupees on lunch at Domino's");
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('smart-add-button').click();

    const startedAt = Date.now();
    while (Date.now() - startedAt < 60000) {
      const amount = document.getElementById('expense-amount').value;
      const description = document.getElementById('expense-description').value;
      const category = document.getElementById('expense-category').value;
      const status = document.getElementById('smart-add-status').textContent;
      if (
        amount === '350' &&
        description.toLowerCase().includes('lunch') &&
        category === 'Food' &&
        /filled|AI|Fallback/i.test(status)
      ) {
        return { amount, description, category, status: status.trim() };
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return null;
  })()`);

  assert.ok(smart, "Smart Add did not fill the redesigned expense form.");
  assert.equal(smart.amount, "350");
  assert.equal(smart.category, "Food");
  assert.match(smart.description.toLowerCase(), /lunch/);
  t.diagnostic(`smart entry: ${JSON.stringify(smart)}`);

  const saved = await client.evaluate(`(async () => {
    document.getElementById('expense-submit').click();
    const startedAt = Date.now();
    while (Date.now() - startedAt < 30000) {
      const status = document.getElementById('expense-status');
      const rows = document.querySelectorAll('#expense-table-body tr');
      if (
        status && !status.hidden &&
        /Expense added successfully/.test(status.textContent) &&
        rows.length >= 1
      ) {
        return {
          message: status.textContent,
          total: document.getElementById('total-amount').textContent,
          row: rows[0].textContent
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return null;
  })()`);

  assert.ok(saved, "The AI-assisted expense was not saved.");
  assert.equal(saved.total, "₹350.00");
  assert.match(saved.row, /Food/);

  const screenshot = await captureScreenshot(client, `04-ai-smart-entry-${runId}.png`);
  t.diagnostic(`AI save result: ${JSON.stringify(saved)}`);
  t.diagnostic(`AI dashboard screenshot: ${screenshot}`);
});

test("Test 5: AI insights, provider failure handling and responsive layout work", { timeout: 120000 }, async (t) => {
  const { client } = chrome;
  const user = await createLoggedInUser("insights-ui");

  await addExpense(user.jar, {
    amount: "250.00",
    description: "Team lunch",
    category: "Food",
  });
  await addExpense(user.jar, {
    amount: "100.00",
    description: "Uber ride",
    category: "Travel",
  });

  const originalPredict = minilmProvider.predict;
  minilmProvider.predict = async () => {
    throw new Error("simulated provider outage");
  };
  aiService.clearAiCaches();

  try {
    await loginInBrowser(user.email, user.password);

    const insights = await client.evaluate(`(async () => {
      document.getElementById('generate-insights-button').click();
      const startedAt = Date.now();
      while (Date.now() - startedAt < 30000) {
        const summary = document.getElementById('insights-summary');
        const source = document.getElementById('insights-source');
        const cards = [...document.querySelectorAll('#insights-metrics .insight-metric')];
        if (
          cards.length >= 2 &&
          summary && summary.dataset.source === 'deterministic' &&
          source && !source.hidden
        ) {
          return {
            cards: cards.map((card) => ({
              label: card.querySelector('.insight-metric__label').textContent,
              value: card.querySelector('.insight-metric__value').textContent
            })),
            source: source.textContent.trim(),
            summarySource: summary.dataset.source,
            summary: summary.textContent.trim(),
            button: document.getElementById('generate-insights-button').textContent.trim()
          };
        }
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      return null;
    })()`);

    assert.ok(insights, "AI insights did not render deterministic output.");
    const byLabel = new Map(insights.cards.map((card) => [card.label, card.value]));
    assert.equal(byLabel.get("Total"), "₹350.00");
    assert.equal(byLabel.get("Transactions"), "2");
    assert.equal(insights.summarySource, "deterministic");
    assert.equal(insights.source, "On-device analysis");
    assert.equal(insights.button, "Generate Insights");
    t.diagnostic(`insights fallback: ${JSON.stringify(insights)}`);

    const fallbackSuggestion = await client.evaluate(`(async () => {
      const input = document.getElementById('expense-description');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, "Uber ride to airport");
      input.dispatchEvent(new Event('input', { bubbles: true }));

      const startedAt = Date.now();
      while (Date.now() - startedAt < 30000) {
        const category = document.getElementById('expense-category').value;
        const badge = document.getElementById('ai-suggested-badge');
        if (
          category === 'Travel' &&
          badge && !badge.hidden &&
          /Fallback suggestion/i.test(badge.textContent)
        ) {
          return { category, badge: badge.textContent.trim() };
        }
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      return null;
    })()`);

    assert.ok(fallbackSuggestion, "Provider failure did not fall back gracefully.");
    assert.equal(fallbackSuggestion.category, "Travel");
    assert.equal(fallbackSuggestion.badge, "Fallback suggestion");
    t.diagnostic(`fallback suggestion: ${JSON.stringify(fallbackSuggestion)}`);

    await client.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      mobile: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 450));

    const mobile = await client.evaluate(`(() => {
      const summary = document.querySelector('.summary');
      const grid = document.querySelector('.dashboard-grid');
      const tableHead = document.querySelector('#expense-table thead');
      const row = document.querySelector('#expense-table-body tr');
      const bar = document.querySelector('.app-bar');
      return {
        width: window.innerWidth,
        noOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
        summaryColumns: summary ? getComputedStyle(summary).gridTemplateColumns.split(' ').length : 0,
        gridColumns: grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : 0,
        tableHeadDisplay: tableHead ? getComputedStyle(tableHead).display : '',
        rowDisplay: row ? getComputedStyle(row).display : '',
        appBarWidth: Math.round(bar.getBoundingClientRect().width)
      };
    })()`);

    assert.equal(mobile.width, 390);
    assert.equal(mobile.noOverflow, true);
    assert.equal(mobile.summaryColumns, 1);
    assert.equal(mobile.gridColumns, 1);
    assert.equal(mobile.tableHeadDisplay, "none");
    assert.equal(mobile.rowDisplay, "grid");
    assert.ok(mobile.appBarWidth <= 390);
    t.diagnostic(`mobile layout: ${JSON.stringify(mobile)}`);

    const screenshot = await captureScreenshot(client, `05-mobile-insights-${runId}.png`);
    t.diagnostic(`mobile screenshot: ${screenshot}`);
  } finally {
    minilmProvider.predict = originalPredict;
    aiService.clearAiCaches();
    await chrome.client.send("Emulation.clearDeviceMetricsOverride");
    await chrome.client.send("Emulation.setDeviceMetricsOverride", desktopMetrics);
  }
});
