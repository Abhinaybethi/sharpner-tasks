"use strict";

const axios = require("axios");
const { getPaymentConfig } = require("../config/payments");

const CASHFREE_REQUEST_TIMEOUT_MS = 15000;

let cashfreeClient = null;

function createCashfreeClient() {
  const config = getPaymentConfig();

  if (!config.paymentsEnabled) {
    const error = new Error("Cashfree Sandbox credentials are not configured.");
    error.code = "PAYMENTS_DISABLED";
    throw error;
  }

  // Load the SDK lazily so the expense tracker still starts and runs when
  // payment credentials are absent.
  const { Cashfree, CFEnvironment } = require("cashfree-pg");

  // cashfree-pg 6.0.6 does not create an axios instance itself. It also uses
  // the HTTP client for every API call, so supply a timeout-configured client
  // and disable the SDK's remote error analytics.
  const httpClient = axios.create({ timeout: CASHFREE_REQUEST_TIMEOUT_MS });
  const client = new Cashfree(
    CFEnvironment.SANDBOX,
    config.clientId,
    config.clientSecret,
    undefined,
    undefined,
    undefined,
    false,
    httpClient
  );

  return client;
}

function getCashfreeClient() {
  if (!cashfreeClient) {
    cashfreeClient = createCashfreeClient();
  }

  return cashfreeClient;
}

function resetCashfreeClientForTests() {
  cashfreeClient = null;
}

function responseData(response) {
  return response && response.data !== undefined ? response.data : response;
}

async function createOrder({ merchantOrderId, amount, currency, customer }) {
  const config = getPaymentConfig();
  const client = getCashfreeClient();

  const request = {
    order_id: merchantOrderId,
    order_amount: Number(amount),
    order_currency: currency,
    order_note: "Premium membership",
    customer_details: {
      customer_id: `user_${customer.id}`,
      customer_name: customer.name,
      customer_email: customer.email,
      customer_phone: config.customerPhone,
    },
  };

  if (config.returnUrl) {
    request.order_meta = { return_url: config.returnUrl };
  }

  const response = await client.PGCreateOrder(
    request,
    merchantOrderId,
    merchantOrderId
  );
  const order = responseData(response);

  return {
    cashfreeOrderId:
      order && order.cf_order_id !== undefined
        ? String(order.cf_order_id)
        : null,
    paymentSessionId:
      order && typeof order.payment_session_id === "string"
        ? order.payment_session_id
        : null,
    providerOrderStatus:
      order && order.order_status ? String(order.order_status) : null,
  };
}

async function fetchPayments(merchantOrderId) {
  const client = getCashfreeClient();
  const response = await client.PGOrderFetchPayments(
    merchantOrderId,
    `payments-${merchantOrderId}`
  );
  const payments = responseData(response);

  if (!Array.isArray(payments)) {
    throw new Error("Cashfree returned an unexpected payment history payload.");
  }

  return payments;
}

/**
 * Verifies Cashfree's HMAC signature against the exact raw request body. The
 * installed SDK's signature is:
 * PGVerifyWebhookSignature(signature, rawBody, timestamp).
 */
function verifyWebhookSignature(signature, rawBody, timestamp) {
  const client = getCashfreeClient();
  return client.PGVerifyWebhookSignature(signature, rawBody, timestamp);
}

module.exports = {
  CASHFREE_REQUEST_TIMEOUT_MS,
  createOrder,
  fetchPayments,
  verifyWebhookSignature,
  resetCashfreeClientForTests,
};
