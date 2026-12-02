"use strict";

const DEFAULT_PREMIUM_PRICE = "499.00";
const DEFAULT_PREMIUM_CURRENCY = "INR";
const DEFAULT_SANDBOX_PHONE = "9999999999";
const SUPPORTED_ENVIRONMENT = "SANDBOX";
const MAX_PREMIUM_AMOUNT = 9999999999.99;

/**
 * Cashfree production credentials are deliberately rejected. This assignment
 * is sandbox-only, so a production environment must never be initialised even
 * if someone sets the variable by mistake.
 */
function getPaymentEnvironment() {
  const environment = String(
    process.env.CASHFREE_ENVIRONMENT || SUPPORTED_ENVIRONMENT
  )
    .trim()
    .toUpperCase();

  if (environment !== SUPPORTED_ENVIRONMENT) {
    throw new Error(
      "CASHFREE_ENVIRONMENT must be SANDBOX. Production payments are disabled for this project."
    );
  }

  return environment;
}

function parsePremiumAmount(rawAmount) {
  const amountText = String(
    rawAmount === undefined || rawAmount === null || rawAmount === ""
      ? DEFAULT_PREMIUM_PRICE
      : rawAmount
  ).trim();

  if (!/^\d+(\.\d{1,2})?$/.test(amountText)) {
    throw new Error(
      "PREMIUM_PRICE must be a positive amount with up to two decimal places."
    );
  }

  const amount = Number(amountText);
  if (
    !Number.isFinite(amount) ||
    amount <= 0 ||
    amount > MAX_PREMIUM_AMOUNT
  ) {
    throw new Error(
      `PREMIUM_PRICE must be greater than zero and at most ${MAX_PREMIUM_AMOUNT}.`
    );
  }

  return amount.toFixed(2);
}

function parseCurrency(rawCurrency) {
  const currency = String(rawCurrency || DEFAULT_PREMIUM_CURRENCY)
    .trim()
    .toUpperCase();

  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new Error("PREMIUM_CURRENCY must be a three-letter currency code.");
  }

  return currency;
}

function parseCustomerPhone(rawPhone) {
  const phone = String(rawPhone || DEFAULT_SANDBOX_PHONE).trim();

  if (!/^\d{10,15}$/.test(phone)) {
    throw new Error(
      "CASHFREE_CUSTOMER_PHONE must contain 10 to 15 digits for Sandbox checkout."
    );
  }

  return phone;
}

/**
 * Reads and validates all payment settings. Secrets are read only from the
 * environment and are never logged or returned to the browser.
 */
function getPaymentConfig() {
  const environment = getPaymentEnvironment();
  const clientId = String(process.env.CASHFREE_CLIENT_ID || "").trim();
  const clientSecret = String(
    process.env.CASHFREE_CLIENT_SECRET || ""
  ).trim();
  const credentialsConfigured = Boolean(clientId && clientSecret);

  return {
    environment,
    clientId,
    clientSecret,
    customerPhone: parseCustomerPhone(process.env.CASHFREE_CUSTOMER_PHONE),
    price: parsePremiumAmount(process.env.PREMIUM_PRICE),
    currency: parseCurrency(process.env.PREMIUM_CURRENCY),
    returnUrl: String(process.env.CASHFREE_RETURN_URL || "").trim(),
    paymentsEnabled: credentialsConfigured,
    credentialsConfigured,
  };
}

/** Safe values that may be sent to an authenticated browser. */
function getPublicPaymentConfig() {
  const config = getPaymentConfig();

  return {
    price: {
      amount: config.price,
      currency: config.currency,
    },
    paymentsEnabled: config.paymentsEnabled,
    environment: config.environment,
  };
}

/**
 * Called during server startup. Missing credentials disable payments without
 * breaking the expense tracker; an unsupported environment is rejected.
 */
function validatePaymentConfig() {
  const config = getPaymentConfig();

  if (!config.credentialsConfigured) {
    console.warn(
      "Cashfree Sandbox credentials are not configured; premium purchases are disabled."
    );
  }

  return config;
}

module.exports = {
  DEFAULT_PREMIUM_PRICE,
  DEFAULT_PREMIUM_CURRENCY,
  SUPPORTED_ENVIRONMENT,
  MAX_PREMIUM_AMOUNT,
  getPaymentConfig,
  getPublicPaymentConfig,
  validatePaymentConfig,
};
