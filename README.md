# Expense Tracker — Secure Signup, Login, and Daily Expense Management

## Project overview

This repository contains the complete authentication and daily expense management modules of the Sharpener Expense Tracker application:

1. **Signup screen frontend** — HTML5, CSS3, vanilla JavaScript with client-side validation, show/hide password, and responsive design.
2. **Login screen frontend** — Matching login page with JWT-based authentication, HttpOnly cookies, CSRF protection, and redirect to expense dashboard.
3. **Expense dashboard frontend** — Protected expense management page with add/delete/render functionality, summary totals, and responsive design.
4. **Secure authentication backend API** — `POST /user/signup`, `POST /user/login`, `POST /user/logout` with bcrypt password hashing (10 salt rounds), JWT tokens in HttpOnly cookies, and rate limiting.
5. **Secure expense backend API** — `POST /expense/add-expense`, `GET /expense/get-expenses`, `DELETE /expense/delete-expense/:id` with authentication, authorization, validation, and CSRF protection.

Passwords are never stored in plaintext, never returned in API responses, never logged, and never written to browser storage. JWT tokens are stored in HttpOnly, SameSite cookies.

## Assignment requirements

### Authentication
- Accept name, email, and password from the frontend signup form.
- Call `POST /user/signup` and store the user in MySQL with bcrypt-hashed password.
- Accept email and password from the frontend login form.
- Call `POST /user/login`, verify credentials with bcrypt.compare(), and issue a signed JWT.
- Store JWT in an HttpOnly, SameSite cookie (Secure in production with HTTPS).
- Implement CSRF protection for state-changing authenticated requests.
- Implement logout that clears the authentication cookie.
- Return HTTP 401 for unauthenticated requests to protected endpoints.
- Use the same generic error message for nonexistent accounts and incorrect passwords.

### Expense management
- Create an expense form collecting amount, description, and category (dropdown).
- Make the expense application accessible only after successful login.
- Persist expenses in MySQL and display them in an expense table.
- Retrieve the authenticated user's previous expenses on page load/refresh.
- Implement expense deletion with ownership verification.
- Validate all fields on the backend (amount, description, category).
- Derive userId exclusively from authenticated identity (never trust frontend-supplied userId).
- Never allow cross-user expense access or deletion.

### Security
- Passwords hashed with bcrypt (10 salt rounds).
- Password hashes never returned in API responses.
- Credentials never logged.
- JWT signature and expiration verified.
- All expense APIs require authentication.
- User ownership enforced at the database query level.
- SQL injection prevented via Sequelize parameterized queries.
- XSS payloads displayed as plain text (textContent, no innerHTML).
- CSRF protection for cookie-authenticated state-changing requests.

## Technology stack

- Node.js
- Express.js
- Sequelize ORM
- MySQL (`mysql2`) via environment variables
- bcryptjs for password hashing
- jsonwebtoken for JWT authentication
- dotenv for environment configuration
- express-rate-limit for rate limiting
- cookie-parser for cookie handling
- HTML5, CSS3, vanilla JavaScript
- Node's built-in test runner (`node:test`)

## Folder structure

```text
expense-tracker/
├── config/
│   └── database.js
├── controllers/
│   ├── user.js
│   └── expense.js
├── middleware/
│   ├── authenticate.js
│   └── rateLimiter.js
├── models/
│   ├── user.js
│   └── expense.js
├── routes/
│   ├── user.js
│   └── expense.js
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
│   └── app.test.js
├── .env.example
├── .gitignore
├── app.js
├── package.json
├── package-lock.json
└── README.md
```

The `.env` file (containing real credentials) is excluded from Git.

## Installation

Requires Node.js 18 or newer and a MySQL server.

```bash
cd expense-tracker
npm install
```

## MySQL setup

1. Ensure MySQL is running locally.
2. Create the database:

```sql
CREATE DATABASE expense_tracker CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

3. Create a MySQL user with access to the `expense_tracker` database.

## Environment configuration

Copy `.env.example` to `.env` and fill in your MySQL credentials:

```bash
cp .env.example .env
```

Then edit `.env` with your values:

```env
PORT=3000
DB_HOST=localhost
DB_PORT=3306
DB_NAME=expense_tracker
DB_USER=your_mysql_user
DB_PASSWORD=your_mysql_password
JWT_SECRET=your_jwt_secret_change_in_production
JWT_EXPIRES_IN=7d
```

Never commit `.env` — it is excluded from Git via `.gitignore`.

## Running the application

```bash
npm start
```

Open:

```text
http://localhost:3000/          (signup)
http://localhost:3000/login     (login)
http://localhost:3000/expense/dashboard  (protected expense dashboard)
```

Override the port with `process.env.PORT`:

```powershell
$env:PORT = 4000
npm start
```

## API endpoints

### Authentication

#### `POST /user/signup`

Request:

```json
{
  "name": "Test User",
  "email": "test@example.com",
  "password": "ExamplePassword123"
}
```

Success — `201 Created`:

```json
{
  "message": "User created successfully",
  "user": { "id": 1, "name": "Test User", "email": "test@example.com" }
}
```

#### `POST /user/login`

Request:

```json
{
  "email": "test@example.com",
  "password": "ExamplePassword123"
}
```

Success — `200 OK`. Sets HttpOnly `token` (JWT) and `csrf_token` cookies.

```json
{
  "message": "Login successful",
  "user": { "id": 1, "name": "Test User", "email": "test@example.com" }
}
```

#### `POST /user/logout`

Clears authentication cookies. Success — `200 OK`.

```json
{ "message": "Logged out successfully." }
```

### Expense management (all require authentication)

#### `POST /expense/add-expense`

Request:

```json
{
  "amount": "250.00",
  "description": "Lunch",
  "category": "Food"
}
```

Headers: `Content-Type: application/json`, `X-CSRF-Token: <csrf_token>`

Success — `201 Created`:

```json
{
  "message": "Expense added successfully.",
  "expense": { "id": 1, "amount": 250.0, "description": "Lunch", "category": "Food", "date": "..." }
}
```

#### `GET /expense/get-expenses`

Success — `200 OK`:

```json
{
  "message": "Expenses retrieved successfully.",
  "expenses": [
    { "id": 1, "amount": 250.0, "description": "Lunch", "category": "Food", "date": "..." }
  ]
}
```

#### `DELETE /expense/delete-expense/:id`

Headers: `X-CSRF-Token: <csrf_token>`

Success — `200 OK`:

```json
{ "message": "Expense deleted successfully." }
```

### Rate limiting

Authentication endpoints: 10 requests per 15 minutes per IP.

## Database schema

### Table: `users`

| Column | Type | Constraints |
|---|---|---|
| `id` | INTEGER | Primary key, auto-increment |
| `name` | VARCHAR(100) | NOT NULL |
| `email` | VARCHAR(255) | NOT NULL, UNIQUE |
| `password` | VARCHAR(255) | NOT NULL (bcrypt hash only) |
| `createdAt` | DATETIME | NOT NULL |
| `updatedAt` | DATETIME | NOT NULL |

### Table: `expenses`

| Column | Type | Constraints |
|---|---|---|
| `id` | INTEGER | Primary key, auto-increment |
| `amount` | DECIMAL(12,2) | NOT NULL |
| `description` | VARCHAR(255) | NOT NULL |
| `category` | VARCHAR(50) | NOT NULL |
| `userId` | INTEGER | NOT NULL, Foreign Key → users.id |
| `createdAt` | DATETIME | NOT NULL |
| `updatedAt` | DATETIME | NOT NULL |

### Relationships

- `User.hasMany(Expense)` — one user can have many expenses
- `Expense.belongsTo(User)` — each expense belongs to one user
- Foreign key: `expenses.userId` references `users.id`
- Index on `user_id` for efficient user-specific queries
- `ON DELETE CASCADE` — deleting a user removes their expenses

## Authentication flow

1. User submits login credentials via `/user/login`
2. Server validates email/password using bcrypt.compare()
3. On success, server generates a JWT with `userId` as the subject
4. JWT is stored in an HttpOnly, SameSite cookie (`token`)
5. CSRF token is stored in a non-HttpOnly cookie (`csrf_token`)
6. Client is redirected to `/expense/dashboard`
7. Dashboard request is authenticated via the `token` cookie
8. JWT signature and expiration are verified on each request
9. On logout, both cookies are cleared

## Expense management flow

1. User navigates to `/expense/dashboard` (requires authentication)
2. Dashboard loads, fetches CSRF token, then fetches user's expenses
3. Expenses are rendered in a table with totals
4. User adds an expense via the form (validated client and server side)
5. New expense is persisted to MySQL and appears in the table
6. User can delete an expense (with confirmation, ownership verified)
7. On refresh, expenses are re-fetched from the backend

## JWT authentication explained

### What JWT is

JWT (JSON Web Token) is a compact, URL-safe token that contains claims (data) about a user. It consists of three parts: header, payload, and signature. The signature ensures the token hasn't been tampered with.

### Authentication middleware

A middleware function that runs on protected routes. It extracts the JWT from the cookie, verifies its signature using the secret key, checks expiration, looks up the user in the database, and attaches the user to `request.user`. Returns HTTP 401 if any step fails.

### Foreign keys

A foreign key is a column in one table that refers to the primary key of another table. It enforces referential integrity — an expense's `userId` must match an existing user's `id`.

### One-to-many relationships

One user can have many expenses, but each expense belongs to exactly one user. This is modeled with `User.hasMany(Expense)` and `Expense.belongsTo(User)`.

### Sequelize associations

Sequelize ORM associations define relationships between models. `User.hasMany(Expense)` tells Sequelize that users can have multiple expenses. `Expense.belongsTo(User)` tells Sequelize that each expense belongs to a user. Sequelize automatically handles the foreign key (`userId`).

### CRUD operations

- **Create**: `POST /expense/add-expense` — adds a new expense
- **Read**: `GET /expense/get-expenses` — retrieves user's expenses
- **Update**: Not implemented yet (future module)
- **Delete**: `DELETE /expense/delete-expense/:id` — removes an expense

### REST API methods

- `POST` — create a resource (signup, login, add expense)
- `GET` — retrieve a resource (get expenses, dashboard page)
- `DELETE` — remove a resource (delete expense)

### Why DECIMAL is preferred for money

FLOAT uses binary floating-point representation, which cannot exactly represent many decimal values (e.g., 0.1 + 0.2 ≠ 0.3 in floating-point). DECIMAL stores exact decimal values, preventing rounding errors in financial calculations.

### Why expenses must be associated with userId

Without userId, there's no way to know which user owns an expense. This would allow any user to see or delete any other user's expenses. The userId foreign key enforces data ownership at the database level.

### How data persists after refreshing the browser

Expenses are stored in MySQL. When the dashboard loads, it fetches expenses from `/expense/get-expenses`, which queries the database for expenses belonging to the authenticated user (identified by the JWT cookie).

### Why frontend authentication alone is insecure

Frontend validation can be bypassed by disabling JavaScript or calling the API directly. The backend must validate every request independently, including checking authentication and authorization.

### How cross-user data access is prevented

All expense queries filter by `userId` from the authenticated JWT, not from request parameters. Even if a frontend sends a forged `userId`, the server ignores it and uses the identity from the verified JWT.

## Testing

```bash
npm test
```

Integration tests require a running MySQL instance with credentials configured in `.env`.

### Test coverage

- Authentication: signup, login, wrong password, missing/invalid JWT, protected dashboard, logout, CSRF protection
- Expense API: add, validate (missing/zero/negative amount, invalid category, empty/long description, invalid precision), get expenses, delete, unauthenticated access, CSRF protection
- Multi-user security: user isolation, cross-user access prevention, forged userId rejection

### Limitations

- Integration tests cannot run without MySQL credentials. Configure `.env` with your local MySQL username and password, then run `npm test`.
- JWT expiration testing requires waiting for token expiry or manipulating system time.
- Screenshots were not captured because the available browser reported that its window was not visible. No image files are claimed.
- JWT and persistent sessions are implemented with HttpOnly cookies.
- Production deployment will require HTTPS to protect cookies and credentials in transit.

## GitHub submission

- **Repository:** https://github.com/Abhinaybethi/sharpner-tasks.git
- **Branch:** `master`
- **Commit message:** `feat: add authenticated daily expense management`

## License

UNLICENSED — created for the Sharpener assignment.
