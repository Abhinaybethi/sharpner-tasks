"use strict";

const express = require("express");
const path = require("path");
const signupRoutes = require("./routes/signup");
const loginRoutes = require("./routes/login");
const { initializeDatabase } = require("./config/database");

const app = express();
const publicDirectory = path.join(__dirname, "public");

app.use(express.json({ limit: "10kb" }));

// API routes are mounted before static files so /api/* is handled by Express.
app.use("/api", signupRoutes);
app.use("/api", loginRoutes);

// Page routes. Static middleware below handles direct asset requests such as
// /css/signup.css, /css/login.css, /js/signup.js and /js/login.js.
app.get(["/", "/signup"], (request, response) => {
  response.sendFile(path.join(publicDirectory, "signup.html"));
});

app.get("/login", (request, response) => {
  response.sendFile(path.join(publicDirectory, "login.html"));
});

app.use(express.static(publicDirectory));

app.use((request, response) => {
  response.status(404).json({ message: "Route not found" });
});

app.use((error, request, response, next) => {
  if (error.type === "entity.parse.failed") {
    return response.status(400).json({ message: "Invalid JSON body." });
  }

  // Log only the error type: request bodies may contain sensitive data.
  console.error("Unhandled request error:", error.name);
  return response.status(500).json({ message: "Something went wrong." });
});

async function startServer(port = process.env.PORT || 3000) {
  await initializeDatabase();

  return app.listen(port, () => {
    console.log(`Expense Tracker is running at http://localhost:${port}/signup`);
  });
}

// Tests import app.js without starting a server. The server starts only when
// this file is run directly with `npm start` or `node app.js`.
if (require.main === module) {
  startServer().catch((error) => {
    console.error("Server startup failed:", error.name);
    process.exit(1);
  });
}

module.exports = app;
module.exports.startServer = startServer;
module.exports.initializeDatabase = initializeDatabase;
