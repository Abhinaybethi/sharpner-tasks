"use strict";

const crypto = require("node:crypto");
const Expense = require("../models/expense");
const DownloadedReport = require("../models/downloadedReport");
const { buildExpenseCsv } = require("../utils/reportCsv");
const {
  PRESIGN_EXPIRES_SECONDS,
  uploadReport,
  createDownloadUrl,
  deleteReportObject,
} = require("../services/reportStorage");

// Bounds peak memory for very large accounts. Normal report sizes are built
// entirely in memory; anything above the cap is rejected before loading rows.
const DEFAULT_MAX_REPORT_EXPENSES = 100000;

function maxReportExpenses() {
  const value = Number.parseInt(process.env.REPORT_MAX_EXPENSES, 10);
  return Number.isFinite(value) && value > 0
    ? value
    : DEFAULT_MAX_REPORT_EXPENSES;
}

function isPremium(user) {
  return Boolean(user) && user.isPremium === true;
}

// The assignment requires 401 for non-premium report generation.
function premiumRequired(response) {
  return response
    .status(401)
    .json({ message: "Premium membership required." });
}

function reportNotConfigured(response) {
  return response.status(503).json({
    message:
      "Report storage is not configured. Please contact the administrator.",
  });
}

function generationFailed(response) {
  return response
    .status(502)
    .json({ message: "Unable to generate the report right now. Please try again." });
}

function reportFileName(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  const stamp = `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(
    date.getUTCDate()
  )}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(
    date.getUTCSeconds()
  )}`;
  return `expense-report-${stamp}.csv`;
}

function reportObjectKey(userId) {
  return `reports/${userId}/${Date.now()}-${crypto.randomUUID()}.csv`;
}

function toReportSummary(report) {
  return {
    id: report.id,
    fileName: report.fileName,
    expenseCount: report.expenseCount,
    createdAt: report.createdAt,
  };
}

/** Premium-only CSV report generation uploaded to the private S3 bucket. */
async function generateReport(request, response) {
  if (!isPremium(request.user)) {
    return premiumRequired(response);
  }

  const userId = Number(request.user.id);

  try {
    const expenseCount = await Expense.count({ where: { userId } });
    if (expenseCount > maxReportExpenses()) {
      return response.status(413).json({
        message: "This report is too large to generate online.",
      });
    }

    // All rows for the owner, independent of the paginated dashboard query.
    const expenses = await Expense.findAll({
      where: { userId },
      order: [
        ["createdAt", "ASC"],
        ["id", "ASC"],
      ],
      attributes: [
        "id",
        "amount",
        "description",
        "category",
        "note",
        "createdAt",
      ],
    });

    const csv = buildExpenseCsv(expenses);
    const fileName = reportFileName();
    const s3Key = reportObjectKey(userId);

    try {
      await uploadReport({
        key: s3Key,
        body: Buffer.from(csv, "utf8"),
        fileName,
      });
    } catch (error) {
      if (error && error.code === "S3_NOT_CONFIGURED") {
        return reportNotConfigured(response);
      }
      // Log the error type only: never credentials, URLs or report contents.
      console.error("Report upload failed:", error && error.name);
      return generationFailed(response);
    }

    // Metadata is saved only after a successful upload.
    let report;
    try {
      report = await DownloadedReport.create({
        userId,
        fileName,
        s3Key,
        expenseCount: expenses.length,
      });
    } catch (error) {
      console.error("Report metadata save failed:", error && error.name);
      try {
        await deleteReportObject(s3Key);
      } catch (cleanupError) {
        console.error("Report cleanup failed:", cleanupError && cleanupError.name);
      }
      return response.status(500).json({
        message: "The report could not be saved. Please try again.",
      });
    }

    let downloadUrl = null;
    try {
      downloadUrl = await createDownloadUrl({ key: s3Key, fileName });
    } catch (error) {
      // The upload and history row succeeded; the user can retry the download
      // from history, which mints a fresh URL.
      if (!(error && error.code === "S3_NOT_CONFIGURED")) {
        console.error("Report download URL failed:", error && error.name);
      }
    }

    return response.status(201).json({
      message: "Report generated successfully.",
      downloadUrl,
      expiresIn: downloadUrl ? PRESIGN_EXPIRES_SECONDS : null,
      report: toReportSummary(report),
    });
  } catch (error) {
    console.error("Report generation failed:", error && error.name);
    return generationFailed(response);
  }
}

/** Lists the authenticated user's report history (newest first). */
async function listReports(request, response) {
  if (!isPremium(request.user)) {
    return premiumRequired(response);
  }

  try {
    const reports = await DownloadedReport.findAll({
      where: { userId: request.user.id },
      attributes: ["id", "fileName", "expenseCount", "createdAt"],
      order: [
        ["createdAt", "DESC"],
        ["id", "DESC"],
      ],
      limit: 50,
    });

    return response.status(200).json({
      message: "Reports retrieved successfully.",
      reports: reports.map(toReportSummary),
    });
  } catch (error) {
    console.error("Report history lookup failed:", error && error.name);
    return response
      .status(500)
      .json({ message: "Unable to load report history." });
  }
}

/** Mints a fresh 5-minute URL for one of the user's reports. */
async function downloadReport(request, response) {
  if (!isPremium(request.user)) {
    return premiumRequired(response);
  }

  const rawId = request.params.id;
  if (!/^\d+$/.test(String(rawId))) {
    return response.status(404).json({ message: "Report not found." });
  }

  try {
    const report = await DownloadedReport.findOne({
      where: { id: Number(rawId), userId: request.user.id },
    });

    // Scoping by userId makes another user's report indistinguishable from a
    // missing one, so existence is not leaked.
    if (!report) {
      return response.status(404).json({ message: "Report not found." });
    }

    const downloadUrl = await createDownloadUrl({
      key: report.s3Key,
      fileName: report.fileName,
    });

    return response.status(200).json({
      message: "Download URL created successfully.",
      downloadUrl,
      expiresIn: PRESIGN_EXPIRES_SECONDS,
      report: toReportSummary(report),
    });
  } catch (error) {
    if (error && error.code === "S3_NOT_CONFIGURED") {
      return reportNotConfigured(response);
    }
    console.error("Report download URL failed:", error && error.name);
    return generationFailed(response);
  }
}

module.exports = { generateReport, listReports, downloadReport };
