# Expense Tracker — Signup Screen Frontend

## Project overview

This repository contains the first module of the Sharpener Expense Tracker application: a modern, accessible signup screen served by a small Express.js application.

The screen collects a full name, email address, and password. JavaScript validates the form in the browser, shows clear field-specific errors, supports a password visibility toggle, and displays a loading state followed by explicit success feedback. The success message states that validation does **not** create an account.

This module is intentionally frontend-only. It prepares a reusable in-memory user data object for a later backend module, but it does not implement registration, a database, authentication, payments, or deployment.

## Assignment requirements

- Build a signup screen for the Expense Tracker application.
- Collect name, email, and password.
- Use a clean financial-application aesthetic with a minimal green and white palette.
- Provide accessible labels, inline validation, keyboard navigation, and responsive layout.
- Implement form handling with `addEventListener()` and `event.preventDefault()`.
- Validate required fields, whitespace-only names, email format, and an 8-character minimum password.
- Add a show/hide password control and successful-validation feedback.
- Serve static assets with Express at `/` and `/signup`.
- Use `process.env.PORT` with `3000` as the default.
- Configure `npm start` and `npm test`.
- Keep the structure ready for future backend modules.
- Do not store passwords in browser storage, logs, cookies, or files.

## Reference review

- The Google Play listing for **Day-to-day Expenses** was accessible. It confirmed the practical personal-finance direction: quick entry, categories, reports, and a simple user-friendly interface.
- The YouTube embed returned a player configuration error in this environment, so the demo video content could not be inspected. Public metadata identified it as Sharpener’s **“Signup page frontend Demo.”** Implementation therefore follows the written assignment requirements.

## Technology stack

- Node.js
- Express.js
- HTML5
- CSS3
- Vanilla JavaScript
- Node’s built-in test runner (`node:test`) — no extra test framework dependency

## Folder structure

```text
expense-tracker/
├── public/
│   ├── signup.html
│   ├── css/
│   │   └── signup.css
│   └── js/
│       └── signup.js
├── tests/
│   ├── app.test.js
│   └── validation.test.js
├── app.js
├── package.json
├── package-lock.json
├── .gitignore
└── README.md
```

## Installation

Requires Node.js 18 or newer.

```bash
cd expense-tracker
npm install
```

## Running the application

Start the Express server:

```bash
npm start
```

Then open:

```text
http://localhost:3000/
http://localhost:3000/signup
```

To use a different port:

```bash
PORT=4000 npm start
```

On Windows PowerShell:

```powershell
$env:PORT = 4000
npm start
```

## Testing

Run the automated suite:

```bash
npm test
```

The suite uses Node’s built-in test runner and checks:

- `/` and `/signup` both serve the signup page.
- CSS and JavaScript assets are served with correct content types.
- Empty fields, whitespace-only names, invalid emails, and short passwords produce field-specific errors.
- Valid details pass validation and build the expected in-memory user draft.
- The client source does not use `localStorage`, `sessionStorage`, `document.cookie`, or console logging.

### Verification performed

- `npm test`: **9 tests passed, 0 failed**.
- Browser checks confirmed page load, CSS/JavaScript loading, empty submission, whitespace-only name, invalid email, short password, valid submission, loading state, success state, password toggle, keyboard tab order, and keyboard activation of the toggle.
- Browser console: **no errors**.
- Browser storage: `localStorage` empty, `sessionStorage` empty, cookies empty after valid submission.
- Responsive check at 390px: mobile media query active, password row stacks, no horizontal overflow.
- Lighthouse: **Accessibility 100, Best Practices 100, SEO 100**, no reported failures.
- Server log contained only startup output; no form data or password was logged.

### Manual/browser limitations

- Screenshots were not captured because the available browser reported that its window was not visible, even though automation worked. No image files are claimed.
- The YouTube demo video could not be viewed in this environment; see **Reference review** above.

## Current functionality

- Express serves static files from `public/`.
- Both `/` and `/signup` render `public/signup.html`.
- Responsive green-and-white signup card with Expense Tracker branding.
- Accessible labels, `aria-describedby`, `aria-invalid`, live regions, and visible focus styles.
- Show/hide password button with `aria-pressed` state and focus returned to the password field.
- Custom validation using `addEventListener()`, `event.preventDefault()`, and pure helper functions.
- Error messages are specific to each field.
- Loading state disables the form while validation is simulated.
- Success state explicitly says no account has been created.
- A reusable `userDraft` object is created in memory for future backend integration.
- No passwords are written to browser storage, cookies, files, or console output.

## Future development roadmap

These items are intentionally **not implemented** in this first assignment:

1. Signup API endpoint and server-side validation.
2. MySQL database with Sequelize models and migrations.
3. bcrypt password hashing.
4. Login, logout, and session handling.
5. JWT authorization and protected routes.
6. Expense create/read/update/delete operations.
7. Premium membership flags and plan management.
8. Payment integration.
9. Expense reports and charts.
10. AWS deployment and production configuration.

## Key concepts for interviews

- **Express static middleware:** `express.static()` serves CSS, JavaScript, and other files from a public directory.
- **Separating app startup from tests:** `app.js` exports the Express app and only calls `listen()` when run directly (`require.main === module`). Tests can import the app without binding a fixed port.
- **`process.env.PORT`:** deployment platforms inject a port through the environment; `|| 3000` provides a local fallback.
- **`event.preventDefault()`:** stops the browser’s default form submission so JavaScript can validate first.
- **Pure validation functions:** helpers return strings instead of changing the DOM, making them easy to unit test.
- **Accessibility:** labels, live regions, `aria-invalid`, and visible focus styles make errors and state changes understandable to assistive technology.
- **In-memory draft:** the user object exists only while the page is open. Persisting credentials is deliberately deferred to a secure backend with hashing.

## License

UNLICENSED — created for the Sharpener assignment.
