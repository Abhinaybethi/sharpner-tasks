# Expense Tracker — Live End-to-End Verification Report

- **Date:** 2026-12-06
- **Application:** `expense-tracker` (Node.js/Express + Sequelize/MySQL + local MiniLM)
- **Server under test:** `http://localhost:3000` (`npm start`), PID 21340, started 16:54:16 local
- **Uptime check:** still listening on port 3000 and `Responding = True` after the 65 s wait
- **Database:** MySQL `expense_tracker`
- **Payments environment:** Cashfree **SANDBOX** only (`environment: SANDBOX`)
- **Test accounts:** dedicated throwaway accounts (`*@example.test`); no personal account or data was touched

This report records **actual** requests, responses, timings, browser behaviour and database
state. Nothing is estimated or fabricated. Items that could not be completed are marked
`BLOCKED` or `NOT IMPLEMENTED` rather than being reported as passing.

---

## 1. Result summary

| Suite | Checks | Result |
|---|---|---|
| `qa_crud` — signup/login/CRUD/isolation/validation/logout | 45 | 45 / 45 PASS |
| `qa_ai` — MiniLM init, categorization, parsing, insights, cache | 18 | 18 / 18 PASS |
| `qa_reset` — forgot/reset password, token lifecycle, session invalidation | 14 | 14 / 14 PASS |
| `qa_premium` — Cashfree SANDBOX order lifecycle + access control | 10 | 10 / 10 PASS |
| `qa_ai_off` — full CRUD with AI disabled + graceful fallback | 10 | 10 / 10 PASS |
| `qa_ratelimit` — production-default auth + reset limiter | 2 | 2 / 2 PASS |
| `qa_final` — smoke test on the final committed code | 8 | 8 / 8 PASS |
| **Total** | **107** | **107 / 107 PASS** |

Additional live checks (not counted in the 107): browser UI add/edit/delete + reload
persistence, real Cashfree SANDBOX checkout + simulator payment, explicit
"total returns to ₹0" DB check, and process uptime.

Fixed defects found during this run (details in §9): **5 root causes across 6 files**.

Not completed / not present in the product: **real email delivery** and the **HTML password
reset page** (`BLOCKED` / `NOT IMPLEMENTED`; see §8).

---

## 2. Core CRUD flow (Account A, ₹ amounts)

Account A: `qa.a.…@example.test` (id 421). Request timings are the measured server round trips.

| # | Operation | Method / Endpoint | Status | Time | Sanitized response | DB verification | Result |
|---|---|---|---|---|---|---|---|
| 1 | Signup | `POST /user/signup` | 201 | 86 ms | `{ "message": "User created successfully" }` | user row created; `is_premium=0`, `total=0.00`, bcrypt `$2b$10$…` | PASS |
| 2 | Login | `POST /user/login` | 200 | 69 ms | `{ "message": "Login successful", "user": { id: 421, … } }` | — | PASS |
| 3 | Add ₹500 (Groceries/Food) | `POST /expense/add-expense` | 201 | 14 ms | `{ "message": "Expense added successfully.", "expense": { id: 253, amount: 500, … } }` | `rows=3, storedTotal=1750.00` after 3 adds | PASS |
| 4 | GET expenses | `GET /expense/get-expenses` | 200 | 4 ms | `{ "count": 3, "total": 1750 }` | — | PASS |
| 5 | PATCH ₹500 → ₹750 | `PATCH /expense/update-expense/253` | 200 | 14 ms | `{ "message": "Expense partially updated successfully.", "expense": { id: 253, amount: 750 } }` | `rows=3, storedTotal=2000.00` (no duplicate row) | PASS |
| 6 | PUT ₹1000 → ₹1200 | `PUT /expense/update-expense/254` | 200 | 14 ms | `{ "message": "Expense updated successfully.", "expense": { id: 254, amount: 1200, description: "Electricity bill revised" } }` | `rows=3, storedTotal=2200.00` | PASS |
| 7 | DELETE ₹250 | `DELETE /expense/delete-expense/255` | 200 | 13 ms | `{ "message": "Expense deleted successfully." }` | `rows=2, storedTotal=1950.00, SUM=1950` | PASS |
| 8 | Repeat DELETE (idempotency) | `DELETE /expense/delete-expense/255` | 404 | 4 ms | `{ "message": "Expense not found." }` | total unchanged (no double deduction) | PASS |

**Cross-user isolation:** Account B saw `count: 0`, and `PATCH`/`DELETE` of A's expense
returned `404 Expense not found.` (PASS). **Validation:** negative, zero and malformed
amounts, missing description and invalid category all returned `400` (PASS). Invalid CSRF
returned `403`; unauthenticated add returned `401` (PASS). DB was unchanged after all
rejected operations (`rows=2, storedTotal=1950.00`).

**Zero-total path (Account B):** after login, `POST /expense/add-expense` (₹500) → DB
`total_expense = 500.00`; `DELETE /expense/delete-expense/261` → DB `total_expense = 0.00`,
`rows = 0`. **PASS.**

**Logout:** `POST /user/logout` → 200; subsequent `GET /api/me` → `401 Authentication required.` **PASS.**

---

## 3. Browser UI verification (real Chromium tab)

The in-app browser drove `http://localhost:3000` against the running server.

| Check | Observed | Result |
|---|---|---|
| Dashboard renders real data | `TOTAL SPENT ₹1950.00`, `TRANSACTIONS 2`, avg `₹975.00`, 2 table rows, `AI Online · MiniLM` | PASS |
| Browser console errors | **0** after fixes (initially a syntax error → see §9) | PASS |
| AI smart-add | Input "Spent 300 rupees on Uber ride to airport" filled amount `300`, description `Uber ride to airport`, category `Travel`, badge `AI Suggested` | PASS |
| Add expense via UI | 3 rows, total `₹2250.00`, status "Expense added successfully." | PASS |
| Reload persistence | After page reload still 3 rows, `₹2250.00`, row present | PASS |
| Delete via UI (confirm dialog) | Accepted dialog → 2 rows, `₹1950.00`, "Expense deleted successfully.", row gone | PASS |
| Forgot-password panel | `POST /password/forgotpassword` → HTTP 200, success message shown, 0 console errors | PASS |
| Cashfree checkout | `POST /api/premium/orders` → 201; Cashfree SDK loaded; checkout iframe `sandbox.cashfree.com/checkout` rendered (merchant `testMerchantName`, test UPI/card options) | PASS |
| Sandbox payment | Cashfree **Simulator** (explicitly "no actual debit occurs"), OTP `111000`, status `SUCCESS` | PASS (sandbox) |

DB after the browser add/delete cycle: two expenses remain (id 253 ₹750, id 254 ₹1200),
`total_expense = 1950.00`.

---

## 4. MiniLM local AI

Reported by `GET /ai/status`:

| Field | Value |
|---|---|
| Provider / model | `minilm` / `Xenova/all-MiniLM-L6-v2` |
| dtype / device | `q8` / `cpu` |
| Embedding dimensions | 384 |
| Warm-up time | 1396 ms (1396–1414 ms across restarts) |
| Warm inference latency | 5 ms (`lastLatencyMs`), 3–6 ms per request |
| Model size / files | 23,685,047 bytes (~22.6 MB) / 4 files |
| Inference count this run | 12 |
| State | `ready` |

**Categorization — real inference, `source=ai`** (8 descriptions):

| Description | Predicted | Expected | Notes |
|---|---|---|---|
| "Paid electricity bill" | Utilities | Utilities | confident |
| "Uber ride to office" | Travel | Travel | confident |
| "Purchased medicines" | Healthcare | Healthcare | confident |
| "Monthly house rent" | Rent | Rent | confident |
| "Dinner at restaurant" | Food | Food | confident |
| "Mobile recharge" | Utilities | Utilities | confident |
| "Purchased programming course" | Education | Education | confident |
| "Bought groceries from supermarket" | Shopping | Food* | marked `uncertain=true`, `reason=ambiguous_category` (honest uncertainty, not a failure) |

**Parsing — `POST /ai/parse-expense`, `source=ai`:**

| Input | Amount | Category | Latency |
|---|---|---|---|
| "Spent 250 on groceries" | 250 | Food | 0 ms |
| "Paid 1200 for electricity" | 1200 | Utilities | 1 ms |
| "Bus ticket cost 80" | 80 | Travel | 0 ms |
| "Dinner with friends for 650" | 650 | Food | 0 ms |

**AI insights — `GET /ai/insights`:** `source=deterministic`, transactions 2, total 1950;
summary and category breakdown (Utilities ₹1200, Food ₹750) generated from the app's own
totals, not the model. **Insights cache invalidation:** `POST /expense/add-expense` (→201)
then `/ai/insights` reflected the new total (`1950 → 2000`). PASS.

**AI disabled (`AI_ENABLED=false`, isolated server on :3100):** signup/login and full CRUD
work; `/ai/status` reports `enabled=false, state=disabled, available=false`; categorize and
parse fall back (`source=fallback`, still return sensible results); insights still work
(`source=deterministic`); `POST /ai/corrections` returns `503 AI personalization is
unavailable.` **10/10 PASS** — CRUD is fully functional without AI.

---

## 5. Password reset flow

| # | Operation | Method / Endpoint | Status | Time | Sanitized response | Result |
|---|---|---|---|---|---|---|
| 1 | Unknown email (anti-enumeration) | `POST /password/forgotpassword` | 200 | 9 ms | `{ "message": "If an account with that email exists, a reset link has been sent." }` | PASS |
| 2 | Create reset request | `POST /password/forgotpassword` | 200 | 19 ms | `{ "message": "…reset link has been sent.", "requestId": "<uuid>" }` | PASS |
| 3 | Request row persisted | DB | — | — | `forgot_password_requests` row found for `<requestId>` | PASS |
| 4 | GET reset link valid | `GET /password/resetpassword/<uuid>` | 200 | 9 ms | `{ "message": "Reset link is valid…", "user": { id: 421, … } }` | PASS |
| 5 | Invalid token rejected | `GET /password/resetpassword/<uuid>-invalid` | 404 | 5 ms | `{ "message": "Invalid or expired reset link." }` | PASS |
| 6 | Submit new password | `POST /password/resetpassword/<uuid>` (JSON body `{ password }`) | 200 | 89 ms | `{ "message": "Password has been reset successfully." }` | PASS |
| 7 | Token consumed | `GET /password/resetpassword/<uuid>` | 404 | 3 ms | expired/invalid | PASS |
| 8 | Token reuse rejected | `POST /password/resetpassword/<uuid>` | 404 | 3 ms | expired/invalid | PASS |
| 9 | Old password rejected | `POST /user/login` | 401 | 60 ms | `{ "message": "Invalid email or password." }` | PASS |
| 10 | New password accepted | `POST /user/login` | 200 | 74 ms | login success | PASS |
| 11 | Previously issued JWT rejected | `GET /api/me` (old cookie) | 401 | 4 ms | `{ "message": "Authentication required." }` | PASS |
| 12 | Expired token rejected | `GET /password/resetpassword/<expired>` | 404 | 3 ms | expired/invalid | PASS |

DB after reset: new bcrypt hash stored, `passwordVersion = 2`, consumed token
`isActive = 0`, expenses unchanged (`total = 1950.00`, `expenses = 2`). PASS.

---

## 6. Cashfree SANDBOX premium

Billing lifecycle was exercised through the real API, then completed through the provider's
own sandbox **Simulator** page (the simulator states: *"This is a Payment Gateway simulating
service and no actual debit occurs."* — no real financial transaction took place).

| # | Operation | Method / Endpoint | Status | Time | Sanitized response / state | Result |
|---|---|---|---|---|---|---|
| 1 | Status before purchase | `GET /api/premium/status` | 200 | 4 ms | `isPremium:false, price 499.00 INR, environment:"SANDBOX"` | PASS |
| 2 | Create order | `POST /api/premium/orders` | 201 | 8 ms | `{ id:110, merchantOrderId:"PREMIUM_421_…", cashfreeOrderId:"1483060554399441920", amount:499, status:"PENDING" }` | PASS |
| 3 | DB order created, user still regular | DB | — | — | `orderStatus=PENDING, amount=499.00, userPremium=0` | PASS |
| 4 | Double-click reuses PENDING order | `POST /api/premium/orders` | 201 | 7 ms | `ordersInDb=1, reused=Existing payment order reused.` | PASS |
| 5 | Verify unpaid order (no premium) | `POST /api/premium/orders/110/verify` | 200 | 240 ms | `{ status:"PENDING", isPremium:false, "Payment is still processing." }` | PASS |
| 6 | User B cannot verify A's order | `POST /api/premium/orders/110/verify` (B) | 404 | 4 ms | `Payment order not found.` | PASS |
| 7 | Invalid order id | `POST /api/premium/orders/0/verify` | 400 | 4 ms | `Invalid payment order ID.` | PASS |
| 8 | Simulator payment | Cashfree sandbox Simulator | SUCCESS | — | OTP `111000`, status `SUCCESS` | PASS (sandbox) |
| 9 | DB after payment | DB | — | — | order 110 `SUCCESSFUL`, `cashfree_payment_id=1483062367906591232`; user 421 `is_premium=1`, `premium_activated_at` set | PASS |
| 10 | Premium status after payment | `GET /api/premium/status` | 200 | 5 ms | `isPremium:true, environment:"SANDBOX"` | PASS |
| 11 | Leaderboard (premium only) | `GET /api/premium/leaderboard` | 200 | 9 ms | 117 entries; Account A rank #3, total 1950 | PASS |

`GET /api/me` after payment returned `isPremium:true`. **Regular-user denial:** before
purchase, `GET /api/premium/leaderboard` returned `403 Premium membership required.` (PASS).
Premium was **not** granted by manually editing MySQL — it was set by the app's own
verification of the sandbox payment.

---

## 7. Rate limiting (production defaults, isolated server)

The functional suites ran on a separate process with relaxed limits via **environment
variables only** (`AUTH_RATE_LIMIT_MAX=1000`, `PASSWORD_RESET_RATE_LIMIT_MAX=1000`,
`AI_RATE_LIMIT_MAX=1000`). `.env` and the production defaults were **not** changed. The
default limits were verified on a separate server (port 3200):

| Check | Observed | Result |
|---|---|---|
| Auth limiter (default 10 / 15 min) | 10 × `401` then `429`; `RateLimit-Limit: 10`, `Remaining: 0`, `Retry-After: 900` | PASS |
| Password-reset limiter (default 5 / 15 min) | 5 × `200` then `429`; `RateLimit-Limit: 5`, `Remaining: 0`, `Retry-After: 900` | PASS |

---

## 8. Blocked / not implemented

These were attempted or inspected and could not be completed because the capability does
not exist in the product (reported honestly rather than worked around):

1. **Real password-reset email delivery — NOT IMPLEMENTED / BLOCKED.**
   The active `POST /password/forgotpassword` creates a token record and returns a
   `requestId`, but it never calls a mail service and the email template contains no reset
   link. No authorized inbox or delivery credentials were supplied. The token/`requestId`
   flow itself is fully verified (§5).
2. **HTML password reset page — NOT IMPLEMENTED.**
   `GET /password/resetpassword/:requestId` returns JSON only; there is no rendered reset
   form. Password reset was verified at the API level (with `requestId` read from
   `request.params` and `password` read from `request.body`).
3. **Email verification after signup — NOT IMPLEMENTED.**
   Signup succeeds without an email-verification step.

Per the test rules, these were left as-is (no new features added) and the independent
tests continued.

---

## 9. Defects found and fixed during verification

All fixes are minimal and limited to confirmed defects surfaced by real execution.

1. **`controllers/forgotPassword.js` — reset request broken.**
   - Imported the default export instead of the named `{ ForgotPasswordRequest, generateResetToken }`.
   - Read the wrong token field (`{ token }`) instead of `{ hash: tokenHash }`.
   - Created an unmanaged Sequelize transaction and never committed/rolled it back.
   - Reset handler read `request.paramsBody` instead of `request.params` / `request.body`.
   Fixed and re-verified (§5, 14/14).
2. **`controllers/user.js` + `middleware/authenticate.js` — session invalidation contract.**
   JWTs now carry `passwordVersion`, and `authenticate` rejects a token whose version no
   longer matches the user row. Password reset increments `passwordVersion`, so pre-reset
   tokens are rejected immediately (verified in §5 step 11).
3. **`public/js/expense.js` — dashboard JavaScript was completely broken (browser blocker).**
   Found a `SyntaxError: Unexpected token '}'` at load time, which meant the whole dashboard
   script never executed (total stuck at ₹0.00). Root causes, all fixed:
   - `renderExpenseTable()` had lost its function header, leaving orphaned statements + a
     stray brace.
   - `activeReportTab` was declared `const` but later reassigned.
   - `categoryBreakdown` was used but never declared.
   - a `for ([category, entry] of …)` loop was missing `const`.
   After the fix: dashboard renders ₹1950 / 2 rows, AI Online, **0 console errors**.
4. **`public/js/login.js` — forgot-password form always failed.**
   The handler called `axios`, but no axios script is loaded on the page. Replaced with
   `fetch`, preserving the `{ data }` success shape and `error.response = { data }` failure
   shape. Verified: POST /password/forgotpassword → 200 with success message.
5. **`routes/forgotPassword.js` — reset limiter not applied.**
   The active `/password` router had no limiter (the limiter existed only in an unmounted
   router). Applied `passwordResetLimiter` to `POST /password/forgotpassword`; verified
   5 × 200 then 429 on the default-limit server.

---

## 10. Notes on test hygiene

- Temporary debug scripts/logs and throwaway QA data were removed after verification;
  `.env` was never modified or committed (it is git-ignored).
- No personal account or personal expense data was read or changed.
- No database reset was performed.
- The only secrets that entered responses were sanitized/redacted in this report
  (`payment_session_id` shown only as a prefix; reset `requestId` UUIDs not reproduced).
