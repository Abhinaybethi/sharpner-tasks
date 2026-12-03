# Cashfree Premium Membership Integration

This document describes the premium membership payment flow in the Expense
Tracker. Payments use the Cashfree Payment Gateway **Sandbox only**. The
application refuses to start if `CASHFREE_ENVIRONMENT` is set to anything other
than `SANDBOX`.

The parent README covers the rest of the application. This document focuses on
the order ledger, checkout, server-side verification, webhook handling, schema,
configuration, and tests.

## Design goals

- The browser never decides whether a payment succeeded.
- A local `PENDING` order is created before Cashfree checkout starts.
- Cashfree's payment history is the authoritative source of truth.
- A `SUCCESSFUL` order and premium status are terminal; delayed or duplicate
  failed events cannot downgrade them.
- The displayed price, currency, owner, and customer identity are derived from
  server-side configuration and the authenticated JWT user.
- Expenses remain fully usable when Cashfree credentials are missing.

## Files

| Path | Responsibility |
|---|---|
| `config/payments.js` | Sandbox validation, price/currency/phone parsing, public config |
| `services/cashfree.js` | Isolated Cashfree SDK adapter, timeout, token creation, payment fetch, webhook HMAC |
| `services/paymentReconciliation.js` | Attempt classification, transactional order/premium updates |
| `controllers/premium.js` | Premium status, leaderboard aggregation, order creation, owner-scoped verification, webhook |
| `routes/premium.js` | Public signed webhook, authenticated premium status/leaderboard, and CSRF-protected order routes |
| `models/order.js` | Payment attempt ledger and associations |
| `middleware/requirePremium.js` | Reusable premium authorization guard |
| `tests/app.test.js` | Mocked integration and webhook tests |
| `tests/premium-features.test.js` | Persistent premium state, purchase activation, leaderboard ranking, and UI tests |
| `tests/payment-unit.test.js` | Pure classification and configuration tests |

SDK calls are confined to `services/cashfree.js`. Controllers and routes do not
call Cashfree directly.

## Configuration

Add these variables to `.env`:

```env
CASHFREE_ENVIRONMENT=SANDBOX
CASHFREE_CLIENT_ID=your_cashfree_sandbox_client_id
CASHFREE_CLIENT_SECRET=your_cashfree_sandbox_client_secret
CASHFREE_CUSTOMER_PHONE=9999999999
PREMIUM_PRICE=499.00
PREMIUM_CURRENCY=INR
# Optional:
# CASHFREE_RETURN_URL=http://localhost:3000/expense/dashboard
```

Rules:

- `CASHFREE_ENVIRONMENT` must be `SANDBOX`. `PRODUCTION` is rejected.
- `PREMIUM_PRICE` must be positive, at most `9999999999.99`, and have at most
  two decimal places. The default is `499.00`.
- `PREMIUM_CURRENCY` must be a three-letter code. The default is `INR`.
- `CASHFREE_CUSTOMER_PHONE` must contain 10 to 15 digits. Cashfree Sandbox
  checkout requires a phone number; it is configuration, not user input.
- If either client credential is missing, premium purchases are disabled with
  HTTP `503`. Authentication and expenses continue to work.
- The client secret is never returned by an API, written to the browser, or
  logged. `.env` remains Git-ignored.

The server calls `validatePaymentConfig()` during startup. Missing credentials
produce a warning; an invalid environment or price fails startup.

## Database schema

`users` gains:

| Column | Type | Notes |
|---|---|---|
| `is_premium` | BOOLEAN | NOT NULL, default `false` |
| `premium_activated_at` | DATETIME | Nullable; first verified activation time |

Because `sequelize.sync()` does not add columns to an existing table, startup
runs a non-destructive migration that adds each column only if it is missing.
The migration never drops data and never uses `sync({ force: true })` or
`alter: true`.

`orders` stores every purchase attempt:

| Column | Type | Notes |
|---|---|---|
| `id` | INTEGER | Primary key |
| `merchant_order_id` | VARCHAR(64) | NOT NULL, unique; our Cashfree `order_id` |
| `cashfree_order_id` | VARCHAR(64) | Nullable; Cashfree `cf_order_id` |
| `user_id` | INTEGER | NOT NULL, FK to `users.id`, `ON DELETE CASCADE` |
| `amount` | DECIMAL(12,2) | NOT NULL |
| `currency` | VARCHAR(3) | NOT NULL |
| `status` | ENUM | `PENDING`, `SUCCESSFUL`, `FAILED` |
| `payment_session_id` | VARCHAR(512) | Used by Cashfree JS checkout |
| `cashfree_payment_id` | VARCHAR(64) | Successful or last confirmed attempt |
| `failure_reason` | VARCHAR(500) | Safe decline reason when known |
| `created_at`, `updated_at` | DATETIME | Sequelize timestamps |

Indexes cover `user_id`, `status`, `(user_id, status)`, and `created_at`.
Associations are:

```js
User.hasMany(Order, {
  foreignKey: { name: "userId", allowNull: false },
  as: "orders",
});

Order.belongsTo(User, {
  foreignKey: { name: "userId", allowNull: false },
  as: "user",
});
```

The browser cannot choose the owner, amount, or currency. Those values come
from the JWT user and server configuration.

## HTTP API

All routes except the webhook require the `HttpOnly` JWT cookie. State-changing
routes also require `X-CSRF-Token`.

### `GET /api/premium/status`

Authenticated. Returns:

```json
{
  "isPremium": false,
  "price": { "amount": "499.00", "currency": "INR" },
  "paymentsEnabled": true,
  "environment": "SANDBOX"
}
```

This is the only source for the price shown in the dashboard button. The
response contains no credentials. The dashboard also uses it, together with
`GET /api/me`, to show the exact **You are a premium user now** headline
whenever `isPremium` is true. Since both values come from MySQL, the headline
persists after a refresh and a fresh login.

### `GET /api/premium/leaderboard`

Authenticated and premium-only; `requirePremium` returns `401` without a JWT and
`403` for a non-premium user. Each expense write keeps `users.total_expense`
current, so the leaderboard is one indexed read of the `users` table:

```js
const rows = await User.findAll({
  attributes: ["id", "name", ["total_expense", "totalAmount"]],
  where: { totalExpense: { [Op.gt]: 0 } },
  order: [
    [sequelize.col("total_expense"), "DESC"],
    ["id", "ASC"],
  ],
  raw: true,
});
```

There is no `JOIN`, `SUM`, `GROUP BY`, or per-user N+1 query. The
`users_total_expense_idx` index serves the ordering, and `id ASC` breaks ties
deterministically. Only `id`, `name`, and the total are selected; email,
password, and payment data are never loaded. Users with no expenses have a
stored total of `0` and stay out of the ranking, matching the previous behavior.

Add/delete/PUT/PATCH lock the owner row before the expense row and adjust
`total_expense` in the same transaction using `CAST(... AS DECIMAL(18,2))`
arithmetic. PATCH requests that only change description/category leave the total
untouched. `scripts/reconcile-total-expenses.js` reports drift between the stored
totals and `SUM(expenses.amount)` and can repair it with `--fix`.

The response adds a 1-based `rank` and exposes only `rank`, `userId`, `name`,
and `totalAmount`:

```json
{
  "leaderboard": [
    { "rank": 1, "userId": 7, "name": "Asha", "totalAmount": 1250.5 },
    { "rank": 2, "userId": 3, "name": "Ravi", "totalAmount": 900 }
  ]
}
```

Users with no expenses are not ranked. The deterministic `users.id` tie-breaker
keeps equal totals stable. The premium dashboard auto-loads the leaderboard,
highlights the signed-in user's row, and lets the user refresh it with **Show
Leaderboard**.

### `POST /api/premium/orders`

Authenticated and CSRF-protected. Accepts no trusted price, currency, or user
fields. Behavior:

1. Lock the authenticated user row.
2. Reject an already-premium user with `409`.
3. Reuse a recent active `PENDING` order with a payment session.
4. Otherwise, expire an older unusable pending attempt and insert a local
   `PENDING` order.
5. Create the Cashfree order from server values and store the provider order
   ID, payment session ID, and `PENDING` status.

Success is `201` with an `order` object that includes `paymentSessionId`.
Provider failure is stored as `FAILED` and returned as a generic `502`; missing
credentials return `503`.

### `POST /api/premium/orders/:orderId/verify`

Authenticated and CSRF-protected. The order lookup includes
`userId = request.user.id`, so another user's order returns `404`.

The endpoint calls `PGOrderFetchPayments` and reconciles **all** attempts. It
never accepts a browser callback payload as proof.

Response statuses:

- `SUCCESSFUL`: only after a matching successful payment; message is exactly
  `Transaction successful`.
- `FAILED`: only after every attempt is a confirmed failure; message is exactly
  `TRANSACTION FAILED`.
- `PENDING`: empty history, in-flight attempts, abandoned checkout, provider
  timeout, amount/currency mismatch, or unknown provider states.

### `POST /api/premium/webhook`

Public provider callback, intentionally exempt from JWT and CSRF. Cashfree
cannot present a browser session.

- Requires `x-webhook-signature` and `x-webhook-timestamp`.
- Verifies the HMAC against the exact raw JSON body and timestamp using the
  installed SDK's `PGVerifyWebhookSignature`.
- Forged or tampered requests receive `401`.
- The payload only identifies the merchant order. The controller re-fetches
  payment history from Cashfree before changing state.
- Unknown orders are acknowledged and ignored so Cashfree does not retry
  forever.
- Duplicate and replayed events are idempotent because reconciliation locks the
  order and never downgrades a `SUCCESSFUL` order.

Express captures the raw body with `express.json({ verify })`; verification
never re-serialises the parsed object.

### `GET /user/profile`

Authenticated. Returns only:

```json
{
  "user": {
    "id": 1,
    "name": "Test User",
    "email": "test@example.com",
    "isPremium": true
  }
}
```

`GET /api/me` also includes `isPremium`. Signup and login responses keep their
existing public keys so the authentication contract does not change.

## Reconciliation state machine

`classifyPaymentHistory(payments, order)` evaluates the complete provider
history:

1. A matching `SUCCESS` with the expected merchant order ID, amount, and
   currency wins, even if earlier attempts failed.
2. A reported success with a mismatched order, amount, or currency is uncertain
   and remains `PENDING`; it never grants premium.
3. A `PENDING` or `NOT_ATTEMPTED` attempt keeps the order `PENDING`.
4. `USER_DROPPED` means checkout was abandoned, not declined, so it remains
   `PENDING`.
5. Only a history composed entirely of `FAILED`, `CANCELLED`, or `VOID` becomes
   `FAILED`.
6. Empty, unknown, or provider-error histories remain `PENDING`.

Database transitions happen in a transaction with row locks:

- Success updates the order to `SUCCESSFUL`, stores the payment ID, clears the
  failure reason, and atomically sets `users.is_premium = true` plus
  `premium_activated_at`. A previously `FAILED` order can become successful if
  a later verified payment is found.
- Failure updates a non-successful order to `FAILED` and stores a sanitised
  reason. It never changes `users.is_premium`.
- A `SUCCESSFUL` order short-circuits further provider evaluation and cannot be
  downgraded.

Premium is not revoked by a later failure, timeout, duplicate webhook, or
abandoned attempt.

## Dashboard flow

1. The dashboard fetches `/api/me` and `/api/premium/status`. If either reports
   `isPremium: true`, the **You are a premium user now** headline and **Show
   Leaderboard** button appear, and the premium leaderboard loads automatically.
2. If the user is not premium, the server says payments are enabled, and a
   valid server price exists, the upper-right **Buy Premium Membership** button
   appears with that price.
3. Clicking it creates the local/provider order and lazily loads:
   `https://sdk.cashfree.com/js/v3/cashfree.js`
4. Checkout runs with:

   ```js
   const cashfree = Cashfree({ mode: "sandbox" });
   await cashfree.checkout({
     paymentSessionId: order.paymentSessionId,
     redirectTarget: "_modal",
   });
   ```

5. When checkout returns, the browser calls the backend verification route.
   Only that response can produce `Transaction successful` or
   `TRANSACTION FAILED`.
6. On verified success, the dashboard re-fetches premium status, shows the
   premium badge and **You are a premium user now** headline, loads the
   leaderboard, and hides the purchase button. The state survives refresh,
   logout, and a later login because it is stored in MySQL.

Redirect mode is also handled conservatively: the page asks the user to refresh
after payment so the backend can verify it. The redirect itself is not proof.

## Sandbox setup and real testing

1. Create a Cashfree merchant account and switch the dashboard to **Sandbox**.
2. Put the Sandbox client ID and secret in `.env`.
3. Keep `CASHFREE_ENVIRONMENT=SANDBOX`.
4. Start the app with `npm start`.
5. Sign up, log in, click **Buy Premium Membership**, and complete a Sandbox
   payment method.
6. Confirm the backend `orders.status` becomes `SUCCESSFUL`,
   `users.is_premium` becomes `1`, and `/user/profile` reports `isPremium: true`.

For real webhook delivery, Cashfree needs a publicly reachable HTTPS URL. A
local tunnel is required during development, for example a temporary HTTPS
tunnel forwarding to `POST /api/premium/webhook`. The webhook URL must be
registered in the Cashfree Sandbox dashboard. Do not expose the local server
publicly without a temporary, access-controlled tunnel.

The deterministic test suite stubs only the provider methods. It uses real
HMAC generation and verification for webhook tests. It does **not** create real
Sandbox orders or move real Sandbox money. Those checks must be run separately
with valid Sandbox credentials and a public webhook URL.

## Tests

```bash
npm test
```

The premium coverage includes:

- users premium columns and order precision, enum, foreign key, unique ID, and
  indexes;
- authenticated server-priced status without secret leakage;
- expenses still work when credentials are absent;
- local `PENDING` order creation, price/identity derivation, and active-order
  reuse;
- provider-order failure persistence;
- failed attempt then late verified success;
- empty, in-flight, abandoned, mismatched, and timeout histories staying
  pending;
- owner-scoped verification, authentication, and CSRF;
- forged, missing, and tampered webhook signatures;
- webhook payload status not being trusted;
- successful-order protection and idempotent replay;
- premium badge and **You are a premium user now** headline state before and
  after a fresh login;
- premium-only leaderboard access, purchase activation, total-spend ranking,
  safe response fields, and current-user highlighting;
- a single precomputed `users`-table leaderboard query with no JOIN/SUM/GROUP BY,
  plus transactional totals and a reconciliation script;
- the frontend sandbox SDK URL, server-driven price, and backend-verification
  contract.

## Limitations

- Sandbox only by design; production payments are rejected.
- Real Cashfree Sandbox checkout and webhook delivery require credentials and
  a public HTTPS endpoint that are not committed to this repository.
- Checkout is browser-driven; if the browser closes before returning, the order
  stays `PENDING` until a later verification or webhook reconciliation.
- Cashfree retries and user retries are idempotent at the database level, but
  the process-local rate limiter and single MySQL instance are not a
  multi-instance production deployment.
- The feature uses a single lifetime premium flag; expiry, renewals, refunds,
  and plan tiers are out of scope.
