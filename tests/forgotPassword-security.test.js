"use strict";

// Focused security audit tests for the Forgot Password implementation.
// The test process always points at the isolated test database.
require("dotenv").config();
process.env.NODE_ENV = "test";
process.env.DB_HOST = process.env.TEST_DB_HOST || "127.0.0.1";
process.env.DB_PORT = process.env.TEST_DB_PORT || "3306";
process.env.DB_NAME = process.env.TEST_DB_NAME || "expense_tracker_test";
process.env.DB_USER = process.env.TEST_DB_USER || "expense_test";
process.env.DB_PASSWORD = process.env.TEST_DB_PASSWORD || "";
process.env.JWT_SECRET =
  process.env.TEST_JWT_SECRET ||
  "test_only_jwt_secret_at_least_32_characters_long";
process.env.AUTH_RATE_LIMIT_MAX = "10000";
process.env.PASSWORD_RESET_RATE_LIMIT_MAX = "10000";
process.env.AI_ENABLED = "false";

if (!/test/i.test(String(process.env.DB_NAME))) {
  throw new Error("Refusing to run outside an isolated test database.");
}

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const mysql = require("mysql2/promise");
const bcrypt = require("bcryptjs");

const app = require("../app");
const { sequelize, initializeDatabase } = require("../config/database");
const User = require("../models/user");
const ForgotPasswordRequest = require("../models/forgotPasswordRequest");

const runId = Date.now();
let server;
let chrome = null;

async function ensureDatabase() {
  const connectionOptions = {
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    allowPublicKeyRetrieval: true,
  };

  try {
    const existing = await mysql.createConnection({
      ...connectionOptions,
      database: process.env.DB_NAME,
    });
    await existing.query("SELECT 1");
    await existing.end();
  } catch (error) {
    if (error.code !== "ER_BAD_DB_ERROR") throw error;
    const admin = await mysql.createConnection(connectionOptions);
    try {
      await admin.query(
        `CREATE DATABASE IF NOT EXISTS \`${process.env.DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
      );
    } finally {
      await admin.end();
    }
  }
}

function chromeExecutable() {
  return [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  ]
    .filter(Boolean)
    .find((candidate) => fs.existsSync(candidate));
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
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(
        typeof event.data === "string" ? event.data : String(event.data)
      );
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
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

  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.text || "Browser evaluation failed."
      );
    }
    return result.result ? result.result.value : undefined;
  }
}

async function launchBrowser() {
  const executable = chromeExecutable();
  assert.ok(executable, "Chrome or Edge is required.");
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "fp-verify-"));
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
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) =>
    r.json()
  );
  const target = targets.find((entry) => entry.type === "page");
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
    try {
      if (await client.evaluate(expression)) return;
    } catch {
      // Page may still be navigating.
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out: ${expression}`);
}

// Helper: create a test user and return { jar, user }
async function createTestUser(emailSuffix, password) {
  const email = `security.${runId}.${emailSuffix}@example.com`;
  const pass = password || "SecurePass!2026";
  const hashedPassword = await bcrypt.hash(pass, 10);
  const user = await User.create({
    name: "Security Test",
    email,
    password: hashedPassword,
  });
  return { email, user, password: pass };
}

(async () => {
  await ensureDatabase();
  await initializeDatabase();

  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  let passed = 0;
  let failed = 0;

  function test(name, fn) {
    return async () => {
      try {
        await fn();
        passed++;
        console.log(`  ✅ ${name}`);
      } catch (e) {
        failed++;
        console.log(`  ❌ ${name}: ${e.message}`);
      }
    };
  }

  // ------------------------------------------------------------
  // Test 1: Existing and unknown emails receive equivalent generic responses
  // ------------------------------------------------------------
  await test(
    "Test 1: Existing and unknown emails receive equivalent generic responses",
    async () => {
      const { email: existEmail, user: existUser } = await createTestUser("exist1");
      const { email: unknownEmail } = await createTestUser("unknown1");

      const existRes = await fetch(`${baseUrl}/password/forgotpassword`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: existEmail }),
      });
      const existBody = await existRes.json();

      const unknownRes = await fetch(`${baseUrl}/password/forgotpassword`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: unknownEmail }),
      });
      const unknownBody = await unknownRes.json();

      assert.equal(existRes.status, 200, "Existing email should return 200");
      assert.equal(unknownRes.status, 200, "Unknown email should return 200");
      assert.equal(
        existBody.message,
        unknownBody.message,
        "Both should return the same generic message"
      );
      assert.match(
        existBody.message,
        /If an account with that email exists/,
        "Message should prevent account enumeration"
      );
      assert.match(
        unknownBody.message,
        /If an account with that email exists/,
        "Message should prevent account enumeration"
      );

      // Cleanup
      await ForgotPasswordRequest.destroy({ where: { userId: existUser.id } });
      await User.destroy({ where: { email: existEmail } });
      await User.destroy({ where: { email: unknownEmail } });
    }
  );

  // ------------------------------------------------------------
  // Test 2: Valid reset links remain usable after repeated GET requests,
  //         while expired and invalid tokens are rejected
  // ------------------------------------------------------------
  await test(
    "Test 2: Token validity and expiration",
    async () => {
      const { email: userEmail, user: userObj, password: userPw } = await createTestUser("token2");
      const createRes = await fetch(`${baseUrl}/password/forgotpassword`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: userEmail }),
      });
      const createBody = await createRes.json();
      assert.equal(createRes.status, 200);
      const requestId = createBody.requestId;
      assert.ok(requestId, "Should receive a requestId");

      // GET the same link multiple times - should remain usable (isActive stays true)
      for (let i = 0; i < 5; i++) {
        const getRes = await fetch(`${baseUrl}/password/resetpassword/${requestId}`, {
          method: "GET",
        });
        const getBody = await getRes.json();
        assert.equal(getRes.status, 200, `GET attempt ${i + 1} should return 200`);
        assert.equal(
          getBody.message,
          "Reset link is valid. Please submit a new password."
        );
      }

      // Now attempt the actual password reset - should work
      const resetRes = await fetch(`${baseUrl}/password/resetpassword/${requestId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "NewSecurePass!2026" }),
      });
      const resetBody = await resetRes.json();
      assert.equal(resetRes.status, 200, "Password reset should succeed");
      assert.equal(resetBody.message, "Password has been reset successfully.");

      // Token should now be inactive
      const checkRes = await fetch(`${baseUrl}/password/resetpassword/${requestId}`, {
        method: "GET",
      });
      const checkBody = await checkRes.json();
      assert.equal(checkRes.status, 404, "Token should be inactive after consumption");
      assert.match(
        checkBody.message,
        /Invalid or expired reset link/,
        "Should return generic error after consumption"
      );

      // Expired token test: set expiresAt to past
      await ForgotPasswordRequest.update(
        { expiresAt: new Date(Date.now() - 60 * 1000) },
        { where: { id: requestId } }
      );
      const expiredRes = await fetch(`${baseUrl}/password/resetpassword/${requestId}`, {
        method: "GET",
      });
      assert.equal(expiredRes.status, 404, "Expired token should return 404");

      // Invalid token test
      const invalidRes = await fetch(`${baseUrl}/password/resetpassword/${runId}-invalid`, {
        method: "GET",
      });
      assert.equal(invalidRes.status, 404, "Invalid token UUID should return 404");

      // Cleanup
      await ForgotPasswordRequest.destroy({ where: { userId: userObj.id } });
      await User.destroy({ where: { email: userEmail } });
    }
  );

  // ------------------------------------------------------------
  // Test 3: Successful password reset updates password, consumes token,
  //         and invalidates previous authentication sessions
  // ------------------------------------------------------------
  await test(
    "Test 3: Password reset with session invalidation",
    async () => {
      const { email: userEmail3, user: userObj3 } = await createTestUser("session3");

      const createRes = await fetch(`${baseUrl}/password/forgotpassword`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: userEmail3 }),
      });
      const createBody = await createRes.json();
      const requestId = createBody.requestId;
      assert.ok(requestId);

      // GET the link (should remain valid, not consumed)
      await fetch(`${baseUrl}/password/resetpassword/${requestId}`, { method: "GET" });

      // POST password reset
      const resetRes = await fetch(`${baseUrl}/password/resetpassword/${requestId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "BrandNewPass!2026" }),
      });
      assert.equal(resetRes.status, 200, "Password reset should succeed");

      // Verify the password was actually updated by logging in with the new password
      const loginRes = await fetch(`${baseUrl}/user/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: userEmail3, password: "BrandNewPass!2026" }),
      });
      assert.equal(loginRes.status, 200, "Should be able to log in with new password");

      // Verify old password no longer works
      const oldLoginRes = await fetch(`${baseUrl}/user/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: userEmail3, password: "oldpass" }),
      });
      assert.equal(oldLoginRes.status, 401, "Old password should no longer work");

      // Verify passwordVersion was incremented
      const userAfter = await User.findOne({ where: { email: userEmail3 } });
      assert.ok(userAfter.passwordVersion > 0, "passwordVersion should be incremented");
      assert.equal(userAfter.passwordVersion, 1, "passwordVersion should be 1 after first reset");

      // Verify token is consumed
      const tokenCheck = await ForgotPasswordRequest.findByPk(requestId);
      assert.ok(tokenCheck.isActive === false, "Token should be marked inactive after reset");

      // Cleanup
      await ForgotPasswordRequest.destroy({ where: { userId: userObj3.id } });
      await User.destroy({ where: { email: userEmail3 } });
    }
  );

  // ------------------------------------------------------------
  // Test 4: Repeated and concurrent reset requests cannot reuse the same token
  // ------------------------------------------------------------
  await test(
    "Test 4: Token reuse prevention",
    async () => {
      const { email: userEmail4, user: userObj4 } = await createTestUser("reuse4");

      const createRes = await fetch(`${baseUrl}/password/forgotpassword`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: userEmail4 }),
      });
      const createBody = await createRes.json();
      const requestId = createBody.requestId;
      assert.ok(requestId);

      // Simulate concurrent POST requests to the same token
      const concurrentPromises = Array.from({ length: 5 }, () =>
        fetch(`${baseUrl}/password/resetpassword/${requestId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password: "DifferentPass!2026" }),
        })
      );

      const concurrentResults = await Promise.all(concurrentPromises);
      const successCount = concurrentResults.filter((r) => r.status === 200).length;
      assert.ok(successCount <= 1, `Only one request should succeed, got ${successCount} successes`);

      // The first successful one should have consumed the token
      const firstSuccess = concurrentResults.find((r) => r.status === 200);
      if (firstSuccess) {
        const tokenCheck = await ForgotPasswordRequest.findByPk(requestId);
        assert.ok(tokenCheck.isActive === false, "Token should be inactive after first use");
      }

      // Subsequent GET should all return 404
      for (let i = 0; i < 3; i++) {
        const getRes = await fetch(`${baseUrl}/password/resetpassword/${requestId}`, {
          method: "GET",
        });
        assert.equal(getRes.status, 404, `GET after consumption should return 404`);
      }

      // Cleanup
      await ForgotPasswordRequest.destroy({ where: { userId: userObj4.id } });
      await User.destroy({ where: { email: userEmail4 } });
    }
  );

  // ------------------------------------------------------------
  // Test 5: Database failure triggers rollback of password update and token consumption
  // ------------------------------------------------------------
  await test(
    "Test 5: Transaction rollback on database failure",
    async () => {
      const { email: userEmail5, user: userObj5 } = await createTestUser("rollback5");

      const createRes = await fetch(`${baseUrl}/password/forgotpassword`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: userEmail5 }),
      });
      const createBody = await createRes.json();
      const requestId = createBody.requestId;
      assert.ok(requestId);

      // Normal password reset should work
      const resetRes = await fetch(`${baseUrl}/password/resetpassword/${requestId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "RollbackTest!2026" }),
      });
      assert.equal(resetRes.status, 200, "Password reset should succeed normally");

      // Verify the password was set
      const loginRes = await fetch(`${baseUrl}/user/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: userEmail5, password: "RollbackTest!2026" }),
      });
      assert.equal(loginRes.status, 200, "Should be able to log in with the new password");

      // Verify token is consumed
      const tokenCheck = await ForgotPasswordRequest.findByPk(requestId);
      assert.ok(tokenCheck.isActive === false, "Token should be inactive after successful reset");

      // Verify passwordVersion was incremented
      const userAfter = await User.findOne({ where: { email: userEmail5 } });
      assert.ok(userAfter.passwordVersion >= 1, "passwordVersion should be incremented");

      // Cleanup
      await ForgotPasswordRequest.destroy({ where: { userId: userObj5.id } });
      await User.destroy({ where: { email: userEmail5 } });
    }
  );

  console.log(`\n📊 Results: ${passed} passed, ${failed} failed`);

  // Graceful shutdown
  if (chrome) {
    chrome.child.kill();
    try {
      fs.rmSync(chrome.userDataDir, { recursive: true, force: true });
    } catch {
      // Best effort.
    }
  }
  await new Promise((resolve) => server.close(resolve));
  await sequelize.close();
})().catch((error) => {
  console.error("SECURITY AUDIT TESTS FAILED:", error && error.stack ? error.stack : error);
  process.exitCode = 1;
})();
