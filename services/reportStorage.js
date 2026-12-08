"use strict";

const {
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const { getS3Client, getS3Config, isS3Configured } = require("../config/s3");

const PRESIGN_EXPIRES_SECONDS = 300;

let testOverrides = null;

/**
 * Download URLs are short lived (5 minutes) and are never persisted. Objects
 * remain private: no ACL is set, so the bucket's default private policy
 * applies and only presigned GETs grant temporary read access.
 */
function safeFileName(fileName) {
  return String(fileName || "expense-report.csv").replace(/["\r\n]/g, "");
}

async function uploadReport({ key, body, fileName }) {
  if (testOverrides && testOverrides.uploadReport) {
    return testOverrides.uploadReport({ key, body, fileName });
  }

  if (!isS3Configured()) {
    const error = new Error("S3 report storage is not configured.");
    error.code = "S3_NOT_CONFIGURED";
    throw error;
  }

  const client = getS3Client();
  const bucket = getS3Config().bucket;

  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: "text/csv; charset=utf-8",
      ContentDisposition: `attachment; filename="${safeFileName(fileName)}"`,
    })
  );
}

async function createDownloadUrl({ key, fileName }) {
  if (testOverrides && testOverrides.createDownloadUrl) {
    return testOverrides.createDownloadUrl({ key, fileName });
  }

  const client = getS3Client();
  const bucket = getS3Config().bucket;

  return getSignedUrl(
    client,
    new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      ResponseContentDisposition: `attachment; filename="${safeFileName(fileName)}"`,
    }),
    { expiresIn: PRESIGN_EXPIRES_SECONDS }
  );
}

async function deleteReportObject(key) {
  if (testOverrides && testOverrides.deleteReportObject) {
    return testOverrides.deleteReportObject(key);
  }

  const client = getS3Client();
  const bucket = getS3Config().bucket;

  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
}

/** Test seam used by the focused suite; never set in production code. */
function setReportStorageForTests(overrides) {
  testOverrides = overrides || null;
}

module.exports = {
  PRESIGN_EXPIRES_SECONDS,
  uploadReport,
  createDownloadUrl,
  deleteReportObject,
  setReportStorageForTests,
};
