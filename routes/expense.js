"use strict";

const express = require("express");
const { authenticate } = require("../middleware/authenticate");
const { csrfProtection } = require("../middleware/csrf");
const { reportLimiter } = require("../middleware/rateLimiter");
const {
  generateReport,
  listReports,
  downloadReport,
} = require("../controllers/report");
const {
  addExpense,
  getExpenses,
  getReportExpenses,
  deleteExpense,
  updateExpense,
  patchExpense,
} = require("../controllers/expense");

const router = express.Router();

// All expense routes require authentication.
router.use(authenticate);

router.post("/add-expense", csrfProtection, addExpense);
// Paginated table endpoint. `page` defaults to 1 and `limit` is capped at 10
// rows per page; the response carries the pagination metadata.
router.get("/get-expenses", getExpenses);
// Full-dataset endpoint used by the Premium Reports view, which needs every
// row of the selected period instead of a single page.
router.get("/report-expenses", getReportExpenses);
// Premium CSV reports stored in the private S3 bucket. Generation is
// rate-limited; history and fresh download links are premium-only too.
router.post("/reports", csrfProtection, reportLimiter, generateReport);
router.get("/reports", listReports);
router.get("/reports/:id/download", downloadReport);
router.delete("/delete-expense/:id", csrfProtection, deleteExpense);
router.put("/update-expense/:id", csrfProtection, updateExpense);
router.patch("/update-expense/:id", csrfProtection, patchExpense);

module.exports = router;
