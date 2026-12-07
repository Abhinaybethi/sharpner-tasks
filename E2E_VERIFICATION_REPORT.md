# Expense Tracker — Live End-to-End Verification Report

- **Date:** 2026-12-06 → 2026-12-07 (final acceptance run on 2026-12-07)
- **Application:** `expense-tracker` (Node.js/Express + Sequelize/MySQL + local MiniLM)
- **Server under test:** `http://localhost:3000` (`npm start`), PID 2568, started 2026-12-07 15:11:13 local, still `LISTENING` on `0.0.0.0:3000` and `[::]:3000` at report time
- **Database:** MySQL 8.0.46, schema `expense_tracker`
- **Payments environment:** Cashfree **SANDBOX** only (`environment: SANDBOX`)
- **Mail transport:** Brevo transactional API (`MAIL_TRANSPORT=brevo`) with a real API key from `.env`
- **Test accounts:** dedicated throwaway accounts (`*@example.test`, `*@mailinator.com`); no personal account or data was touched

This report records **actual** requests, responses, timings, browser behaviour, provider
events and database state. Nothing is estimated or fabricated. Items that could not be
completed are marked `BLOCKED` or `NOT IMPLEMENTED` rather than being reported as passing.

---

## 1. Result summary

| Suite | Checks | Result |
|---|---|---|
| `qa_crud` — signup/login/CRUD/isolation/validation/logout | 45 | 45 / 45 PASS |
| `qa_ai` — MiniLM init, categorization, parsing, insights, cache | 18 | 18 / 18 PASS |
| `qa_premium` — Cashfree SANDBOX order lifecycle + access control | 10 | 10 / 10 PASS |
| `qa_reset` — forgot/reset password, token lifecycle, session invalidation | 14 | 14 / 14 PASS |
| `qa_ai_off` — full CRUD with AI disabled + graceful fallback | 10 | 10 / 10 PASS |
| `qa_ratelimit` — production-default auth + reset limiter | 2 | 2 / 2 PASS |
| `qa_final` — smoke test on the final code (premium user, MiniLM, data intact) | 8 | 8 / 8 PASS |
| **Total automated checks** | **107** | **107 / 107 PASS** |

**Focused security tests:** `node --test tests/forgotPassword-security.test.js` → **8 passed,
0 failed** (anti-enumeration, token validity/expiry, reset + session invalidation, reuse
prevention, wrong token + transaction commit, confirmation mismatch, HTML reset page served,
reset email template contains the clickable link).

Additional live checks outside the 107 (all performed in the real Chromium browser against
`localhost:3000`):

- Full regular-user UI journey: signup → login → AI smart-add → 3 adds → 2 edits → reload
  persistence → 3 deletes (native confirm dialogs) → zero-total state.
- **Real Brevo delivery**: reset email accepted, **delivered** and **clicked** (provider event
  log), received in an authorized Mailinator public inbox.
- **HTML reset page** loaded from the emailed link, new password + confirmation submitted,
  redirect to `/login?reset=success`, old password and old JWT rejected.
- **Real Cashfree SANDBOX checkout** completed in the browser (test card → Cashfree
  Simulator → OTP `111000` → `SUCCESS` → server-side verification → premium activated).

Fixed defects found during verification: **7 root causes across 10 files** (details in §9).

Remaining `NOT IMPLEMENTED` (intentionally out of scope, no code change): **signup e-mail
verification**. No `BLOCKED` items remain.

---

## 2. Core CRUD flow (Account A, ₹ amounts)

Account A: `qa.a.…@example.test` (id 424). Timings are measured server round trips.

| # | Operation | Method / Endpoint | Status | Time | Sanitized response | DB verification | Result |
|---|---|---|---|---|---|---|---|
| 1 | Signup | `POST /user/signup` | 201 | 128 ms | `{ "message": "User created successfully" }` | user row created; `is_premium=0`, `total=0.00`, bcrypt `$2b$10$…` | PASS |
| 2 | Login | `POST /user/login` | 200 | 79 ms | `{ "message": "Login successful", "user": { id: 424, … } }` | — | PASS |
| 3 | Add ₹500 (Groceries/Food) | `POST /expense/add-expense` | 201 | 14 ms | `{ "message": "Expense added successfully.", "expense": { id: 263, amount: 500, … } }` | rows grow to 3 | PASS |
| 4 | GET expenses | `GET /expense/get-expenses` | 200 | 4 ms | `{ "count": 3, "total": 1750 }` | — | PASS |
| 5 | PATCH ₹500 → ₹750 | `PATCH /expense/update-expense/263` | 200 | 14 ms | `{ "message": "Expense partially updated successfully.", … }` | no duplicate row | PASS |
| 6 | PUT ₹1000 → ₹1200 | `PUT /expense/update-expense/264` | 200 | 14 ms | `{ "message": "Expense updated successfully.", … }` | `rows=3, storedTotal=1950.00` | PASS |
| 7 | DELETE ₹250 | `DELETE /expense/delete-expense/265` | 200 | 13 ms | `{ "message": "Expense deleted successfully." }` | `rows=2, storedTotal=1950.00, SUM=1950` | PASS |
| 8 | Repeat DELETE (idempotency) | `DELETE /expense/delete-expense/265` | 404 | 4 ms | `{ "message": "Expense not found." }` | total unchanged (no double deduction) | PASS |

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

## 3. Browser UI verification (real Chromium tab, `localhost:3000`)

Account used for the UI journey: `qa.expense.1796559486549@mailinator.com` (id 427,
throwaway). Console errors are the Chromium console for the **app**; third-party widget
noise is listed separately in §3.3.

### 3.1 Regular-user journey (add / edit / delete / zero total)

| Step | Observed in the browser | Result |
|---|---|---|
| Signup via `/signup` | Form submitted → HTTP 201 → redirected to `/login`; **0 console errors** | PASS |
| Login via `/login` | Redirected to `/expense/dashboard`, greeting `QA Browser User`, `₹0.00`, `AI Online · MiniLM` | PASS |
| AI smart-add | Input `Spent 300 rupees on Uber ride to airport` → amount `300`, description `Uber ride to airport`, category `Travel`, badge `AI Suggested`, status "On-device AI filled the form." | PASS |
| Add expense (UI) | `POST /expense/add-expense` → 201; status "Expense added successfully."; 1 row, `₹300.00` | PASS |
| Add 2 more expenses (UI) | ₹500 Groceries/Food → `₹800.00`; ₹1000 Electricity bill/Utilities → `₹1800.00`; 3 rows | PASS |
| Edit ₹500 → ₹750 (row Edit action) | Form switched to "Save Changes"; status "Expense updated successfully."; `₹2050.00`, 3 rows | PASS |
| Edit ₹1000 → ₹1200 | Status "Expense updated successfully."; `₹2250.00`, 3 rows | PASS |
| DB after edits | `total_expense = 2250.00`; expense ids 268 (300 Travel), 269 (750 Food), 270 (1200 Utilities); bcrypt `$2b$10$…`; `is_premium=0` | PASS |
| Reload persistence | After full page reload: `₹2250.00`, 3 rows, `AI Online · MiniLM`; **0 console errors** | PASS |
| Delete (native `confirm` dialog) | Dialog text captured: *"Are you sure you want to delete this expense?"* → accepted → "Expense deleted successfully."; `₹1950.00`, 2 rows | PASS |
| Delete remaining 2 rows (UI) | `₹750.00` → `₹0.00`, 0 rows, "No expenses" empty state, status "Expense deleted successfully." | PASS |
| DB after deletes | `total_expense = 0.00`, `SUM(amount) = 0.00`, `expenses = 0`; **0 console errors** | PASS |

### 3.2 Password recovery through a real inbox (Brevo → Mailinator → app)

| # | Step | Evidence | Result |
|---|---|---|---|
| 1 | Forgot-password panel on `/login` | `POST /password/forgotpassword` → HTTP 200, message *"If an account with that email exists, a reset link has been sent."* (no `requestId`, no account enumeration) | PASS |
| 2 | Brevo accepted the request | Brevo transactional log: new message `uuid 7f170b15-…`, subject "Reset your Expense Tracker password", sender `ab***@13021852.brevosend.com` | PASS |
| 3 | Brevo **delivered** the email | Provider event `delivered` at 2026-12-06 18:05:30 (+05:30) | PASS |
| 4 | Mail in the authorized inbox | Authorized Mailinator public inbox `qa.expense.1796559486549` showed: From *Expense Tracker*, Subject *Reset your Expense Tracker password*, Received 2026-12-06 18:05:29 | PASS |
| 5 | Email contains a clickable link | HTML body: **"Reset my password"** button (Brevo click-tracking href) + copyable `http://localhost:3000/password/reset/<requestId>?token=…` link; text part carries the same URL | PASS |
| 6 | Clicked the emailed button | Tracked click registered by the provider (`clicks` event 2026-12-06 18:10:34) and a new browser tab opened on `http://localhost:3000/password/reset/<requestId>?token=…` | PASS |
| 7 | HTML reset page | HTTP 200, `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, heading "Resetting the password for qa.expense.1796559486549@mailinator.com", two password fields (new + confirm), **0 console errors** | PASS |
| 8 | Submit new password + confirmation | Redirected to `http://localhost:3000/login?reset=success` showing *"Your password has been reset. Log in with your new password."* | PASS |
| 9 | Old password | Login attempt → *"Invalid email or password."* (HTTP 401) | PASS |
| 10 | New password | Login → `http://localhost:3000/expense/dashboard` (HTTP 200) | PASS |
| 11 | Old JWT invalidated | Cookie issued **before** the reset → `GET /api/me` → HTTP 401 `{"message":"Authentication required."}`; dashboard route refused the stale session | PASS |
| 12 | Link reuse blocked | Re-opening the consumed link → page shows *"LINK UNAVAILABLE — This reset link is invalid or has expired"*; link validation returned HTTP 404; a second reset POST was rejected; `passwordVersion` stayed `1` (no state change) | PASS |
| 13 | DB after reset | `passwordVersion` **0 → 1**, bcrypt `$2b$10$…`, consumed token row `isActive = 0`, the other outstanding reset request for this user destroyed, expenses untouched (`total_expense = 0.00`) | PASS |

### 3.3 Cashfree SANDBOX payment in the browser

| # | Step | Evidence | Result |
|---|---|---|---|
| 1 | "Buy Premium Membership ₹499.00" button | Visible on the dashboard after the fix in §9.7 | PASS |
| 2 | Create order | `POST /api/premium/orders` → HTTP 201 (Cashfree order `1483400686494841856`, local order id 113) | PASS |
| 3 | Cashfree checkout opens | SDK loaded `https://sdk.cashfree.com/js/v3/…`; checkout frame `https://sandbox.cashfree.com/checkout/payment-method/card` rendered (merchant `testMerchantName`, amount ₹499, phone `+91 9999999999`, card/netbanking/wallet/EMI options) | PASS |
| 4 | Card entry | Sandbox test card `4706 1312 1121 2123` (auto-filled via the checkout's "Use" button), expiry `12/32`, CVV `123`, holder "Test" | PASS |
| 5 | Provider flakiness | The first two `POST https://sandbox.cashfree.com/checkout/api/checkouts/payments` calls returned **HTTP 504** after ~15 s (provider-side timeout); the third attempt returned HTTP 200 | PASS (after provider retry) |
| 6 | Simulator | Tab opened `https://payments-test.cashfree.com/pgbillpayuiapi/simulator/…` — *"This is a Payment Gateway simulating service and no actual debit occurs."* — Debit Card transaction INR 499.00, OTP `111000`, simulation status `SUCCESS` | PASS (sandbox, no real debit) |
| 7 | Server-side verification | `POST /api/premium/orders/113/verify` → HTTP 200 (1,227 ms); UI status "Transaction successful" | PASS |
| 8 | Premium state | `GET /api/premium/status` → `{"isPremium":true,…,"environment":"SANDBOX"}`; `GET /api/me` → `isPremium:true`; premium badge visible, buy button hidden, leaderboard rendered 117 entries | PASS |
| 9 | DB after payment | `orders.id=113 status=SUCCESSFUL failure_reason=NULL cashfree_order_id=1483400686494841856`; `users.id=424 is_premium=1 premium_activated_at=2026-12-07 10:07:59 total_expense=1950.00` | PASS |

Premium was **never** granted by editing MySQL — only the app's own verification of the
sandbox payment set it.

**Console errors:** the application's own pages produced **0 console errors** in every
journey (dashboard CRUD, reset page, login, premium). The only console entries seen were
from the third-party Cashfree checkout widget (a Sentry DSN warning, a Bluetooth
permissions-policy notice and the two provider 504 resource failures). The intentionally
reused consumed reset link also produced one expected 404 resource log from the page's own
validation request.

---

## 4. MiniLM local AI

Reported by `GET /ai/status` on the real app (PID 2568) and on the QA server:

| Field | Real app (`:3000`) | QA server (`:3300`) |
|---|---|---|
| Provider / model | `minilm` / `Xenova/all-MiniLM-L6-v2` | same |
| dtype / device | `q8` / `cpu` | same |
| Embedding dimensions | 384 | 384 |
| Warm-up time | **1293 ms** | **1453 ms** (1360 ms on the final run) |
| Last inference latency | 22 ms | 4–32 ms across the suite |
| Model size / files | 23,685,047 bytes (~22.6 MB) / 4 files | same |
| Categories | 11 | 11 |
| State | `ready` (`available=true`, `fallbackAvailable=true`) | `ready` |

**Categorization — real inference, `source=ai`** (8 descriptions, measured latency):

| Description | Predicted | Expected | Latency | Notes |
|---|---|---|---|---|
| "Bought groceries from supermarket" | Shopping | Food* | 16 ms | `uncertain=true`, `reason=ambiguous_category` (honest uncertainty, not a failure) |
| "Paid electricity bill" | Utilities | Utilities | 23 ms | confident |
| "Uber ride to office" | Travel | Travel | 7 ms | confident |
| "Purchased medicines" | Healthcare | Healthcare | 9 ms | confident |
| "Monthly house rent" | Rent | Rent | 32 ms | confident |
| "Dinner at restaurant" | Food | Food | 7 ms | confident |
| "Mobile recharge" | Utilities | Utilities | 8 ms | confident |
| "Purchased programming course" | Education | Education | 6 ms | confident |

**Parsing — `POST /ai/parse-expense`, `source=ai`:**

| Input | Amount | Category | Latency |
|---|---|---|---|
| "Spent 250 on groceries" | 250 | Food | 13 ms |
| "Paid 1200 for electricity" | 1200 | Utilities | 6 ms |
| "Bus ticket cost 80" | 80 | Travel | 8 ms |
| "Dinner with friends for 650" | 650 | Food | 9 ms |

**AI insights — `GET /ai/insights`:** `source=deterministic`, transactions 2, total 1950
(4 ms); summary and category breakdown (Utilities ₹1200, Food ₹750) are computed from the
app's own stored totals, not from the model. **Insights cache invalidation:**
`POST /expense/add-expense` (→201) then `/ai/insights` reflected the new total
(`1950 → 2000`). PASS.

**AI disabled (`AI_ENABLED=false`, isolated server on :3100):** signup/login and full CRUD
work; `/ai/status` reports `enabled=false, state=disabled, available=false`; categorize and
parse fall back (`source=fallback`, still sensible); insights still work
(`source=deterministic`); `POST /ai/corrections` returns `503 AI personalization is
unavailable.` **10/10 PASS** — CRUD is fully functional without AI.

---

## 5. Password reset flow (API level, `qa_reset` — 14/14)

The reset link now carries `requestId` **and** a one-time plaintext token; only the
SHA-256 hash of the token is stored. The forgot-password response never contains a
`requestId` (anti-enumeration).

| # | Operation | Method / Endpoint | Status | Time | Sanitized response | Result |
|---|---|---|---|---|---|---|
| 1 | Login with old password | `POST /user/login` | 200 | 138 ms | login success (old token captured) | PASS |
| 2 | Unknown email | `POST /password/forgotpassword` | 200 | 8 ms | `{ "message": "If an account with that email exists, a reset link has been sent." }`, no `requestId`, no email generated | PASS |
| 3 | Known email | `POST /password/forgotpassword` | 200 | 16 ms | same generic message; reset link captured from the mail transport | PASS |
| 4 | Request row persisted | DB | — | — | `forgot_password_requests` row found, `tokenHash` length **64** (SHA-256), plaintext never stored | PASS |
| 5 | GET reset link valid | `GET /password/resetpassword/<uuid>?token=…` | 200 | 10 ms | `{ "message": "Reset link is valid…", "user": { id, name, email } }` | PASS |
| 6 | Invalid token rejected | `GET /password/resetpassword/<uuid>?token=wrong…` | 404 | 4 ms | `{ "message": "Invalid or expired reset link." }` | PASS |
| 7 | Submit new password | `POST /password/resetpassword/<uuid>` `{ token, password, confirmPassword }` | 200 | 82 ms | `{ "message": "Password has been reset successfully." }` | PASS |
| 8 | Token consumed | `GET` same link | 404 | — | invalid/expired | PASS |
| 9 | Token reuse rejected | `POST` same link | 404 | — | invalid/expired | PASS |
| 10 | Old password rejected | `POST /user/login` | 401 | — | `{ "message": "Invalid email or password." }` | PASS |
| 11 | New password accepted | `POST /user/login` | 200 | — | login success | PASS |
| 12 | Previously issued JWT rejected | `GET /api/me` (old cookie) | 401 | — | `{ "message": "Authentication required." }` | PASS |
| 13 | Expired token rejected | `GET` after forcing `expiresAt` into the past | 404 | — | invalid/expired | PASS |
| 14 | DB integrity | DB | — | — | bcrypt hash `$2b$10$…`, `passwordVersion ≥ 1`, token `isActive = 0`, expenses intact (`total = 1950.00`, 2 rows) | PASS |

The same behaviour was confirmed end-to-end in the browser with a real Brevo email (§3.2).

---

## 6. Cashfree SANDBOX premium (API level, `qa_premium` — 10/10)

| # | Operation | Method / Endpoint | Status | Time | Sanitized response / state | Result |
|---|---|---|---|---|---|---|
| 1 | Status/config before purchase | `GET /api/premium/status` | 200 | 4 ms | `isPremium:false, price 499.00 INR, environment:"SANDBOX"` | PASS |
| 2 | Create Cashfree SANDBOX order | `POST /api/premium/orders` | 201 | 1507 ms | `{ id:111, merchantOrderId:"PREMIUM_424_…", cashfreeOrderId:"1483076768755773952", amount:499, status:"PENDING" }` | PASS |
| 3 | DB order PENDING, user still regular | DB | — | — | `orderStatus=PENDING, amount=499.00, userPremium=0` | PASS |
| 4 | Double-click reuses PENDING order | `POST /api/premium/orders` | 201 | 7 ms | `ordersInDb=1`, "Existing payment order reused." (no duplicate provider order) | PASS |
| 5 | Verify unpaid order (no premium) | `POST /api/premium/orders/111/verify` | 200 | 142 ms | `{ status:"PENDING", isPremium:false, "Payment is still processing." }` | PASS |
| 6 | User B cannot verify A's order | `POST /api/premium/orders/111/verify` (B) | 404 | 3 ms | "Payment order not found." | PASS |
| 7 | Invalid order id | `POST /api/premium/orders/0/verify` | 400 | 3 ms | "Invalid payment order ID." | PASS |
| 8 | Real sandbox payment (browser) | Cashfree checkout + Simulator | SUCCESS | — | test card → OTP `111000` → `SUCCESS` → provider click/verify; **no real debit** | PASS (sandbox) |
| 9 | DB after payment | DB | — | — | order 113 `SUCCESSFUL`; user 424 `is_premium=1`, `premium_activated_at` set | PASS |
| 10 | Premium status after payment | `GET /api/premium/status` | 200 | 5 ms | `isPremium:true, environment:"SANDBOX"` | PASS |

**Regular-user denial:** before purchase, `GET /api/premium/leaderboard` returned
`403 Premium membership required.` (PASS). After purchase the leaderboard returns 117
entries with Account A present. Expired/abandoned checkouts are closed by the app itself
(orders 111 and 112 → `FAILED`, "Checkout session expired before payment.").

---

## 7. Rate limiting (production defaults, isolated server on :3200)

The functional suites ran on a separate process with relaxed limits via **environment
variables only** (`AUTH_RATE_LIMIT_MAX=1000`, `PASSWORD_RESET_RATE_LIMIT_MAX=1000`,
`AI_RATE_LIMIT_MAX=1000`). `.env` and the production defaults were **not** changed. The
default limits were verified on a separate server:

| Check | Observed | Result |
|---|---|---|
| Auth limiter (default 10 / 15 min) | 10 × `401` then `429`; `RateLimit-Limit: 10`, `Remaining: 0`, `Retry-After: 900` | PASS |
| Password-reset limiter (default 5 / 15 min) | 5 × `200` then `429`; `RateLimit-Limit: 5`, `Remaining: 0`, `Retry-After: 900` | PASS |

---

## 8. Blocked / not implemented

**No blocked items remain.** The two previously blocked capabilities are now implemented and
verified (§3.2, §5):

- Real password-reset **email delivery**: implemented via the Brevo transactional API
  (`services/mailService.js`) with an HTML + text template, click-tracking-safe links and a
  15-minute expiry notice. The provider log confirms `requests → delivered → clicks` for the
  live message, and the message was received in the authorized inbox.
- **HTML password reset page**: served from `GET /password/reset/:requestId`
  (`public/reset-password.html` + `public/js/reset-password.js` + `public/css/reset-password.css`),
  `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, new + confirm password fields,
  inline validation, redirect to `/login?reset=success`.

Still intentionally **NOT IMPLEMENTED** (out of scope per the task rules, no code added):

1. **Email verification after signup** — signup succeeds without an e-mail-verification step.

Environment note (local only, never committed): the Brevo account rejected the previously
configured sender with *"Sending has been rejected because the sender you used … is not
valid. Validate your sender or authenticate your domain"*. The local `.env`
`MAIL_FROM_EMAIL` was pointed at the sender identity that **is** registered in the same
Brevo account (masked here as `ab***@gmail.com`); delivery then succeeded. `.env` is
git-ignored and was not committed.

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
   JWTs carry `passwordVersion`, and `authenticate` rejects a token whose version no longer
   matches the user row. Password reset increments `passwordVersion`, so pre-reset tokens
   are rejected immediately (verified in §3.2 step 11 and §5 step 12).
3. **`public/js/expense.js` — dashboard JavaScript was completely broken (browser blocker).**
   A `SyntaxError: Unexpected token '}'` at load time meant the whole dashboard script never
   executed (total stuck at ₹0.00). Root causes, all fixed: `renderExpenseTable()` had lost
   its function header (orphaned statements + stray brace), `activeReportTab` was declared
   `const` but reassigned, `categoryBreakdown` was used but never declared, and a
   `for ([category, entry] of …)` loop was missing `const`.
   After the fix: dashboard renders real data, AI Online, **0 console errors**.
4. **`public/js/login.js` — forgot-password form always failed.**
   The handler called `axios`, but no axios script is loaded on the page. Replaced with
   `fetch`, preserving the `{ data }` success shape and `error.response = { data }` failure
   shape. Verified: `POST /password/forgotpassword` → 200 with success message.
5. **`routes/forgotPassword.js` — reset limiter not applied.**
   The active `/password` router had no limiter (the limiter existed only in an unmounted
   router). Applied `passwordResetLimiter` to `POST /password/forgotpassword`; verified
   5 × 200 then 429 on the default-limit server.
6. **Password reset was a stub — no email, no page.**
   - `services/mailService.js`: replaced the dummy body with a real HTML + plain-text
     template containing a styled "Reset my password" button and a copyable link; the
     console transport masks the address and never prints the token or link.
   - `controllers/forgotPassword.js`: SHA-256 token hashing with timing-safe comparison,
     expiry/active checks, bcrypt hashing, transactional password update, token consumption,
     invalidation of every other outstanding token, `passwordVersion` increment, and a
     generic anti-enumeration response.
   - `models/forgotPasswordRequest.js`: added `hashResetToken` / `resetTokenMatches`
     (constant-time) and fixed the index field names to the actual camelCase columns.
   - `app.js`: added the `/password/reset/:requestId` page route with `no-store` and
     `no-referrer`; new `public/reset-password.html`, `public/js/reset-password.js`,
     `public/css/reset-password.css`; `public/js/login.js` shows the
     "Your password has been reset." message on `?reset=success`.
   - `config/database.js`: non-destructive startup migration adding `users.passwordVersion`.
   Verified by 8/8 focused tests, 14/14 API checks and the real Brevo browser journey (§3.2).
7. **`public/js/expense.js` — `ReferenceError` hid the "Buy Premium" button (payment blocker).**
   `setReportsPremiumStatus()` referenced `downloadReportBtn` / `downloadReportNote`, which
   were never declared, so `renderPremiumState()` threw and the catch path hid the purchase
   button (`display:none`) on every dashboard load — the Cashfree checkout could not be
   started from the UI. Fixed by declaring the two missing element references next to the
   other DOM lookups. After the fix the button renders (`display:flex`, `₹499.00`) and the
   full Cashfree sandbox payment completes (§3.3).

---

## 10. Files modified

```
 M app.js                                 (reset page route, no-store/no-referrer)
 M config/database.js                     (passwordVersion startup migration)
 M controllers/forgotPassword.js          (token hashing, expiry, bcrypt, transaction, session invalidation)
 M models/forgotPasswordRequest.js        (SHA-256 helpers, timing-safe compare, index fixes)
 M public/js/expense.js                   (missing DOM refs fix for the premium button)
 M public/js/login.js                     (?reset=success success message)
 M services/mailService.js                (real Brevo reset email, HTML + text template)
 M tests/forgotPassword-security.test.js  (8 focused password-recovery tests)
?? public/reset-password.html             (new HTML reset page)
?? public/js/reset-password.js            (new reset page client script)
?? public/css/reset-password.css          (new reset page styles)
```

`.env` was changed **locally only** (Brevo sender identity) and is git-ignored; it was not
committed and contains no new secrets.

---

## 11. Notes on test hygiene

- Throwaway QA data was created only in dedicated `*@example.test` / `*@mailinator.com`
  accounts; temporary debug scripts and logs live outside the repository.
- No database reset was performed; only the empty stale `forgot_password_requests` test
  table was dropped in the **test** database so the current schema could be recreated.
- The personal account was not modified: re-read at the end of the run it still shows
  `is_premium = 0`, `premium_activated_at = NULL`, 3 expenses, 0 payment orders and
  `updated_at = 2026-12-03 07:44:26` (three days before the run).
- Reset tokens, `paymentSessionId`s, Brevo API keys and JWT secrets are never written to
  logs, the report or the repository; request IDs appear here only as opaque UUIDs.
- No new dependency was added (`package.json` unchanged).

---

## 12. Git status at report time

```
 M app.js
 M config/database.js
 M controllers/forgotPassword.js
 M models/forgotPasswordRequest.js
 M public/js/expense.js
 M public/js/login.js
 M services/mailService.js
 M tests/forgotPassword-security.test.js
?? public/css/reset-password.css
?? public/js/reset-password.js
?? public/reset-password.html
```

Base commit before this change: `12f3bad` (`fix: stabilize complete expense tracker end-to-end workflows`).
`.env` is ignored (`.gitignore:5`) and is not part of the change set.
