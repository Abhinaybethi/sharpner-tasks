"use strict";

// Focused security tests for the password-recovery implementation.
// The test process always points at the isolated test database and never
// sends real email (the mail service is replaced below).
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
process.env.MAIL_TRANSPORT = "console";

if (!/test/i.test(String(process.env.DB_NAME))) {
  throw new Error("Refusing to run outside an isolated test database.");
}

const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const mysql = require("mysql2/promise");

const app = require("../app");
const { sequelize, initializeDatabase } = require("../config/database");
const User = require("../models/user");
const {
  ForgotPasswordRequest,
} = require("../models/forgotPasswordRequest");
const mailService = require("../services/mailService");

const runId = Date.now();
const GENERIC_MESSAGE =
  "If an account with that email exists, a reset link has been sent.";

// Never send real email from tests. The controller calls this module method,
// so replacing it captures each generated reset URL without touching Brevo.
const resetEmails = new Map();
mailService.sendPasswordResetEmail = async ({
  to,
  name,
  resetUrl,
  expiresInMinutes,
}) => {
  resetEmails.set(String(to || "").toLowerCase(), {
    name,
    resetUrl,
    expiresInMinutes,
  });
  return { delivered: false, transport: "test" };
};

let server;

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

function createTestUser(emailSuffix, password) {
  const email = `security.${runId}.${emailSuffix}@example.com`;
  const pass = password || "SecurePass!2026";
  return (async () => {
    const hashedPassword = await bcrypt.hash(pass, 10);
    const user = await User.create({
      name: "Security Test",
      email,
      password: hashedPassword,
    });
    return { email, user, password: pass };
  })();
}

function parseResetUrl(resetUrl) {
  const url = new URL(resetUrl);
  const match = url.pathname.match(/^\/password\/reset\/([^/]+)$/);
  assert.ok(match, `Unexpected reset URL path: ${url.pathname}`);

  return {
    requestId: decodeURIComponent(match[1]),
    token: url.searchParams.get("token"),
  };
}

function tokenCookie(response) {
  const setCookies =
    typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [];
  const raw = setCookies.find((entry) => /^token=/i.test(entry)) ||
    response.headers.get("set-cookie") ||
    "";
  const match = raw.match(/token=[^;]+/i);
  return match ? match[0] : "";
}

async function readJson(response) {
  return response.json().catch(() => ({}));
}

(async () => {
  await ensureDatabase();
  await initializeDatabase();

  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  async function requestReset(email) {
    resetEmails.delete(String(email).toLowerCase());

    const response = await fetch(`${baseUrl}/password/forgotpassword`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    const body = await readJson(response);

    assert.equal(response.status, 200);
    assert.equal(body.message, GENERIC_MESSAGE);
    assert.ok(
      !Object.prototype.hasOwnProperty.call(body, "requestId"),
      "The API must not expose the reset request id"
    );

    const entry = resetEmails.get(String(email).toLowerCase());
    assert.ok(entry, "A password reset email should have been generated");

    return { body, entry, ...parseResetUrl(entry.resetUrl) };
  }

  async function consumeReset({ requestId, token }, password, extra = {}) {
    return fetch(`${baseUrl}/password/resetpassword/${requestId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, password, confirmPassword: password, ...extra }),
    });
  }

  let passed = 0;
  let failed = 0;

  async function test(name, fn) {
    try {
      await fn();
      passed++;
      console.log(`  ✅ ${name}`);
    } catch (error) {
      failed++;
      console.log(`  ❌ ${name}: ${error.message}`);
    }
  }

  // ------------------------------------------------------------
  // Test 1: Existing and unknown emails receive equivalent generic responses
  // ------------------------------------------------------------
  await test(
    "Test 1: Existing and unknown emails receive equivalent generic responses",
    async () => {
      const { email: existEmail, user: existUser } = await createTestUser(
        "exist1"
      );
      const unknownEmail = `security.${runId}.missing1@example.com`;

      resetEmails.delete(existEmail);
      const existRes = await fetch(`${baseUrl}/password/forgotpassword`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: existEmail }),
      });
      const existBody = await readJson(existRes);

      resetEmails.delete(unknownEmail);
      const unknownRes = await fetch(`${baseUrl}/password/forgotpassword`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: unknownEmail }),
      });
      const unknownBody = await readJson(unknownRes);

      assert.equal(existRes.status, 200, "Existing email should return 200");
      assert.equal(unknownRes.status, 200, "Unknown email should return 200");
      assert.equal(
        existBody.message,
        unknownBody.message,
        "Both should return the same generic message"
      );
      assert.equal(existBody.message, GENERIC_MESSAGE);
      assert.ok(
        !Object.prototype.hasOwnProperty.call(existBody, "requestId"),
        "Existing-email response must not expose a request id"
      );
      assert.ok(
        resetEmails.has(existEmail),
        "Existing address should trigger an email"
      );
      assert.ok(
        !resetEmails.has(unknownEmail),
        "Unknown address should not trigger an email"
      );

      // Cleanup
      await ForgotPasswordRequest.destroy({ where: { userId: existUser.id } });
      await User.destroy({ where: { email: existEmail } });
      await User.destroy({ where: { email: unknownEmail } });
      resetEmails.delete(existEmail);
      resetEmails.delete(unknownEmail);
    }
  );

  // ------------------------------------------------------------
  // Test 2: Valid links require the token, tolerate repeated GETs, and
  //         expired links are rejected for both GET and POST
  // ------------------------------------------------------------
  await test(
    "Test 2: Token validity and expiration",
    async () => {
      const { email: userEmail, user: userObj } = await createTestUser(
        "token2"
      );
      const { requestId, token } = await requestReset(userEmail);

      // GET the same link multiple times - should remain usable.
      for (let i = 0; i < 5; i++) {
        const getRes = await fetch(
          `${baseUrl}/password/resetpassword/${requestId}?token=${encodeURIComponent(
            token
          )}`,
          { method: "GET" }
        );
        const getBody = await readJson(getRes);
        assert.equal(
          getRes.status,
          200,
          `GET attempt ${i + 1} should return 200`
        );
        assert.equal(
          getBody.message,
          "Reset link is valid. Please submit a new password."
        );
      }

      // The request id alone must not authorize the link.
      const noTokenRes = await fetch(
        `${baseUrl}/password/resetpassword/${requestId}`,
        { method: "GET" }
      );
      assert.equal(noTokenRes.status, 404, "Missing token should return 404");

      const wrongTokenRes = await fetch(
        `${baseUrl}/password/resetpassword/${requestId}?token=${"A".repeat(
          44
        )}`,
        { method: "GET" }
      );
      assert.equal(wrongTokenRes.status, 404, "Wrong token should return 404");

      // Reset with the correct token should succeed.
      const resetRes = await consumeReset(
        { requestId, token },
        "NewSecurePass!2026"
      );
      const resetBody = await readJson(resetRes);
      assert.equal(resetRes.status, 200, "Password reset should succeed");
      assert.equal(
        resetBody.message,
        "Password has been reset successfully."
      );

      // Token should now be inactive.
      const checkRes = await fetch(
        `${baseUrl}/password/resetpassword/${requestId}?token=${encodeURIComponent(
          token
        )}`,
        { method: "GET" }
      );
      assert.equal(
        checkRes.status,
        404,
        "Token should be inactive after consumption"
      );

      // Expired token: fresh request, then move expiresAt into the past.
      const expired = await requestReset(userEmail);
      await ForgotPasswordRequest.update(
        { expiresAt: new Date(Date.now() - 60 * 1000) },
        { where: { id: expired.requestId } }
      );

      const expiredGet = await fetch(
        `${baseUrl}/password/resetpassword/${
          expired.requestId
        }?token=${encodeURIComponent(expired.token)}`
      );
      assert.equal(expiredGet.status, 404, "Expired GET should return 404");

      const expiredPost = await consumeReset(expired, "ExpiredLink!2026");
      assert.equal(expiredPost.status, 404, "Expired POST should return 404");

      // Invalid request id.
      const invalidRes = await fetch(
        `${baseUrl}/password/resetpassword/${runId}-invalid?token=abc`,
        { method: "GET" }
      );
      assert.equal(
        invalidRes.status,
        404,
        "Invalid token UUID should return 404"
      );

      // Cleanup
      await ForgotPasswordRequest.destroy({ where: { userId: userObj.id } });
      await User.destroy({ where: { email: userEmail } });
      resetEmails.delete(userEmail);
    }
  );

  // ------------------------------------------------------------
  // Test 3: Successful reset updates the password, consumes the token,
  //         and rejects previously issued JWTs
  // ------------------------------------------------------------
  await test(
    "Test 3: Password reset with session invalidation",
    async () => {
      const {
        email: userEmail3,
        user: userObj3,
        password: originalPassword,
      } = await createTestUser("session3");

      // Establish a real pre-reset session.
      const preLogin = await fetch(`${baseUrl}/user/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: userEmail3,
          password: originalPassword,
        }),
      });
      assert.equal(preLogin.status, 200, "Pre-reset login should succeed");
      const oldCookie = tokenCookie(preLogin);
      assert.ok(oldCookie, "Login should set a token cookie");

      const meBefore = await fetch(`${baseUrl}/api/me`, {
        headers: { Cookie: oldCookie },
      });
      assert.equal(meBefore.status, 200, "Pre-reset JWT should be valid");

      const { requestId, token } = await requestReset(userEmail3);

      const getRes = await fetch(
        `${baseUrl}/password/resetpassword/${requestId}?token=${encodeURIComponent(
          token
        )}`
      );
      assert.equal(getRes.status, 200);

      const resetRes = await consumeReset(
        { requestId, token },
        "BrandNewPass!2026"
      );
      assert.equal(resetRes.status, 200, "Password reset should succeed");

      // New password works.
      const loginRes = await fetch(`${baseUrl}/user/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: userEmail3,
          password: "BrandNewPass!2026",
        }),
      });
      assert.equal(
        loginRes.status,
        200,
        "Should be able to log in with new password"
      );

      // Old password no longer works.
      const oldLoginRes = await fetch(`${baseUrl}/user/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: userEmail3,
          password: originalPassword,
        }),
      });
      assert.equal(
        oldLoginRes.status,
        401,
        "Old password should no longer work"
      );

      // Previously issued JWT is rejected immediately.
      const meAfter = await fetch(`${baseUrl}/api/me`, {
        headers: { Cookie: oldCookie },
      });
      assert.equal(
        meAfter.status,
        401,
        "Pre-reset JWT should be rejected after passwordVersion increments"
      );

      const userAfter = await User.findOne({ where: { email: userEmail3 } });
      assert.equal(
        userAfter.passwordVersion,
        1,
        "passwordVersion should be 1 after first reset"
      );

      const tokenCheck = await ForgotPasswordRequest.findByPk(requestId);
      assert.equal(
        tokenCheck.isActive,
        false,
        "Token should be marked inactive after reset"
      );

      // Cleanup
      await ForgotPasswordRequest.destroy({ where: { userId: userObj3.id } });
      await User.destroy({ where: { email: userEmail3 } });
      resetEmails.delete(userEmail3);
    }
  );

  // ------------------------------------------------------------
  // Test 4: Repeated and concurrent reset requests cannot reuse a token
  // ------------------------------------------------------------
  await test(
    "Test 4: Token reuse prevention",
    async () => {
      const { email: userEmail4, user: userObj4 } = await createTestUser(
        "reuse4"
      );
      const { requestId, token } = await requestReset(userEmail4);

      const concurrentResults = await Promise.all(
        Array.from({ length: 5 }, () =>
          consumeReset({ requestId, token }, "DifferentPass!2026")
        )
      );
      const successCount = concurrentResults.filter(
        (result) => result.status === 200
      ).length;
      assert.ok(
        successCount <= 1,
        `Only one request should succeed, got ${successCount} successes`
      );

      const tokenCheck = await ForgotPasswordRequest.findByPk(requestId);
      assert.equal(
        tokenCheck.isActive,
        false,
        "Token should be inactive after first use"
      );

      for (let i = 0; i < 3; i++) {
        const getRes = await fetch(
          `${baseUrl}/password/resetpassword/${requestId}?token=${encodeURIComponent(
            token
          )}`
        );
        assert.equal(
          getRes.status,
          404,
          "GET after consumption should return 404"
        );
      }

      // Cleanup
      await ForgotPasswordRequest.destroy({ where: { userId: userObj4.id } });
      await User.destroy({ where: { email: userEmail4 } });
      resetEmails.delete(userEmail4);
    }
  );

  // ------------------------------------------------------------
  // Test 5: Missing/wrong token cannot change the password, and successful
  //         resets leave the account usable
  // ------------------------------------------------------------
  await test(
    "Test 5: Wrong token rejected and transaction commits on success",
    async () => {
      const {
        email: userEmail5,
        user: userObj5,
        password: originalPassword5,
      } = await createTestUser("rollback5");
      const { requestId, token } = await requestReset(userEmail5);

      const wrongToken = await consumeReset(
        { requestId, token: "B".repeat(44) },
        "WrongToken!2026"
      );
      assert.equal(
        wrongToken.status,
        404,
        "Wrong token must not authorize a reset"
      );

      const noToken = await fetch(
        `${baseUrl}/password/resetpassword/${requestId}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password: "NoToken!2026" }),
        }
      );
      assert.equal(noToken.status, 404, "Missing token must return 404");

      // Original password still works after the rejected attempts.
      const originalLogin = await fetch(`${baseUrl}/user/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: userEmail5,
          password: originalPassword5,
        }),
      });
      assert.equal(
        originalLogin.status,
        200,
        "Rejected attempts must not change the password"
      );

      const resetRes = await consumeReset(
        { requestId, token },
        "RollbackTest!2026"
      );
      assert.equal(
        resetRes.status,
        200,
        "Password reset should succeed normally"
      );

      const loginRes = await fetch(`${baseUrl}/user/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: userEmail5,
          password: "RollbackTest!2026",
        }),
      });
      assert.equal(
        loginRes.status,
        200,
        "Should be able to log in with the new password"
      );

      const tokenCheck = await ForgotPasswordRequest.findByPk(requestId);
      assert.equal(
        tokenCheck.isActive,
        false,
        "Token should be inactive after successful reset"
      );

      const userAfter = await User.findOne({ where: { email: userEmail5 } });
      assert.ok(
        userAfter.passwordVersion >= 1,
        "passwordVersion should be incremented"
      );

      // Cleanup
      await ForgotPasswordRequest.destroy({ where: { userId: userObj5.id } });
      await User.destroy({ where: { email: userEmail5 } });
      resetEmails.delete(userEmail5);
    }
  );

  // ------------------------------------------------------------
  // Test 6: Confirmation mismatch is rejected without consuming the token
  // ------------------------------------------------------------
  await test(
    "Test 6: Confirmation mismatch rejected",
    async () => {
      const { email: userEmail6, user: userObj6 } = await createTestUser(
        "confirm6"
      );
      const { requestId, token } = await requestReset(userEmail6);

      const mismatch = await consumeReset({ requestId, token }, "NewPass!2026", {
        confirmPassword: "DifferentPass!2026",
      });
      assert.equal(mismatch.status, 400);
      assert.equal((await readJson(mismatch)).message, "Passwords do not match.");

      // The token was not consumed by the rejected request.
      const stillValid = await fetch(
        `${baseUrl}/password/resetpassword/${requestId}?token=${encodeURIComponent(
          token
        )}`
      );
      assert.equal(stillValid.status, 200);

      const ok = await consumeReset({ requestId, token }, "NewPass!2026");
      assert.equal(ok.status, 200);

      // Cleanup
      await ForgotPasswordRequest.destroy({ where: { userId: userObj6.id } });
      await User.destroy({ where: { email: userEmail6 } });
      resetEmails.delete(userEmail6);
    }
  );

  // ------------------------------------------------------------
  // Test 7: The HTML reset page is served and contains both password fields
  // ------------------------------------------------------------
  await test(
    "Test 7: HTML password-reset page is served",
    async () => {
      const { email: userEmail7, user: userObj7 } = await createTestUser(
        "page7"
      );
      const { requestId, token } = await requestReset(userEmail7);

      const pageRes = await fetch(
        `${baseUrl}/password/reset/${requestId}?token=${encodeURIComponent(
          token
        )}`
      );
      const html = await pageRes.text();

      assert.equal(pageRes.status, 200);
      assert.match(
        pageRes.headers.get("content-type") || "",
        /text\/html/
      );
      assert.match(pageRes.headers.get("cache-control") || "", /no-store/);
      assert.match(html, /id="reset-form"/);
      assert.match(html, /id="reset-password"/);
      assert.match(html, /id="reset-confirm-password"/);
      assert.match(html, /type="password"/);
      assert.match(html, /\/js\/reset-password\.js/);
      assert.match(html, /\/css\/reset-password\.css/);

      // Cleanup
      await ForgotPasswordRequest.destroy({ where: { userId: userObj7.id } });
      await User.destroy({ where: { email: userEmail7 } });
      resetEmails.delete(userEmail7);
    }
  );

  // ------------------------------------------------------------
  // Test 8: The email template contains the secure reset URL, never the raw
  //         token in any API response, and uses the expected subject
  // ------------------------------------------------------------
  await test(
    "Test 8: Reset email template contains the clickable link",
    async () => {
      const { email: userEmail8, user: userObj8 } = await createTestUser(
        "email8"
      );
      const { requestId, token, entry } = await requestReset(userEmail8);

      assert.match(entry.resetUrl, /^http:\/\//);
      assert.match(entry.resetUrl, /\/password\/reset\//);
      assert.equal(entry.expiresInMinutes, 15);

      const mail = mailService.buildPasswordResetEmail({
        name: "Security Test",
        resetUrl: entry.resetUrl,
        expiresInMinutes: 15,
      });
      assert.equal(mail.subject, "Reset your Expense Tracker password");
      assert.ok(mail.textContent.includes(entry.resetUrl));
      assert.ok(mail.htmlContent.includes(`href="${entry.resetUrl}"`));
      assert.ok(mail.htmlContent.includes("Reset my password"));
      assert.ok(mail.textContent.includes("15 minutes"));

      // The reset API response must not echo the token or request id.
      const validResponse = await fetch(
        `${baseUrl}/password/resetpassword/${requestId}?token=${encodeURIComponent(
          token
        )}`
      );
      const validBody = await readJson(validResponse);
      assert.equal(validResponse.status, 200);
      assert.ok(!JSON.stringify(validBody).includes(token));
      assert.ok(!JSON.stringify(validBody).includes(requestId));

      // Cleanup
      await ForgotPasswordRequest.destroy({ where: { userId: userObj8.id } });
      await User.destroy({ where: { email: userEmail8 } });
      resetEmails.delete(userEmail8);
    }
  );

  console.log(`\n📊 Results: ${passed} passed, ${failed} failed`);

  await new Promise((resolve) => server.close(resolve));
  await sequelize.close();

  if (failed > 0) {
    process.exitCode = 1;
  }
})().catch((error) => {
  console.error(
    "SECURITY TESTS FAILED:",
    error && error.stack ? error.stack : error
  );
  process.exitCode = 1;
});
