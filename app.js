"use strict";

const express = require("express");
const path = require("path");

const app = express();
const publicDirectory = path.join(__dirname, "public");

// Both routes render the same signup screen. Express static middleware below
// handles direct asset requests such as /css/signup.css and /js/signup.js.
app.get(["/", "/signup"], (request, response) => {
  response.sendFile(path.join(publicDirectory, "signup.html"));
});

app.use(express.static(publicDirectory));

function startServer(port = process.env.PORT || 3000) {
  return app.listen(port, () => {
    console.log(`Expense Tracker is running at http://localhost:${port}/signup`);
  });
}

// Tests import app.js without starting a server. The server starts only when
// this file is run directly with `npm start` or `node app.js`.
if (require.main === module) {
  startServer();
}

module.exports = app;
