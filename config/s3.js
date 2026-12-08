"use strict";

const { S3Client } = require("@aws-sdk/client-s3");

let cachedClient = null;

function isBlank(value) {
  return value === undefined || value === null || String(value).trim() === "";
}

/**
 * Reads the S3 report-bucket configuration. Credentials are intentionally not
 * read here: the AWS SDK's default provider chain resolves them from the
 * environment, a shared profile, or the EC2/ECS IAM role at request time.
 */
function getS3Config() {
  const region = isBlank(process.env.AWS_REGION)
    ? ""
    : String(process.env.AWS_REGION).trim();
  const bucket = isBlank(process.env.AWS_S3_BUCKET)
    ? ""
    : String(process.env.AWS_S3_BUCKET).trim();

  return { region, bucket, configured: Boolean(region && bucket) };
}

function isS3Configured() {
  return getS3Config().configured;
}

function notConfiguredError() {
  const error = new Error("S3 report storage is not configured.");
  error.code = "S3_NOT_CONFIGURED";
  return error;
}

/** Returns a lazily created client using the SDK default credential chain. */
function getS3Client() {
  const { region, configured } = getS3Config();
  if (!configured) {
    throw notConfiguredError();
  }

  if (!cachedClient) {
    cachedClient = new S3Client({ region });
  }

  return cachedClient;
}

/** Test seam: drops the cached client so a new region/config is picked up. */
function resetS3Client() {
  cachedClient = null;
}

module.exports = {
  getS3Config,
  isS3Configured,
  getS3Client,
  resetS3Client,
};
