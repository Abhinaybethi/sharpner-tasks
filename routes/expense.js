"use strict";

const express = require("express");
const { authenticate } = require("../middleware/authenticate");
const { csrfProtection } = require("../middleware/csrf");
const { addExpense, getExpenses, deleteExpense, updateExpense } = require("../controllers/expense");

const router = express.Router();

// All expense routes require authentication.
router.use(authenticate);

router.post("/add-expense", csrfProtection, addExpense);
router.get("/get-expenses", getExpenses);
router.delete("/delete-expense/:id", csrfProtection, deleteExpense);
router.put("/update-expense/:id", csrfProtection, updateExpense);

module.exports = router;
