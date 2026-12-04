# Expense Tracker — Authenticated Daily Expenses

A beginner-friendly Expense Tracker built with Node.js, Express, MySQL,
Sequelize, vanilla JavaScript, HTML5, and CSS3. Users can sign up, log in, add
daily expenses, view only their own expenses, edit their own records, delete
their own records, buy a lifetime premium membership through Cashfree Sandbox,
and use a real local AI assistant for categorization, smart entry, and spending
insights.

This is an incremental Sharpener assignment. Authentication is JWT-based and
uses an `HttpOnly` cookie plus CSRF protection. Expense ownership is enforced in
the database queries, not in the browser. Payment success is decided only by
server-side Cashfree verification, never by a browser callback.

The AI features use **Ollama** with a local model (`qwen3.5:4b` by default). No
paid API key is required, no financial total is calculated by the language
model, and the app keeps working with a deterministic fallback when Ollama is
offline.

## Project overview

- Signup form with client and server validation.
- Login with bcrypt password verification and a signed JWT.
- Protected expense dashboard served outside the public static directory.
- Add, list, and delete expenses through authenticated REST APIs.
- Server-priced **Buy Premium Membership** button, persistent premium badge, and
  the **You are a premium user now** headline after verified activation.
- Premium-only **User leaderboard** ranked by each user's total expenses.
- Cashfree Sandbox order creation, backend verification, and signed webhooks.
- Real local **Ollama AI** category suggestions with a 600 ms debounce,
  stale-request cancellation, a bounded in-memory cache, an **AI Suggested**
  badge, and manual override.
- **Smart Add Expense** natural-language entry that extracts amount, merchant or
  description, and category without inventing a missing amount.
- **AI Spending Insights** generated on demand from deterministic, user-scoped
  SQL metrics.
- Deterministic fallback categorization and insight text when Ollama is
  unavailable; expense creation never depends on AI.
- MySQL is the source of truth; refreshing the browser or signing in again
  reloads expenses, the premium headline, and leaderboard access.
- Ocean/turquoise redesign across the login, signup, and dashboard screens:
  gradient navbar, summary stat cards (total, transactions, average, top
  category), premium banner, edit dialog, and mobile card layout.
- Responsive dashboard for mobile, tablet, and desktop.
- Automated backend, multi-user security, payment, and frontend source tests.

Detailed theory answers are in
[`docs/user-authentication.md`](docs/user-authentication.md). Payment design,
schema, API, sandbox setup, and limitations are in
[`docs/payment-integration.md`](docs/payment-integration.md).

## UI design system

The interface uses a single ocean/turquoise palette defined as CSS custom
properties in `public/css/signup.css` and consumed by `public/css/expense.css`
and `public/css/login.css`:

| Token | Hex | Use |
| --- | --- | --- |
| Turquoise | `#02EAC0` | Highlights, AI badges, success accents |
| Ocean Blue | `#007DE9` | Primary actions, links, category accents |
| Cyan | `#04C7E9` | Focus rings, progress bars, AI processing |
| Emerald Green | `#01EB71` | Online status, current-user leaderboard row |
| Royal Blue | `#0034EB` | Gradient start, headings, premium CTA |
| Sky Cyan | `#4FD3ED` | Hover borders, secondary gradients |

- The navbar uses a royal-blue-to-cyan gradient; cards sit on a clean
  white/light-blue canvas with radial gradient accents.
- The dashboard shows four summary cards. Average and top-category values are
  calculated in the browser from the already-loaded expense list; totals remain
  authoritative from MySQL/API responses.
- The add form is reused as the edit dialog: `setEditMode()` toggles
  `body.is-editing-expense`, a backdrop, a close button, Escape handling, and a
  fixed-position panel without duplicating form IDs.
- The leaderboard renders rank badges, avatars, accessible progress bars, and a
  highlighted current-user row while reading the same single `users` query.
- Breakpoints at 1120 px, 960 px, and 640 px convert the dashboard to one
  column; below 640 px expense rows become labelled cards and the leaderboard
  becomes a compact list. Focus-visible states and reduced-motion handling are
  included.

## Technology stack

- Node.js 18+
- Express.js
- Sequelize ORM
- MySQL and `mysql2`
- bcryptjs for password hashing
- jsonwebtoken for JWT authentication
- dotenv for environment configuration
- express-rate-limit for login/signup rate limiting
- cookie-parser for cookie handling
- `cashfree-pg` 6.0.6 for Cashfree Sandbox server APIs
- Cashfree JS SDK v3 for sandbox checkout
- axios 1.21.1 for the isolated Cashfree HTTP client and timeout
- Ollama local inference through Node 18+ native `fetch`
- HTML5, CSS3, vanilla JavaScript, and the Fetch API
- Node's built-in test runner (`node:test`)

No frontend framework, Docker, MongoDB, AWS, or real-money payment processing is
used.

## Folder structure

```text
expense-tracker/
├── config/
│   ├── auth.js
│   ├── database.js
│   └── payments.js
├── controllers/
│   ├── ai.js
│   ├── expense.js
│   ├── premium.js
│   └── user.js
├── docs/
│   ├── payment-integration.md
│   └── user-authentication.md
├── middleware/
│   ├── authenticate.js
│   ├── csrf.js
│   ├── rateLimiter.js
│   └── requirePremium.js
├── models/
│   ├── expense.js
│   ├── order.js
│   └── user.js
├── routes/
│   ├── ai.js
│   ├── expense.js
│   ├── premium.js
│   └── user.js
├── services/
│   ├── ai/
│   │   ├── aiService.js
│   │   ├── fallbackProvider.js
│   │   └── ollamaProvider.js
│   ├── cashfree.js
│   └── paymentReconciliation.js
├── utils/
│   └── expenseValidation.js
├── views/
│   └── expense.html
├── public/
│   ├── signup.html
│   ├── login.html
│   ├── css/
│   │   ├── signup.css
│   │   ├── login.css
│   │   └── expense.css
│   └── js/
│       ├── signup.js
│       ├── login.js
│       └── expense.js
├── tests/
│   ├── ai-focused.test.js
│   ├── app.test.js
│   ├── expense-frontend.test.js
│   ├── login.test.js
│   ├── payment-unit.test.js
│   └── validation.test.js
├── .env.example
├── .gitignore
├── app.js
├── package.json
└── README.md
```

## AI architecture

The AI layer is deliberately isolated from the existing expense and payment
code:

```text
routes/ai.js
  → authenticate + CSRF (POST) + AI rate limit + 8 KB body guard
  → controllers/ai.js
  → services/ai/aiService.js
      → services/ai/ollamaProvider.js   (real local inference)
      → services/ai/fallbackProvider.js (deterministic keyword parser)
```

- `aiService.js` owns provider selection, prompt construction, response
  validation, the bounded category cache, deterministic insight metrics, the
  short insight cache, and cache invalidation.
- `ollamaProvider.js` uses native `fetch`, `POST /api/chat`, `format: "json"`,
  temperature `0`, `think: false`, and an `AbortController` timeout from
  `AI_TIMEOUT_MS`.
- `fallbackProvider.js` provides a small keyword classifier and parser for
  offline operation. Its results are always marked `source: "fallback"`.
- Every model response is parsed as JSON and validated against the exact
  category allowlist. Invalid categories never reach the browser.
- Expense descriptions are treated as untrusted data inside explicit
  `DESCRIPTION_START` / `DESCRIPTION_END` delimiters. The system prompt tells the
  model to ignore instructions inside the data.
- Insights are calculated by SQL first. Only aggregates are sent to the model;
  the model cannot change totals or invent transactions.
- The category cache is in-memory, bounded to 60 entries in the browser and 200
  entries on the server, and keyed by a normalized description.
- Insight results are cached per user for 60 seconds and invalidated after every
  successful expense add, edit, or delete.

## Installation

```bash
cd expense-tracker
npm install
```

## MySQL setup

1. Start MySQL locally.
2. Create the development database:

```sql
CREATE DATABASE expense_tracker
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;
```

3. Make sure your MySQL user can create and use the test database
   `expense_tracker_test`. Tests create it if it does not exist.

The application uses `sequelize.sync()` without `force`. This creates missing
tables and indexes but does not drop or recreate existing tables. Startup then
adds the premium columns to an existing `users` table only when they are
missing. Never add `force: true` or `alter: true` when working with real data.

## Ollama setup

1. Install [Ollama](https://ollama.com/) and make sure the local server is
   running at `http://127.0.0.1:11434`.
2. Check that the configured model is installed:

```bash
ollama list
```

3. This project was verified with the already-installed model `qwen3.5:4b`
   (3.3 GB). If it is missing, install it once:

```bash
ollama pull qwen3.5:4b
```

Do not download a model that is already present. The provider checks
`/api/tags` and reports availability through `GET /ai/status`. If Ollama is
stopped, AI endpoints use the deterministic fallback and the dashboard shows
**Fallback mode · Ollama offline**.

## Environment variables

Copy `.env.example` to `.env` and edit the values locally:

```bash
cp .env.example .env
```

```env
PORT=3000
DB_HOST=localhost
DB_PORT=3306
DB_NAME=expense_tracker
DB_USER=your_mysql_user
DB_PASSWORD=your_mysql_password
JWT_SECRET=replace_with_a_random_secret_at_least_32_characters
JWT_EXPIRES_IN=1h
NODE_ENV=development

# Local AI (Ollama). No paid API key is required.
AI_ENABLED=true
AI_PROVIDER=ollama
OLLAMA_BASE_URL=http://127.0.0.1:11434
OLLAMA_MODEL=qwen3.5:4b
AI_TIMEOUT_MS=15000
# AI_RATE_LIMIT_MAX=30
# AI_RATE_LIMIT_WINDOW_MS=900000

# Cashfree Sandbox only. Production credentials are rejected.
CASHFREE_ENVIRONMENT=SANDBOX
CASHFREE_CLIENT_ID=your_cashfree_sandbox_client_id
CASHFREE_CLIENT_SECRET=your_cashfree_sandbox_client_secret
CASHFREE_CUSTOMER_PHONE=9999999999
PREMIUM_PRICE=499.00
PREMIUM_CURRENCY=INR
# CASHFREE_RETURN_URL=http://localhost:3000/expense/dashboard
```

- `.env` is ignored by Git and must never be committed.
- `JWT_SECRET` must be unique, at least 32 characters long, and must not be a
  placeholder. The server refuses to start otherwise.
- Generate a secret with Node.js if needed:

```bash
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
```

- `NODE_ENV=production` makes the auth cookies `Secure`; production must use
  HTTPS.
- `CASHFREE_ENVIRONMENT` must be `SANDBOX`. The server rejects production
  payment mode. Without both client credentials, premium purchases are disabled
  but expenses continue to work.
- `PREMIUM_PRICE` and `PREMIUM_CURRENCY` configure the only price shown by the
  dashboard. The browser cannot override them.
- `CASHFREE_CUSTOMER_PHONE` is a documented Sandbox test phone; identity, name,
  and email still come from the authenticated user.
- Integration tests use `TEST_DB_NAME` (default: `expense_tracker_test`) and do
  not touch the development database.
- `AUTH_RATE_LIMIT_MAX` and `AUTH_RATE_LIMIT_WINDOW_MS` override the login,
  signup, and logout limiter. Defaults are 10 requests per 15 minutes; the test
  suite raises the maximum so it does not block itself.
- `AI_ENABLED` turns the AI layer on or off. `AI_PROVIDER` selects the provider;
  the current implementation supports `ollama` and intentionally falls back for
  unknown providers, so Gemini/OpenAI can be added as another provider module
  later.
- `OLLAMA_BASE_URL` and `OLLAMA_MODEL` select the local Ollama server and model.
  `AI_TIMEOUT_MS` limits each inference request. No provider credentials are
  sent to the browser.
- `AI_RATE_LIMIT_MAX` and `AI_RATE_LIMIT_WINDOW_MS` control the dedicated AI
  endpoint limiter. Defaults are 30 requests per 15 minutes.

## Running the application

```bash
npm start
```

Open:

| Page | URL |
|---|---|
| Signup | `http://localhost:3000/` or `http://localhost:3000/signup` |
| Login | `http://localhost:3000/login` |
| Protected dashboard | `http://localhost:3000/expense/dashboard` |

After signup, the frontend redirects to `/login`. After login, it redirects to
the dashboard. An unauthenticated dashboard request receives HTTP 401.

## API endpoints

### Authentication

#### `POST /user/signup`

```json
{
  "name": "Test User",
  "email": "test@example.com",
  "password": "ExamplePassword123"
}
```

Responses:

- `201` user created
- `400` validation failure
- `409` `Email already registered`
- `429` too many requests
- `500` safe generic server error

#### `POST /user/login`

```json
{
  "email": "test@example.com",
  "password": "ExamplePassword123"
}
```

On success (`200`), sets:

- `token`: `HttpOnly`, `SameSite=Lax` JWT cookie.
- `csrf_token`: readable CSRF cookie.

Both incorrect passwords and unknown emails return the same
`401 Invalid email or password.` message.

#### `POST /user/logout`

Clears both authentication cookies and returns `200`.

### Authenticated helpers

#### `GET /api/me`

Returns the authenticated user's public profile (`id`, `name`, `email`,
`isPremium`).

#### `GET /user/profile`

Returns only `id`, `name`, `email`, and `isPremium`. The dashboard uses this to
restore the premium badge after refresh or login.

#### `GET /api/csrf-token`

Returns a new CSRF token and stores the same value in the `csrf_token` cookie.
Use the returned value in the `X-CSRF-Token` header.

### Expenses

All expense endpoints require the JWT cookie.

#### `POST /expense/add-expense`

Headers:

```text
Content-Type: application/json
X-CSRF-Token: <token from /api/csrf-token or login cookie>
```

Body:

```json
{
  "amount": "250.00",
  "description": "Lunch",
  "category": "Food"
}
```

Ownership comes only from `request.user.id`. If a request includes `userId`, it
is ignored. Success is `201` with the newly created expense. Validation failures
are `400`; missing/invalid authentication is `401`; CSRF failure is `403`.

The expense insert and `users.total_expense` increment run in one transaction
with the owner row locked first. If either statement fails, both roll back. The
increment uses SQL decimal arithmetic, never JavaScript floating point.

Allowed categories: `Food`, `Petrol`, `Salary`, `Shopping`, `Travel`,
`Utilities`, `Entertainment`, `Healthcare`, `Education`, `Rent`, `Other`.
`Salary` is treated as an expense category for this assignment, not income.

Amount rules:

- greater than zero
- at most two decimal places
- at most `9999999999.99`
- stored as `DECIMAL(12,2)`

Description rules: required after trimming, at most 255 characters.

#### `GET /expense/get-expenses`

Returns only the authenticated user's expenses, newest first. A user with no
expenses receives `{ "expenses": [] }`.

#### `DELETE /expense/delete-expense/:id`

Requires `X-CSRF-Token`. Deletes only when both the expense ID and the
authenticated user ID match. Returns the same `404 Expense not found.` for a
missing expense and for another user's expense.

The owner row is locked before the expense row. The stored total is decremented
in the same transaction as the delete, so a failure rolls back both. A repeated
delete finds no expense and returns `404` without decrementing the total again.

#### `PUT /expense/update-expense/:id`

Requires `X-CSRF-Token`. Partially or fully updates the authenticated user's
expense. Only `amount`, `description`, and `category` may be updated; the
`id`, `userId`, and `createdAt` are never modified.

Headers:

```text
Content-Type: application/json
X-CSRF-Token: <token from /api/csrf-token or login cookie>
```

Body:

```json
{
  "amount": "350.00",
  "description": "Lunch with friends",
  "category": "Food"
}
```

Responses:

- `200` Expense updated successfully. Body contains `{ message, expense: { id, amount, description, category, date } }`.
- `400` Invalid expense ID, or invalid amount/description/category.
- `401` Unauthenticated request.
- `404` Expense not found or not owned by the current user (same 404 for both cases to prevent IDOR).
- `500` Unexpected server error.

Allowed categories: `Food`, `Petrol`, `Salary`, `Shopping`, `Travel`,
`Utilities`, `Entertainment`, `Healthcare`, `Education`, `Rent`, `Other`.

Amount rules:
- greater than zero
- at most two decimal places
- at most `9999999999.99`
- stored as `DECIMAL(12,2)`

Description rules: required after trimming, at most 255 characters.

Ownership is enforced in the database query (`WHERE id = :id AND userId = :userId`). The same 404 response is returned for a missing expense and for another user's expense (no IDOR/BOLA vulnerability).

PUT and PATCH lock the owner row, then the expense row, inside one transaction.
The new amount is applied to `users.total_expense` as
`+ CAST(:newAmount AS DECIMAL(18,2)) - CAST(:oldAmount AS DECIMAL(18,2))`, so the
stored total moves by the exact difference without JavaScript float math. A
PATCH that only changes `description` or `category` does not touch the total. A
transaction failure rolls back both the expense update and the total adjustment.

### AI assistant

All AI endpoints require the JWT cookie. `POST` endpoints also require
`X-CSRF-Token`. They are protected by a dedicated rate limiter and reject
request bodies larger than 8 KB.

#### `GET /ai/status`

Returns provider availability without exposing credentials:

```json
{
  "enabled": true,
  "provider": "ollama",
  "model": "qwen3.5:4b",
  "available": true,
  "fallbackAvailable": true,
  "reason": null
}
```

#### `POST /ai/categorize`

Request:

```json
{ "description": "Lunch at Domino's" }
```

Response:

```json
{ "category": "Food", "source": "ai", "model": "qwen3.5:4b", "latencyMs": 1017 }
```

The model may only return one of the exact categories used by the expense
form. Unknown categories are rejected and replaced by the deterministic
fallback. Offline responses use `"source": "fallback"` and never claim to be AI.

#### `POST /ai/parse-expense`

Request:

```json
{ "text": "Spent 350 rupees on lunch at Domino's" }
```

Response:

```json
{
  "amount": "350",
  "description": "Lunch at Domino's",
  "category": "Food",
  "source": "ai",
  "amountMissing": false
}
```

If the amount is missing, `amount` is `null` and `amountMissing` is `true`. The
browser then asks the user to enter or confirm the amount. Smart Add only fills
the existing form; it never saves automatically.

#### `GET /ai/insights`

Returns deterministic metrics plus a short AI explanation:

```json
{
  "metrics": {
    "totalExpenses": 350,
    "categoryBreakdown": [
      { "category": "Food", "amount": 250 },
      { "category": "Travel", "amount": 100 }
    ],
    "highestCategory": { "category": "Food", "amount": 250 },
    "currentMonthExpenses": 100,
    "previousMonthExpenses": 250,
    "percentageChange": -60,
    "transactionCount": 2
  },
  "summary": "You have 2 transactions totaling ₹350.00...",
  "suggestions": [
    "Review Food expenses and set a simple monthly limit."
  ],
  "source": "ai",
  "model": "qwen3.5:4b",
  "latencyMs": 1200,
  "generatedAt": "2026-12-04T08:00:00.000Z"
}
```

Metrics are calculated with SQL from the authenticated user's expenses only.
The model receives aggregates, not raw descriptions or other users' data. The
result is cached for 60 seconds and invalidated by expense add/edit/delete.
Insufficient data produces an explicit message, not invented trends.

#### Frontend AI behavior

- Typing a description schedules categorization after 600 ms.
- **AI is analyzing...** appears while the request is running.
- The suggested category is selected automatically and marked **AI Suggested**.
- Fallback choices are labelled **Fallback suggestion** and the header shows
  **Fallback mode · Ollama offline**.
- A manual category change cancels the in-flight suggestion and is never
  overwritten.
- Submitting before the debounce finishes awaits the same suggestion, so an
  available AI suggestion is never skipped.
- Repeated normalized descriptions use a bounded browser cache.

### Premium membership payments

The dashboard shows an upper-right **Buy Premium Membership** button with the
server-configured price. Payments use Cashfree Sandbox only. A browser callback
or redirect is never proof of payment.

#### `GET /api/premium/status`

Authenticated. Returns `isPremium`, the server price/currency,
`paymentsEnabled`, and `SANDBOX`. It never returns credentials.

The dashboard uses this response, together with `GET /api/me`, to show the exact
**You are a premium user now** headline. Because both checks read the MySQL
`users.is_premium` value, the headline survives a refresh and a fresh login.

#### `GET /api/premium/leaderboard`

Authenticated and premium-only. Returns `401` without a JWT and `403` for a
non-premium user. The leaderboard reads the precomputed
`users.total_expense` value with one `User.findAll` query. There is no `JOIN`,
`SUM`, or `GROUP BY`, and no per-user follow-up query:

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

The query is served by `users_total_expense_idx` and sorts by
`total_expense DESC, id ASC` for deterministic tie handling. Only `id`, `name`,
and the total are selected; email, password, and payment data are never loaded.
The API maps the rows to the existing response shape:

```json
{
  "leaderboard": [
    { "rank": 1, "userId": 7, "name": "Asha", "totalAmount": 1250.5 },
    { "rank": 2, "userId": 3, "name": "Ravi", "totalAmount": 900 }
  ]
}
```

The premium dashboard auto-loads this table and highlights the current user's
row. The **Show Leaderboard** button refreshes it on demand.

Totals are kept current by every expense write, so the read path never
recalculates them. To audit drift without changing data, run:

```bash
node scripts/reconcile-total-expenses.js
```

It lists users whose stored total differs from `SUM(expenses.amount)` and exits
non-zero when it finds any. Add `--fix` to repair those totals with the same SQL
aggregation used by the startup backfill.

#### `POST /api/premium/orders`

Authenticated and CSRF-protected. Creates or safely reuses a local `PENDING`
order before opening checkout. Owner, amount, and currency are derived from the
JWT user and server configuration. Premium users receive `409`; missing
credentials return `503`; provider failures are persisted as `FAILED`.

#### `POST /api/premium/orders/:orderId/verify`

Authenticated and CSRF-protected. Looks up the order by both ID and
`request.user.id`, re-fetches `PGOrderFetchPayments` from Cashfree, and updates
the ledger transactionally. The success message is exactly
`Transaction successful`; confirmed failure is exactly `TRANSACTION FAILED`.
Uncertain, incomplete, abandoned, timed-out, or still-processing attempts remain
`PENDING`. `SUCCESSFUL` is terminal and is never downgraded.

#### `POST /api/premium/webhook`

Public Cashfree callback without JWT/CSRF. It requires
`x-webhook-signature` and `x-webhook-timestamp`, verifies the HMAC over the
exact raw request body with the installed SDK, then re-fetches payment history
instead of trusting the payload. Forged or tampered requests receive `401`;
unknown orders are acknowledged; duplicate events are idempotent.

Full payment design, sandbox setup, and limitations:
[`docs/payment-integration.md`](docs/payment-integration.md).

## Database schema

### `users`

| Column | Type | Constraints |
|---|---|---|
| `id` | INTEGER | Primary key, auto-increment |
| `name` | VARCHAR(100) | NOT NULL |
| `email` | VARCHAR(255) | NOT NULL, UNIQUE |
| `password` | VARCHAR(255) | NOT NULL, bcrypt hash only |
| `is_premium` | BOOLEAN | NOT NULL, default `false` |
| `premium_activated_at` | DATETIME | Nullable, first verified activation |
| `total_expense` | DECIMAL(18,2) | NOT NULL, default `0`, indexed for the leaderboard |
| `created_at` | DATETIME | NOT NULL |
| `updated_at` | DATETIME | NOT NULL |

Premium and `total_expense` columns are added by a startup migration only when
missing. Existing rows retain `is_premium = false`. When `total_expense` is
first added, the migration backfills it from `SUM(expenses.amount)` per user.
The migration runs inside `initializeDatabase()` before `app.listen()`, so the
server cannot accept expense writes during the backfill. A separate
`users_total_expense_idx` index supports the leaderboard ordering.

### `expenses`

| Column | Type | Constraints |
|---|---|---|
| `id` | INTEGER | Primary key, auto-increment |
| `amount` | DECIMAL(12,2) | NOT NULL, positive |
| `description` | VARCHAR(255) | NOT NULL |
| `category` | VARCHAR(50) | NOT NULL |
| `user_id` | INTEGER | NOT NULL, FK → `users.id`, indexed |
| `created_at` | DATETIME | NOT NULL |
| `updated_at` | DATETIME | NOT NULL |

### `orders`

| Column | Type | Constraints |
|---|---|---|
| `id` | INTEGER | Primary key, auto-increment |
| `merchant_order_id` | VARCHAR(64) | NOT NULL, UNIQUE, Cashfree `order_id` |
| `cashfree_order_id` | VARCHAR(64) | Nullable, Cashfree `cf_order_id` |
| `user_id` | INTEGER | NOT NULL, FK → `users.id`, indexed, cascade delete |
| `amount` | DECIMAL(12,2) | NOT NULL |
| `currency` | VARCHAR(3) | NOT NULL |
| `status` | ENUM | `PENDING`, `SUCCESSFUL`, `FAILED` |
| `payment_session_id` | VARCHAR(512) | Nullable checkout session |
| `cashfree_payment_id` | VARCHAR(64) | Nullable successful/last attempt ID |
| `failure_reason` | VARCHAR(500) | Nullable, sanitised reason |
| `created_at` | DATETIME | NOT NULL |
| `updated_at` | DATETIME | NOT NULL |

Indexes cover `user_id`, `status`, `(user_id, status)`, and `created_at`.

Relationships:

```js
User.hasMany(Expense, {
  foreignKey: { name: "userId", allowNull: false },
  as: "expenses",
});

Expense.belongsTo(User, {
  foreignKey: { name: "userId", allowNull: false },
  as: "user",
});

User.hasMany(Order, {
  foreignKey: { name: "userId", allowNull: false },
  as: "orders",
});

Order.belongsTo(User, {
  foreignKey: { name: "userId", allowNull: false },
  as: "user",
});
```

- One user has many expenses and many payment attempts.
- Every expense and order belongs to exactly one user.
- `expenses.user_id` and `orders.user_id` reference `users.id`.
- `ON DELETE CASCADE` removes owned rows if a user is deleted.
- Existing expense rows are never assigned to arbitrary users. The test suite
  checks for unowned rows instead of inventing an owner.
- Order owner, amount, and currency are never accepted from the browser.

## Authentication architecture

1. Signup hashes the password with bcrypt (10 salt rounds). Only the hash is
   stored.
2. Login loads the user by normalized email and calls `bcrypt.compare()`.
3. After a successful comparison, `jwt.sign()` creates a token containing only
   `{ userId }` plus standard timestamps.
4. The token is sent in an `HttpOnly`, `SameSite=Lax` cookie. In production the
   cookie is `Secure`.
5. CSRF protection uses a `csrf_token` cookie and a matching `X-CSRF-Token`
   header on state-changing expense requests.
6. `middleware/authenticate.js` extracts the cookie, calls `jwt.verify()` with
   `algorithms: ["HS256"]`, checks expiration, loads the user from MySQL, and
   attaches it to `request.user`.
7. Missing, malformed, expired, tampered, incorrectly signed, or
   nonexistent-user tokens all receive HTTP 401.
8. Logout clears the cookies.
9. `config/auth.js` validates that `JWT_SECRET` is present, long enough, and not
   a known placeholder before the server starts.

The protected HTML is in `views/expense.html`, outside `public/`. The dashboard
route is registered before static middleware, so fetching the HTML file directly
cannot bypass authentication.

## Expense management flow

1. The user logs in and is redirected to `/expense/dashboard`.
2. The dashboard fetches `/api/me` for the greeting, rotates the CSRF token, and
   calls `GET /expense/get-expenses`.
3. Expenses are rendered with safe `textContent` DOM nodes. No user-generated
   description is inserted with `innerHTML`.
4. Typing a description asks the AI for a category after a 600 ms debounce. The
   suggestion fills the category select and is marked **AI Suggested**; the user
   can change it at any time.
5. **Smart Add Expense** parses a sentence such as
   `Spent 350 rupees on lunch at Domino's`, fills the existing amount,
   description, and category fields, and waits for the user to review and click
   **Add Expense**.
6. **Generate Insights** calls `GET /ai/insights`. The app calculates the
   metrics first, then asks the model only to explain them.
7. Adding an expense sends only `{ amount, description, category }`. The server
   derives `userId` from the JWT.
8. **Editing an expense**: the user clicks the **Edit** button on any expense row,
   which opens a prepopulated edit form. After updating amount, description, or
   category and confirming, the server validates and persists the change. The
   affected row updates without a full page reload. The total spent recalculates.
9. A confirmed expense is added to the existing table immediately; the form
   resets and totals update.
10. Deleting asks for confirmation, waits for the backend, then removes the row.
11. Every add/edit/delete updates `users.total_expense` inside the same database
    transaction using SQL decimal arithmetic, so totals stay consistent without
    JavaScript floating-point math. The same operations invalidate that user's
    cached AI insights.
12. A `401` shows a session-expired message and redirects to login.

## Security controls

- bcrypt password hashing; no plaintext passwords or hashes in API responses.
- JWT signed and verified with an environment secret and `HS256`.
- Token expiration is enforced.
- Tokens stored in `HttpOnly` cookies, not `localStorage`.
- CSRF header/cookie verification for add/delete and AI POST endpoints.
- Rate limiting on signup/login/logout plus a dedicated AI endpoint limiter.
- AI request bodies are capped at 8 KB before inference.
- AI model output is validated against the exact category allowlist; invalid
  categories fall back safely.
- AI prompts treat descriptions as untrusted data and never execute model SQL,
  JavaScript, or tool calls.
- AI insights receive only aggregated metrics for the authenticated user; raw
  expense descriptions and other users' data are never sent.
- Server-side validation for every expense field.
- Explicit allowlist of request fields; no spreading `request.body` into models.
- Ownership enforced in expense/order `SELECT`, `DELETE`, and verification queries.
- Same 404 for missing and cross-user expenses or payment orders.
- Premium price, currency, owner, and customer identity are derived server-side.
- Browser payment callbacks and redirects are never treated as proof of payment.
- Cashfree payment history is re-fetched and reconciled server-side before any
  premium activation.
- `SUCCESSFUL` orders and premium membership are never downgraded.
- Webhook HMAC is verified against the exact raw body and timestamp; forged or
  tampered webhooks are rejected.
- Webhook and verification updates use transactions and row locks for idempotency.
- Parameterized Sequelize queries protect against SQL injection.
- Safe DOM rendering protects against XSS in descriptions.
- Generic 500/provider responses avoid leaking stack traces, SQL errors, or
  provider details.
- `.env` is ignored; `.env.example` contains only placeholders.
- Cashfree production mode is rejected by configuration validation.

## Testing

### Frontend/source tests (no MySQL)

```bash
node --test tests/login.test.js tests/validation.test.js tests/expense-frontend.test.js tests/payment-unit.test.js
```

### Focused leaderboard totals tests (requires MySQL credentials in `.env`)

```bash
node --test tests/leaderboard-totals.test.js
```

This file contains exactly five tests for the migration backfill, concurrent
additions, duplicate-delete protection, PUT/PATCH adjustment plus rollback, and
the single-query leaderboard read.

### Focused AI tests (requires MySQL, Ollama and Chrome/Edge)

```bash
node --test tests/ai-focused.test.js
```

This file contains exactly five tests:

1. Real Ollama categorization for Food, Travel, and Shopping.
2. Real Ollama smart parsing, including a missing amount.
3. Invalid model output, prompt injection, and provider failure handling
   (deterministic mocked provider).
4. Deterministic, user-scoped insight metrics.
5. A real headless Chrome/Edge browser workflow: automatic suggestion, manual
   override, Smart Add, and successful expense saving.

Actual result on 2026-12-04:

```text
tests 5
suites 0
pass 5
fail 0
duration_ms ~13190
```

Recorded real model latencies and responses (same run):

```text
Lunch at Domino's        -> Food        (ai), 899 ms
Uber ride to office      -> Travel      (ai), 772 ms
Bought shoes from Amazon -> Shopping    (ai), 758 ms
Spent 350 rupees on lunch at Domino's
  -> { amount: "350", description: "Lunch at Domino's", category: "Food" }, 1449 ms
Uber ride to office
  -> { amount: null, amountMissing: true, category: "Travel" }, 1295 ms
```

The browser test observed **AI Suggested**, a manual override to `Travel`,
Smart Add filling `350 / Lunch at Domino's / Food`, and
`Expense added successfully.` A PNG screenshot was written to the temporary
directory during the run; no screenshot or test artifact is committed.

The mocked provider test does **not** prove real model integration. Tests 1, 2,
and the browser test perform real inference against the local `qwen3.5:4b`
model.

#### Manual browser demo on `localhost:3000`

The normal application (not the test harness) was restarted and driven through
real headless Chrome against the live `qwen3.5:4b` model:

```text
Lunch at Domino's.        -> Food          (AI Suggested)
Uber ride to office.      -> Travel        (AI Suggested)
Bought shoes from Amazon. -> Shopping      (AI Suggested)
Netflix subscription.     -> Entertainment (AI Suggested)
Paid electricity bill.    -> Utilities     (AI Suggested)
```

- A manual override to `Travel` hid the AI badge and was preserved.
- Smart Add parsed `Spent 350 rupees on lunch at Domino's.` into
  `350 / Lunch at Domino's / Food`; it did not save automatically.
- After the user clicked **Add Expense**, the expense saved and the total
  updated to `₹350.00`.
- **Generate Insights** returned deterministic metrics plus an AI explanation
  that used `₹` and correctly stated that no percentage change was available.
- With Ollama stopped, the dashboard showed `Fallback mode · Ollama offline`.
  `Petrol fill at Indian Oil pump.` was categorized as `Petrol` with a
  `Fallback suggestion` badge, and a `₹450.00` expense still saved successfully.
- Ollama was restarted and `GET /api/tags` again listed `qwen3.5:4b`.

Demo screenshots were captured to the operating-system temporary directory under
`opencode/expense-ai-demo`; none are committed.

### Focused UI redesign tests (requires MySQL, Ollama and Chrome/Edge)

```bash
node --test tests/ui-redesign-focused.test.js
```

This file contains exactly five browser-driven tests:

1. Redesigned login, signup, and dashboard render with the palette tokens, a
   two-column auth layout, four summary cards, a gradient navbar, and no
   horizontal overflow.
2. Add, edit, and delete work through the redesigned form, including the edit
   dialog, average/top-category cards, and the empty state.
3. The premium banner, persistent premium badge, and leaderboard rank badges and
   progress bars render against the optimized single-query leaderboard endpoint.
4. Real local Ollama categorization and Smart Add work in the redesigned UI.
5. AI insights render deterministic metrics, a simulated provider failure falls
   back gracefully, and the 390 px mobile layout stacks cards without overflow.

Actual result on 2026-12-04:

```text
tests 5
suites 0
pass 5
fail 0
duration_ms ~22426
```

The same run observed a real `qwen3.5:4b` suggestion for
`Lunch at Domino's` (`Food`, **AI Suggested**, ~11.2 s), Smart Add filling
`350 / Lunch at Domino's / Food`, the edit dialog saving `₹425.00`, insights
metrics (`Total ₹425.00`, `Transactions 1`), and a 390 px layout with no
horizontal overflow. The live application was restarted on `localhost:3000`
and re-verified separately with zero browser console errors.

### Full suite (requires MySQL credentials in `.env`)

```bash
npm test
```

The integration suite:

- creates/uses an isolated `expense_tracker_test` database;
- uses unique emails per run;
- never issues `DROP DATABASE`, `sync({ force: true })`, or deletes real user
  data.

Coverage includes:

- signup, login, wrong password, missing/invalid/expired/tampered/wrongly signed
  JWTs, nonexistent-user tokens;
- protected dashboard and direct static-file bypass attempts;
- logout and CSRF enforcement;
- add/get/delete expense validation;
- database schema, DECIMAL precision, foreign key, and index checks;
- two-user isolation, cross-user read/delete denial, forged `userId` rejection;
- persistence after a refresh-style re-fetch and an HTTP server restart;
- premium column migration, order `DECIMAL(12,2)`, status enum, unique merchant
  order ID, owner foreign key, and indexes;
- server-priced premium status with no secret leakage and expenses working when
  Cashfree credentials are absent;
- local `PENDING` order creation before checkout and safe reuse of an active
  attempt;
- provider-order failure persistence and a failed-then-later-verified success;
- pending, abandoned, mismatched, and timed-out payment histories;
- owner-scoped verification, authentication, CSRF, and premium repurchase
  rejection;
- forged, missing, and tampered webhook signatures, payload distrust, replay
  idempotency, and terminal-success protection;
- premium badge and **You are a premium user now** headline persistence across
  refresh, logout, and fresh login;
- premium-only leaderboard access, total-spend ranking, safe response fields, and
  current-user highlighting;
- migration backfill, transactional add/edit/delete totals, exact decimal
  adjustment, duplicate-delete protection, rollback on failure, and the
  single `users`-table leaderboard query with no JOIN/SUM/GROUP BY;
- frontend sandbox SDK URL, server-driven price, and backend-verification
  contract.

Payment tests stub only the Cashfree provider methods. They use real HMAC
generation and SDK signature verification. They do **not** create real Sandbox
orders. See
[`docs/payment-integration.md`](docs/payment-integration.md#sandbox-setup-and-real-testing)
for separate real Sandbox testing steps.

### Screenshots

The focused browser test captures real headless Chrome/Edge screenshots of the
redesigned signup, login, dashboard, Smart Add, edit dialog, insights, mobile
layout, and premium leaderboard. The PNGs are written to the operating-system
temporary directory (`opencode/expense-ui-redesign` and
`opencode/expense-ui-redesign-live`) during the run and are not committed. The
source repository does not contain fabricated or placeholder screenshots.

### Videos

The supplied YouTube links returned only titles/site metadata when fetched. The
implementation follows the written requirements and the project code; no claim
is made that the videos were watched.

## Known limitations

- This assignment implements expense editing as the final CRUD operation.
  All add, view, edit, and delete functionality is complete.
- Premium membership is a single lifetime flag. Expiry, renewals, plan tiers,
  refunds, and cancellation are out of scope.
- Payments are Cashfree Sandbox only. Production payment mode is rejected.
- Real Sandbox checkout and webhook delivery require valid Sandbox credentials
  and a public HTTPS endpoint. Those secrets are not committed, and local webhook
  delivery requires a temporary tunnel.
- Checkout is browser-driven. If the browser closes before returning, the order
  remains `PENDING` until a later verification or webhook reconciliation.
- Login/successful authentication is cookie-based. A full production deployment
  must use HTTPS and set `NODE_ENV=production` so cookies are `Secure`.
- Rate limiting is in-memory per process; a multi-instance deployment would need
  a shared store such as Redis.
- CSRF protection is implemented for expense and premium mutations. Logout is
  not a data-reading operation but could also be CSRF-protected in a future
  revision.
- The integration tests require a local MySQL account with permission to use the
  test database. Without credentials, only frontend/source and pure payment tests
  can run.
- The test suite restarts the HTTP server in-process for persistence testing. It
  does not restart the operating-system process.
- AI features depend on a local Ollama process and the configured model. When
  Ollama is stopped, the deterministic fallback keeps expenses usable but its
  classification quality is lower than real model inference.
- AI inference latency depends on the machine and on whether the model is already
  loaded. The first request after a cold start can take several seconds.
- The fallback classifier is intentionally lightweight and does not cover every
  Hinglish phrase; the Ollama prompt handles broader phrasing when available.
- AI insights are cached for 60 seconds per user and generated only on demand.
  The model is never the source of truth for a financial total.
- Adding Gemini or OpenAI later means adding another provider module behind
  `aiService.js`; no paid provider is configured in this repository.

## GitHub repository

- Repository: <https://github.com/Abhinaybethi/sharpner-tasks.git>
- Branch: `master`

## License

UNLICENSED — created for the Sharpener assignment.
