# Expense Tracker — Authenticated Daily Expenses

**Live application:** https://expense-tracker-ab2026.duckdns.org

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

The AI features use an **embedded, quantized MiniLM model**
(`Xenova/all-MiniLM-L6-v2`, INT8 ONNX) that runs on the CPU through
`@huggingface/transformers`. No Ollama process, external AI server, GPU, paid API
key, or language-model arithmetic is used. The model is downloaded once
(**21.91 MiB weights, 22.59 MiB total cache**), then runs fully offline. Every
response is validated against the exact category allowlist, and a deterministic
fallback keeps the app working if the model cannot load.

## Project overview

- Signup form with client and server validation.
- Login with bcrypt password verification and a signed JWT.
- Protected expense dashboard served outside the public static directory.
- Add, list, and delete expenses through authenticated REST APIs.
- **Server-side pagination** of the expense table: 10 rows per page, `page`/`limit`
  query parameters with controlled validation, a First/Previous/numbered/
  Next/Last control with ellipses, and a `Showing X–Y of Z expenses` range label.
  The dashboard total, the average, the top category, the premium leaderboard and
  the AI insights are computed from **all** expenses, never from one page.
- Server-priced **Buy Premium Membership** button, persistent premium badge, and
  the **You are a premium user now** headline after verified activation.
- Premium-only **User leaderboard** ranked by each user's total expenses.
- Cashfree Sandbox order creation, backend verification, and signed webhooks.
- **Embedded on-device AI** category suggestions with a 600 ms debounce,
  stale-request cancellation, a bounded in-memory embedding cache, an
  **AI Suggested** badge, and manual override.
- **Smart Add Expense** natural-language entry that deterministically extracts
  ₹/INR/Rs amounts (including `k`, `lakh`, and Indian comma grouping) and a
  description, then categorizes them. Missing or ambiguous amounts are never
  invented.
- **Statistical spending insights** generated on demand from user-scoped SQL
  metrics, with z-score anomaly detection and recurring-subscription detection.
  Explanations are deterministic templates, not generative text.
- **Personalization** from confirmed manual corrections: only a SHA-256
  description hash and an AES-256-GCM-encrypted embedding are stored, scoped to
  one user, with no full neural retraining.
- Deterministic fallback categorization and insight text when the model is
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
- The dashboard shows four summary cards. The total, the transaction count, the
  average and the top category are rendered from the **server-side summary**
  (`summary` in the paginated response), which aggregates every expense of the
  user in SQL. They are never derived from the ten rows of the current page.
  Totals remain authoritative from MySQL/API responses.
- The add form is reused as the edit dialog: `setEditMode()` toggles
  `body.is-editing-expense`, a backdrop, a close button, Escape handling, and a
  fixed-position panel without duplicating form IDs.
- The leaderboard renders rank badges, avatars, accessible progress bars, and a
  highlighted current-user row while reading the same single `users` query.
- Breakpoints at 1120 px, 960 px, and 640 px convert the dashboard to one
  column; below 640 px expense rows become labelled cards, the pagination bar
  wraps onto two lines, and the leaderboard becomes a compact list.
  Focus-visible states and reduced-motion handling are included.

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
- `@huggingface/transformers` 4.3.2 with `onnxruntime-node` for embedded CPU
  inference (no external AI server)
- HTML5, CSS3, vanilla JavaScript, and the Fetch API
- Node's built-in test runner (`node:test`)

No frontend framework, Docker, MongoDB, AWS, or real-money payment processing is
used.

## Production reliability: async/await and transactions

All application controllers, middleware, database services, and route handlers
use `async`/`await` with `try`/`catch`. There are no remaining application-level
`.then()`/`.catch()` Promise chains, no `async` callbacks passed to `forEach`,
no un-awaited database operations, and no path that writes two HTTP responses.
The only Promise sequencing left in the backend is the intentional in-process
per-user order queue described below. Existing status codes and JSON response
shapes are unchanged.

Every state-changing database workflow uses a **managed Sequelize
transaction**. The callback receives one transaction object, and every related
query receives that same object. Read-only `GET` endpoints and AI-inference-only
`POST` endpoints do not open transactions.

| Workflow | Transaction boundary |
| --- | --- |
| User registration | Password hashed before the transaction; email check and user insert share one short transaction. The unique index remains the final race guard. |
| Expense add | Lock owner row → insert expense → exact decimal increment → commit. |
| Expense PUT/PATCH | Lock owner row → lock expense row → update fields → exact decimal difference → non-negative check → commit. |
| Expense delete | Lock owner row → lock expense row → owner-scoped lookup → destroy → exact decimal decrement → non-negative check → commit. |
| Premium order prepare | Lock user → expire stale checkout → insert local `PENDING` order → commit. |
| Premium order finalize/fail | Short transaction updates provider IDs or persists `FAILED` after the external call returns. |
| Premium activation (verification/webhook) | Lock order and user → mark order `SUCCESSFUL` once → activate membership → commit. |
| AI correction persistence | Short transaction finds and locks the user/description row, then updates or inserts exactly one correction. |

Expense mutations always acquire locks in the same order: **owner row first,
expense row second**. This consistent ordering prevents concurrent
add/edit/delete requests from deadlocking. `users.total_expense` is updated with
SQL `DECIMAL(18,2)` arithmetic (`+ CAST(:amount AS DECIMAL(18,2))` and similar),
never JavaScript floating point.

External work is never performed while a database transaction is open. Cashfree
order creation and payment-history fetches happen between short prepare/finalize
transactions. The MiniLM model runs outside transactions, and AI correction
persistence starts only after the embedding has been computed. Payment
idempotency is preserved: a successful order is terminal, duplicate webhooks are
safe, and an active checkout is reused instead of creating a second provider
order. A small in-process per-user queue serialises order creation so a
double-click cannot create two provider orders while waiters never hold database
row locks.

### Atomicity and rollback

A managed transaction commits only when every statement inside it succeeds. If
the expense row changes but the total update or consistency check fails, Sequelize
rolls back the whole callback, restoring the original row and total. This
protects against partial updates, duplicate deductions, and leaderboard drift.

If an amount-changing operation would leave a stored total below zero, the
application does **not** clamp it to zero. The inconsistency is detected inside
the transaction, the operation is aborted with `409 Conflict`, and the
transaction rolls back so the discrepancy can be inspected. The regular
read-only audit is:

```bash
node scripts/reconcile-total-expenses.js
```

It compares `users.total_expense` with `SUM(expenses.amount)` without changing
personal data. On 2026-12-04 it reported:
`total_expense is consistent with expenses for every user.`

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
│   ├── E2E_VERIFICATION_REPORT.md
│   ├── payment-integration.md
│   ├── screenshots/
│   │   ├── pagination-mobile-390.png
│   │   ├── pagination-page-1-first.png
│   │   ├── pagination-page-2-middle.png
│   │   └── pagination-page-3-last.png
│   └── user-authentication.md
├── middleware/
│   ├── authenticate.js
│   ├── csrf.js
│   ├── rateLimiter.js
│   └── requirePremium.js
├── models/
│   ├── aiCorrection.js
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
│   │   ├── amountParser.js
│   │   ├── categoryExamples.js
│   │   ├── correctionStore.js
│   │   ├── fallbackProvider.js
│   │   └── minilmProvider.js
│   ├── cashfree.js
│   └── paymentReconciliation.js
├── scripts/
│   ├── database/
│   │   ├── setup_test_db.js
│   │   ├── setup_test_db2.js
│   │   ├── setup_test_db3.js
│   │   └── setup_test_db.sql
│   ├── development/
│   │   ├── start_app.ps1
│   │   └── start_server.ps1
│   ├── diagnostics/
│   │   ├── run_check.ps1
│   │   ├── run_diag.ps1
│   │   └── run_diag2.ps1
│   ├── testing/
│   │   ├── run_tests.ps1
│   │   ├── test_flow.ps1
│   │   └── test_runner.ps1
│   ├── reconcile-total-expenses.js
│   └── warm-ai.js
├── artifacts/
│   └── testing/            (generated test output, git-ignored)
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
│   ├── ai-embedded-focused.test.js
│   ├── app.test.js
│   ├── expense-edit-focused.test.js
│   ├── expense-frontend.test.js
│   ├── leaderboard-totals.test.js
│   ├── login.test.js
│   ├── payment-unit.test.js
│   ├── premium-features.test.js
│   ├── production-readiness-focused.test.js
│   ├── ui-redesign-focused.test.js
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
      → services/ai/minilmProvider.js    (embedded quantized CPU inference)
      → services/ai/amountParser.js      (deterministic rupee parsing)
      → services/ai/correctionStore.js   (encrypted per-user personalization)
      → services/ai/fallbackProvider.js  (deterministic keyword parser)
```

- `aiService.js` owns provider selection, response validation, the bounded
  category cache, deterministic insight metrics, personalization orchestration,
  the short insight cache, and cache invalidation.
- `minilmProvider.js` loads `Xenova/all-MiniLM-L6-v2` once with `dtype: "q8"`
  (`onnx/model_quantized.onnx`) on `device: "cpu"`. It precomputes category anchor
  embeddings at warm-up, bounds the embedding cache, limits concurrent inference,
  and reuses a single load promise. `AI_ALLOW_MODEL_DOWNLOAD=false` forces
  local-only loading.
- `amountParser.js` extracts money deterministically. It supports `₹`, `INR`,
  `Rs`, `rupees`, `/-`, Indian comma grouping, decimals, and `k`/`thousand`/
  `lakh`/`crore` multipliers. Multiple competing values are reported as
  ambiguous instead of guessed.
- `correctionStore.js` stores only a SHA-256 description hash plus an
  AES-256-GCM-encrypted embedding for confirmed corrections. Examples are scoped
  by `user_id` and never shared between users.
- Category assignment uses cosine similarity to representative example
  embeddings. A calibrated similarity threshold and top-category margin mark
  uncertain guesses; the raw similarity is never presented as calibrated
  confidence.
- `fallbackProvider.js` provides a small keyword classifier for offline
  operation. Its results are always marked `source: "fallback"`.
- Every model result is validated against the exact category allowlist. Invalid
  categories never reach the browser.
- Insights are calculated by SQL first: totals, month-over-month change,
  category breakdown, population standard deviation, z-score anomalies, and
  detected recurring cadences. Explanations are deterministic templates; no
  language model is asked to compute or invent a financial total.
- The category cache is in-memory and bounded on both server and browser.
- Insight results are cached per user for 60 seconds and invalidated after every
  successful expense add, edit, or delete.

## Installation

```bash
cd expense-tracker
npm install
npm run ai:setup
```

`npm run ai:setup` downloads the four required files once into the gitignored
`.cache/transformers` directory, warms the model, and prints the measured cache
size and latency. Later starts reuse the local files. After setup, set
`AI_ALLOW_MODEL_DOWNLOAD=false` to guarantee that startup never touches the
network.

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

## Embedded AI setup

1. Run the one-time setup after `npm install`:

```bash
npm run ai:setup
```

It downloads only `config.json`, `tokenizer.json`, `tokenizer_config.json`, and
`onnx/model_quantized.onnx` for `Xenova/all-MiniLM-L6-v2`.
2. Confirm the model cache and offline behavior:

```bash
npm run ai:setup -- --offline
```

The `--offline` flag sets `AI_ALLOW_MODEL_DOWNLOAD=false` for that run. The model
must report `"offlineReady": true` with `"allowRemoteModels": false`.

No Ollama installation, model pull, GPU, or network connection is required after
setup. If the model cannot load, AI endpoints return the deterministic fallback
and the dashboard shows **Fallback mode · AI unavailable**.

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

# Embedded on-device AI (MiniLM, quantized ONNX, CPU). No paid API key.
AI_ENABLED=true
AI_PROVIDER=minilm
AI_MODEL=Xenova/all-MiniLM-L6-v2
AI_MODEL_DTYPE=q8
AI_MODEL_CACHE_DIR=.cache/transformers
# Set to false after `npm run ai:setup` for fully offline startup.
AI_ALLOW_MODEL_DOWNLOAD=true
AI_MAX_CONCURRENCY=2
AI_SIMILARITY_THRESHOLD=0.32
AI_SIMILARITY_MARGIN=0.03
AI_WARMUP_ON_START=true
# Optional. Defaults to JWT_SECRET if omitted.
# AI_CORRECTION_SECRET=replace_with_a_separate_random_secret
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
  the current implementation supports `minilm` (also `embedded`/`local`) and
  intentionally falls back for unknown providers.
- `AI_MODEL`, `AI_MODEL_DTYPE`, and `AI_MODEL_CACHE_DIR` configure the embedded
  model. The default is `Xenova/all-MiniLM-L6-v2` with INT8 `q8` weights cached
  under `.cache/transformers`.
- `AI_ALLOW_MODEL_DOWNLOAD=false` makes the provider local-only after setup.
  `AI_WARMUP_ON_START` loads the model in the background at server start (skipped
  automatically in tests).
- `AI_MAX_CONCURRENCY` bounds concurrent inference so request bursts do not block
  the Express event loop. `AI_SIMILARITY_THRESHOLD` and `AI_SIMILARITY_MARGIN`
  control when a guess is reported as uncertain.
- `AI_CORRECTION_SECRET` optionally separates correction encryption from
  `JWT_SECRET`. Only hashes and encrypted embeddings are stored.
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

Returns **one page** of the authenticated user's expenses, newest first, together
with the pagination metadata and a summary of **all** of the user's expenses.

Query parameters:

| Parameter | Type | Default | Allowed | Meaning |
|---|---|---|---|---|
| `page` | integer | `1` | `1` … `1000000` | 1-based page number |
| `limit` | integer | `10` | `1` … `10` | Rows per page (capped at 10) |

Only plain base-10 integers are accepted. `page=0`, `page=-1`, `page=1.5`,
`page=abc`, `page=`, `page=1e3`, `page=2.0`, `page=-0`, `page=NaN`, a repeated
`?page=1&page=2`, `limit=0`, `limit=-5`, `limit=1.5`, `limit=abc`,
`limit=1000` and `limit=` are all rejected with `400` and a controlled message,
so a malformed request can never become an unlimited record request:

```json
{ "message": "Invalid page number. Page must be a positive integer." }
```

```json
{ "message": "Invalid limit. Limit must be between 1 and 10." }
```

A page **beyond the last page is clamped** to the last valid page (the rows are
re-read at the clamped offset), so the response always describes real data.
A page above `1000000` is rejected with `400` instead of being turned into a
huge offset.

Real response (page 1 of 25 expenses, truncated for readability):

```json
{
  "message": "Expenses retrieved successfully.",
  "expenses": [
    {
      "id": 426,
      "amount": 124,
      "description": "QA25 expense 025",
      "category": "Healthcare",
      "date": "2026-12-07T11:09:51.000Z"
    }
  ],
  "currentPage": 1,
  "pageSize": 10,
  "totalExpenses": 25,
  "totalPages": 3,
  "hasNextPage": true,
  "hasPreviousPage": false,
  "summary": {
    "totalAmount": "2800.00",
    "expenseTotal": "2800.00",
    "expenseCount": 25,
    "averageAmount": "112.00",
    "topCategory": { "category": "Healthcare", "amount": "570.00", "count": 5 }
  }
}
```

- `expenses` — only the rows of the requested page, ordered
  `created_at DESC, id DESC` for a deterministic order.
- `currentPage`, `pageSize`, `totalExpenses`, `totalPages` — the pagination
  metadata. `totalPages` is at least `1`, so an account without expenses still
  has a valid, navigable page.
- `hasNextPage`, `hasPreviousPage` — whether the neighbouring pages exist.
- `summary` — aggregates over **all** expenses of the authenticated user:
  `totalAmount` is the stored `users.total_expense` (the same value the premium
  leaderboard uses), `expenseTotal` is an independent `SUM(expenses.amount)`
  cross-check, `expenseCount` is the row count, and `averageAmount` /
  `topCategory` come from one `GROUP BY category` aggregate query. No total is
  ever derived from the rows of the current page.

Ownership comes only from the verified JWT; a `userId` in the query string or
the body is ignored. An unauthenticated request receives `401`.

#### `GET /expense/report-expenses`

Authenticated. Returns the **complete** expense list of the authenticated user
(the same payload the unpaginated `GET /expense/get-expenses` used to return).

This is a separate, explicitly named endpoint rather than a `limit` override on
the paginated endpoint, which keeps the table endpoint strictly bounded. It is
used by the Premium Reports view, which needs period totals, a category
breakdown and a full transaction list. The dashboard loads it lazily, only when
the reports panel is opened, so the browser never downloads the whole dataset
just to render the table.

#### `DELETE /expense/delete-expense/:id`

Requires `X-CSRF-Token`. Deletes only when both the expense ID and the
authenticated user ID match. Returns the same `404 Expense not found.` for a
missing expense and for another user's expense.

The exact sequence is:

1. Authenticate the JWT user and validate that the ID is a positive safe integer.
2. Begin a managed Sequelize transaction.
3. Lock the authenticated user's row, then the target expense row (consistent
   owner → expense ordering).
4. Retrieve the expense with **both** the expense ID and the authenticated user
   ID. Missing and cross-user rows return `404` without changing anything.
5. Delete the expense row.
6. Decrement `users.total_expense` by the exact stored `DECIMAL` amount using SQL
   arithmetic. The amount is never converted to a JavaScript float.
7. Detect a negative result instead of clamping it. An inconsistent total aborts
   the transaction with `409 Conflict` and rolls back both writes.
8. Commit only after the delete and the total adjustment both succeed.

Because the expense disappears before the deduction, a simultaneous or repeated
`DELETE` finds no row and returns `404` without deducting the amount again. The
frontend disables the row's Delete button while the request is pending.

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
  "provider": "minilm",
  "model": "Xenova/all-MiniLM-L6-v2",
  "available": true,
  "fallbackAvailable": true,
  "state": "ready",
  "dtype": "q8",
  "device": "cpu",
  "dimensions": 384,
  "reason": null,
  "offlineReady": true
}
```

#### `POST /ai/categorize`

Request:

```json
{ "description": "Lunch at Domino's" }
```

Response:

```json
{
  "category": "Food",
  "source": "ai",
  "model": "Xenova/all-MiniLM-L6-v2",
  "latencyMs": 9
}
```

The model may only return one of the exact categories used by the expense
form. Unknown categories are rejected and replaced by the deterministic
fallback. Low-similarity or low-margin guesses include `"uncertain": true` and a
reason such as `"low_similarity"` or `"ambiguous_category"`; the raw cosine
similarity is never exposed as a confidence score. Offline responses use
`"source": "fallback"` and never claim to be AI.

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

If the amount is missing, `amount` is `null` and `amountMissing` is `true`. If
two competing values are present, `amountAmbiguous` is `true` and `amount` is
`null`. The browser then asks the user to enter or confirm the amount. Smart Add
only fills the existing form; it never saves automatically.

#### `POST /ai/corrections`

Records a confirmed manual correction for the authenticated user:

```json
{ "description": "Brightpath subscription", "category": "Education" }
```

```json
{ "recorded": true }
```

The server stores a SHA-256 description hash and an AES-256-GCM-encrypted
embedding. The raw description is not persisted, examples are scoped by user ID,
and future guesses for that user receive a small similarity boost from their own
confirmed examples. Categories outside the allowlist are rejected with `400`.

#### `GET /ai/insights`

Returns deterministic SQL metrics, statistical anomaly detection, recurring
detection, and template explanations:

```json
{
  "metrics": {
    "totalExpenses": 21598,
    "categoryBreakdown": [
      { "category": "Other", "amount": 20000 },
      { "category": "Food", "amount": 430 }
    ],
    "highestCategory": { "category": "Other", "amount": 20000 },
    "currentMonthExpenses": 21149,
    "previousMonthExpenses": 449,
    "percentageChange": 4610.24,
    "transactionCount": 9,
    "averageAmount": 2399.78,
    "largestAmount": 20000
  },
  "anomalies": [
    {
      "amount": 20000,
      "description": "Jewellery purchase",
      "category": "Other",
      "zScore": 2.83
    }
  ],
  "recurring": [
    {
      "description": "Netflix subscription",
      "category": "Entertainment",
      "averageAmount": 199,
      "occurrences": 2,
      "months": 2,
      "averageGapDays": 30.37,
      "cadence": "monthly",
      "isSubscription": true
    }
  ],
  "summary": "You have 9 transactions totaling ₹21598.00...",
  "suggestions": [
    "Other is 92.6% of your spending (₹20000.00); set a monthly limit for it."
  ],
  "source": "deterministic",
  "latencyMs": 12,
  "generatedAt": "2026-12-04T08:00:00.000Z"
}
```

Metrics are calculated with SQL from the authenticated user's expenses only.
No language model computes, changes, or invents a total. Anomalies use a
population z-score threshold, and recurring items require repeated descriptions,
at least two months, stable amounts, and a plausible monthly/quarterly cadence.
The result is cached for 60 seconds and invalidated by expense add/edit/delete.
Insufficient data produces an explicit message, not invented trends.

#### Frontend AI behavior

- Typing a description schedules categorization after 600 ms.
- **AI is analyzing...** appears while the request is running.
- The suggested category is selected automatically and marked **AI Suggested**.
  An uncertain guess is labelled **AI suggested · review**.
- Fallback choices are labelled **Fallback suggestion** and the header shows
  **Fallback mode · AI unavailable**.
- A manual category change cancels the in-flight suggestion and is never
  overwritten. After a successful save, a differing confirmed category is sent to
  `/ai/corrections` in the background; a correction failure never blocks the save.
- Smart Add reports when an amount is missing or ambiguous instead of guessing.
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
credentials return `503`; provider failures are persisted as `FAILED`. A short
prepare transaction persists the local order, the Cashfree call runs with no
database transaction open, and a short finalize/fail transaction records the
result. A per-user in-process queue serialises double-clicks, and an active
checkout is reused rather than starting a second provider order.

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

The composite index `expenses_user_created_at_id` on
`(user_id, created_at, id)` matches the paginated query exactly — the owner
filter plus the deterministic `created_at DESC, id DESC` ordering. It is
declared on the model and created by a non-destructive startup migration only
when it is missing, so an existing database is upgraded in place without
recreating the table. With that index the plan for the paginated read is a
**Backward index scan** instead of a filesort.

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
   calls `GET /expense/get-expenses?page=1`.
3. Expenses are rendered with safe `textContent` DOM nodes. No user-generated
   description is inserted with `innerHTML`.
4. Typing a description asks the AI for a category after a 600 ms debounce. The
   suggestion fills the category select and is marked **AI Suggested**; the user
   can change it at any time.
5. **Smart Add Expense** parses a sentence such as
   `Spent 350 rupees on lunch at Domino's`, fills the existing amount,
   description, and category fields, and waits for the user to review and click
   **Add Expense**.
6. **Generate Insights** calls `GET /ai/insights`. The server calculates totals,
   anomalies, and recurring items from SQL, then builds deterministic template
   explanations. No language model is involved.
7. Adding an expense sends only `{ amount, description, category }`. The server
   derives `userId` from the JWT.
8. **Editing an expense**: the user clicks the **Edit** button on any expense row,
   which opens a prepopulated edit form. After updating amount, description, or
   category and confirming, the server validates and persists the change. The
   affected row updates without a full page reload. The total spent recalculates.
9. A confirmed expense is added to the existing table immediately; the form
   resets and totals update.
10. Deleting asks for confirmation and disables that row's Delete button while
    the request is pending. On success the row is removed, the total and
    transaction count are recalculated, an open leaderboard is refreshed, and
    the cached insight panel is invalidated. On failure the row, total, and count
    stay unchanged and an error message is shown.
11. Every add/edit/delete updates `users.total_expense` inside the same managed
    database transaction using SQL decimal arithmetic, so totals stay consistent
    without JavaScript floating-point math. The same operations invalidate that
    user's cached AI insights.
12. A `401` shows a session-expired message and redirects to login.

### Pagination behaviour

- The table is server-paginated. The browser never downloads more than one page
  of rows, and the page is fetched again from the server instead of being
  spliced into a local array.
- The pagination bar shows **First**, **Previous**, the page numbers with
  ellipses for long ranges, **Next** and **Last**, plus a
  `Showing X–Y of Z expenses` range label and the total expense count.
  The active page is highlighted, and the unavailable directions are disabled.
- Each page request is guarded by an `AbortController` and a request sequence
  number, so a slow response can never overwrite a newer one and no duplicate
  request is sent. The pagination controls are disabled while a page is loading.
- **Add** returns to page 1 so the newest expense is visible, and the
  pagination metadata is refreshed.
- **Edit** stays on the current page and refreshes that page.
- **Delete** refreshes the current page. When the last row of the last page is
  deleted, the server clamps the page to the previous valid page and the
  browser follows the server-reported `currentPage`, so the table never shows an
  empty page. When every expense is deleted, the empty state is shown.
- The dashboard total, the transaction count, the average and the top category
  come from the server-side `summary` and always describe **all** expenses.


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
- AI descriptions are treated as untrusted input; the embedding model produces
  vectors only and cannot execute SQL, JavaScript, tool calls, or instructions.
- AI insights are computed entirely from the authenticated user's SQL data and
  are never generated by a language model.
- Correction examples are isolated per user; only a description hash and an
  AES-256-GCM-encrypted embedding are stored, never the raw description.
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

## Reporting frontend

A premium financial reports frontend has been added to the dashboard. It needs no
database tables and no server-side file generation. Since the expense table
became server-paginated, the reports view reads the complete dataset from the
dedicated authenticated endpoint `GET /expense/report-expenses` (see
[API endpoints](#expenses)) and loads it **lazily**, only when the reports panel
is opened. The dashboard table itself never downloads the whole dataset.

### Features

- **Reports navigation** — A **Reports** button appears beside the Leaderboard button
  in the dashboard navbar. Premium users can open the Reports section; regular users
  see a locked state.
- **Financial reports** — Daily, Weekly, and Monthly tabs with period navigation.
  Cards show Total Income, Total Expenses, and Net Balance (calculated from
  client-side filtering of the full report dataset). Category-wise breakdown and
  a transaction table are also included.
- **Download Report button** — Visible and enabled for premium users; disabled and
  locked for regular users. A frontend event handler is prepared for future backend
  integration (CSV/PDF/Excel generation is pending a later assignment).
- **UI theme** — Uses the existing ocean/turquoise palette (Turquoise #02EAC0,
  Ocean Blue #007DE9, Cyan #04C7E9, Emerald Green #01EB71, Royal Blue #0034EB,
  Sky Cyan #4FD3ED). Summary cards, gradient navigation, income/turquoise indicators,
  and expense/blue indicators are all consistent with the design system.
- **Responsive** — Fully responsive from mobile to desktop, with no breaking of
  existing dashboard controls.

### Known limitations

- Backend report generation (CSV, PDF, Excel) is pending a future assignment.
  The Download Report button currently shows a explanatory message and stores a
  frontend event handler only.
- Income records are not supported by the current backend; the Income card displays
  zero/information text explaining that income tracking is coming soon.
- Five focused frontend tests verify the feature (see test section below).

### Browser verification

Screenshots captured:

- Daily report view
- Weekly report view
- Monthly report view
- Non-premium locked report state
- Mobile layout

### Files modified

- `views/expense.html` — Added Reports navigation button, Reports panel with tabs,
  cards, category breakdown, transaction table, and Download Report button.
- `public/js/expense.js` — Added report filtering logic (Daily/Weekly/Monthly),
  report data processing, DOM updates, premium status handling, and event handlers.
  The reports data is now fetched from `GET /expense/report-expenses` when the
  panel is opened.
- `public/css/expense.css` — Added Report section styles, tab layouts, card styles,
  transaction table styling, Download Report button, and responsive design.

### Five focused test results

Test 1: Premium users can open Reports; regular users see the locked state.
Test 2: Daily, weekly and monthly filters display the correct existing expense
  records.
Test 3: Income, expense and net balance cards calculate correctly from available
  data, including empty states.
Test 4: Download button is enabled for premium users and disabled for regular users.
Test 5: Reports interface renders correctly on desktop and mobile without breaking
  existing dashboard controls.

---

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

### Focused embedded AI tests (requires MySQL and Chrome/Edge)

```bash
npm run test:ai
```

This file (`tests/ai-embedded-focused.test.js`) contains exactly five tests:

1. Real quantized MiniLM classification of **55 unseen descriptions** across all
   11 categories, plus `GET /ai/status` metadata.
2. Deterministic smart parsing: `₹`, `INR`, `Rs`, `/-`, Indian commas, `k`,
   `lakh`, missing amounts, and ambiguous two-amount sentences.
3. Manual correction + personalization: encrypted hash-only storage,
   user-scoped isolation, allowlist rejection, and a changed future guess.
4. SQL insights: exact totals, month-over-month change, category breakdown,
   user isolation, z-score anomaly detection, and recurring subscription
   detection.
5. Real headless Chrome/Edge workflow (suggestion, manual override, Smart Add,
   save), a **separate offline child process** with downloads disabled, and a
   simulated model failure that must fall back safely.

Actual result on 2026-12-04:

```text
tests 5
suites 0
pass 5
fail 0
duration_ms 12220.99
```

Measured on this machine (Windows, Node v26.12.1, CPU-only):

```text
Model:                Xenova/all-MiniLM-L6-v2, q8 ONNX, 384 dimensions
Weights:              22,972,370 bytes = 21.91 MiB (onnx/model_quantized.onnx)
Total model cache:    23,685,047 bytes = 22.59 MiB across 4 files
Cold load (cached):   1,536 ms (first download 20,082 ms in the initial probe)
Warm categorization:  average 11 ms, max 46 ms over 55 descriptions
Process RSS delta:    ~110.9 MiB after load (RSS ~161.7 MiB)
Held-out accuracy:    54/55 = 98.2%
Wrong:                "Pet food from pet store" -> Food (expected Other, flagged uncertain)
Uncertain guesses:    1/55
```

Test 5 recorded:

```text
offline child:  state=ready, offlineReady=true, allowRemoteModels=false,
                "Lunch at Domino's pizza" -> Food, 13 ms
browser:        "Lunch at Domino's" -> Food / AI Suggested (626 ms)
manual change:  Travel preserved, AI badge hidden
smart add:      350 / lunch at Domino's / Food
                "On-device AI filled the form..."
save:           "Expense added successfully."
model failure:  source=fallback, aiError=true, category=Food
```

A PNG screenshot is written to the operating-system temporary directory during
the run; no screenshot or test artifact is committed.

#### Offline verification

After `npm run ai:setup`, Ollama was stopped (no `ollama*` process remained and
port `11434` was closed), and the model was loaded in a child process with:

```text
AI_ALLOW_MODEL_DOWNLOAD=false
HF_HUB_OFFLINE=1
TRANSFORMERS_OFFLINE=1
HTTP_PROXY=HTTPS_PROXY=ALL_PROXY=http://127.0.0.1:9
```

It still returned:

```json
{
  "state": "ready",
  "offlineReady": true,
  "allowRemoteModels": false,
  "predictions": [
    { "category": "Food", "ms": 21 },
    { "category": "Petrol", "ms": 17 },
    { "category": "Entertainment", "ms": 19 }
  ]
}
```

This proves both the model and the application inference path work with network
access disabled. The physical network adapter was not disconnected during this
run because the agent session itself uses it; the dead-proxy + offline-flag
environment provides the equivalent process-level proof.

### Focused UI redesign tests (requires MySQL, the embedded model and Chrome/Edge)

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
4. Real embedded MiniLM categorization and Smart Add work in the redesigned UI.
5. AI insights render deterministic metrics, a simulated provider failure falls
   back gracefully, and the 390 px mobile layout stacks cards without overflow.

This file was updated from the previous Ollama provider to the embedded MiniLM
provider. It is a separate verification suite and was **not** executed as part of
the five-test focused run recorded above, so no new result is claimed here. The
last recorded run before the provider swap passed 5/5 in ~22.4 s on
2026-12-04 against the old local model.

### Focused production-readiness tests (requires MySQL and Chrome/Edge)

```bash
node --test tests/production-readiness-focused.test.js
```

This file contains exactly five tests and refuses to start unless `DB_NAME`
looks like an isolated test database (for example `expense_tracker_test`):

1. Successful deletion removes the expense and updates the stored user total.
2. A deliberately corrupted total forces a failure between the delete and the
   deduction; both writes roll back and the API returns `409`.
3. Another user's expense cannot be deleted; no expense or total changes.
4. Five simultaneous DELETE requests plus a repeated request deduct the amount
   exactly once.
5. Transactional expense creation, PUT/PATCH totals, mocked Cashfree membership
   activation, AI correction insert/update, and a real headless Chrome/Edge
   deletion that verifies the rendered table, total, and transaction count.

Actual result on 2026-12-04 against `expense_tracker_test`:

```text
Test 1: successful deletion removes the expense and updates the user total
Test 2: a failure between deletion and total adjustment rolls back both writes
Test 3: another user's expense cannot be deleted and nothing changes
Test 4: concurrent and repeated DELETE requests deduct exactly once
Test 5: transactional writes stay consistent and the real browser updates table and totals

tests 5
suites 0
pass 5
fail 0
duration_ms 3696.2708

browser delete: rows=1, total=₹30.00, count=1,
                status="Expense deleted successfully.", buttonDisabled=false
```

The same delete flow was also re-verified in a real browser against the restarted
development server on `http://127.0.0.1:3000`: a temporary user's ₹120 expense
was deleted, the table dropped to one row, the displayed total changed to
`₹30.00`, the transaction count changed to `1`, and the API and database agreed.
The temporary verification user and its rows were removed afterwards.

### Focused pagination tests (requires MySQL credentials in `.env`)

```bash
node --test tests/expense-frontend.test.js
node --test tests/expense-edit-focused.test.js
```

`tests/expense-frontend.test.js` contains the frontend/source assertions for the
pagination UI and the server-summary contract (13 tests, no database needed).
`tests/expense-edit-focused.test.js` keeps the five focused Edit-Expense tests
green against the new contract: the table render must **not** derive the total
from the rows of one page, and `renderSummary(summary)` must display the
server-side total and count.

Actual result on 2026-12-07:

```text
node --test tests/expense-frontend.test.js
tests 13
pass 13
fail 0

node --test tests/expense-edit-focused.test.js
tests 5
pass 5
fail 0
```

Five focused end-to-end scenarios were run against the running application
(real Chrome over the DevTools Protocol plus API-level checks on an isolated QA
server). All five passed:

| # | Scenario | Result |
|---|---|---|
| 1 | **First page + metadata** — page 1 of 25 expenses returns exactly 10 rows with `currentPage`, `pageSize`, `totalExpenses`, `totalPages`, `hasNextPage`, `hasPreviousPage`, and a `summary` that covers all 25 expenses (₹2800.00), not the 10 rows on screen | PASS |
| 2 | **Page navigation** — pages 2 and 3 return 10 and 5 rows; the 25 IDs across the three pages are unique and gap-free and match the database ordering `created_at DESC, id DESC` exactly | PASS |
| 3 | **CRUD integration** — adding an expense returns to page 1 and refreshes the metadata (26 expenses, ₹3300.50); editing a row on page 2 stays on page 2 (₹4185.49); deleting the last row of the last page falls back to the previous valid page (`Showing 11–20 of 20 expenses`) and the fallback keeps working down to page 1 (`Showing 1–10 of 10 expenses`) | PASS |
| 4 | **Validation and isolation** — 16 invalid `page`/`limit` values are rejected with `400`; `page=999` is clamped to the last page; `page=1000001` is rejected with `400`; an empty list returns one valid empty page; an unauthenticated request returns `401`; user B can neither read nor modify user A's expenses (`404` on update and delete) | PASS |
| 5 | **Feature regression** — the dashboard total and count still cover all expenses, the premium button and price still render, MiniLM is still online, the AI insights still cover every expense, Smart Add still works, the forgot/reset-password flow still works, and the premium leaderboard still agrees with the dashboard total | PASS |

Browser runs recorded **0 console errors** and **0 uncaught exceptions**.

Performance was measured on a dedicated QA account with exactly 100 expenses
(15 HTTP iterations and 20 database samples per variant):

| Metric | Before (unpaginated) | After (paginated) | Change |
|---|---|---|---|
| Records returned | 100 | 10 | −90 % |
| Response size | 11 399 bytes | 1 479 bytes | **−87.03 %** (−9 920 bytes) |
| API time (median) | 7 ms | 8 ms | +1 ms |
| DB query time (median) | 2.12 ms | 2.14 ms | +0.02 ms |

The response is 87 % smaller because only ten rows are transferred and
serialized. The API is about 1 ms slower because the paginated request also
runs the `COUNT(*)` and the summary aggregate — that is the honest trade-off,
and no improvement is claimed for the latency.

Database consistency was verified after the runs:
`users.total_expense == SUM(expenses.amount)` for every affected QA account
(user 436: stored `2800.00` = summed `2800.00` over 25 rows; user 438: stored
`14950.00` = summed `14950.00` over 100 rows).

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

The pagination screenshots below **are** committed, because they are part of the
pagination deliverable. They were captured from the running application in real
Chrome (headless, via the DevTools Protocol) with **0 console errors** and **0
uncaught exceptions**:

| Screenshot | What it shows |
|---|---|
| [`docs/screenshots/pagination-page-1-first.png`](docs/screenshots/pagination-page-1-first.png) | First page — `Showing 1–10 of 25 expenses`, First/Previous disabled, active page `1` highlighted |
| [`docs/screenshots/pagination-page-2-middle.png`](docs/screenshots/pagination-page-2-middle.png) | Middle page — `Showing 11–20 of 25 expenses`, active page `2` highlighted, First/Previous/Next/Last enabled |
| [`docs/screenshots/pagination-page-3-last.png`](docs/screenshots/pagination-page-3-last.png) | Last page — `Showing 21–25 of 25 expenses`, Next/Last disabled |
| [`docs/screenshots/pagination-mobile-390.png`](docs/screenshots/pagination-mobile-390.png) | The same control at a 390 px viewport — the buttons wrap onto a second row instead of overflowing |


### Videos

The supplied YouTube links returned only titles/site metadata when fetched. The
implementation follows the written requirements and the project code; no claim
is made that the videos were watched.

## Known limitations

- The expense table is paginated with a fixed maximum of 10 rows per page.
  `limit` is capped at 10, so a client cannot request an unbounded page.
- The Premium Reports view needs the complete dataset and therefore uses the
  separate `GET /expense/report-expenses` endpoint. That endpoint returns every
  expense of the authenticated user; it is loaded lazily when the reports panel
  is opened, but a user with a very large history will still download the whole
  set at that moment. A server-side paginated reports table would be the next
  step.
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
- AI features depend on the embedded model cache created by `npm run ai:setup`.
  When the model cannot load, the deterministic fallback keeps expenses usable
  but its classification quality is lower than real model inference.
- AI inference latency depends on the machine and on whether the model is already
  loaded. The measured warm average was 11 ms; the first cached load was ~1.5 s.
- The fallback classifier is intentionally lightweight and does not cover every
  Hinglish phrase; the embedding model handles broader phrasing when available.
- AI insights are cached for 60 seconds per user and generated only on demand.
  No language model is ever the source of truth for a financial total.
- The embedded runtime installs `onnxruntime-node`, whose package directory is
  large (~287 MB) because it ships cross-platform native binaries; on Windows the
  active win32 binaries use ~133 MB. Model weights themselves are only 21.91 MiB.
- Adding Gemini or OpenAI later means adding another provider module behind
  `aiService.js`; no paid provider is configured in this repository.

## GitHub repository

- Repository: <https://github.com/Abhinaybethi/sharpner-tasks.git>
- Branch: `master`

## CI/CD

The Jenkins pipeline, credentials, Node.js 22 setup, local test database, and
deployment/rollback behaviour are documented in
[docs/JENKINS_CI_CD.md](docs/JENKINS_CI_CD.md). Deployments are opt-in through
the `DEPLOY` parameter and default to a CI-only build.

## License

UNLICENSED — created for the Sharpener assignment.
