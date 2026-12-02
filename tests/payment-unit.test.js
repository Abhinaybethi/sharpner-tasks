"use strict";

process.env.CASHFREE_ENVIRONMENT = "SANDBOX";
process.env.CASHFREE_CLIENT_ID = "test_cashfree_client_id";
process.env.CASHFREE_CLIENT_SECRET = "test_cashfree_client_secret";
process.env.CASHFREE_CUSTOMER_PHONE = "9999999999";
process.env.PREMIUM_PRICE = "499.00";
process.env.PREMIUM_CURRENCY = "INR";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  classifyPaymentHistory,
  isSuccessfulPayment,
} = require("../services/paymentReconciliation");
const {
  getPaymentConfig,
  getPublicPaymentConfig,
} = require("../config/payments");

const order = {
  merchantOrderId: "PREMIUM_ORDER_1",
  amount: "499.00",
  currency: "INR",
};

function payment(overrides = {}) {
  return {
    cf_payment_id: "payment-1",
    order_id: order.merchantOrderId,
    payment_status: "SUCCESS",
    payment_amount: 499,
    payment_currency: "INR",
    payment_message: "Payment successful",
    ...overrides,
  };
}

test("reconciliation accepts only a matching successful payment", () => {
  assert.equal(isSuccessfulPayment(payment(), order), true);
  assert.equal(
    isSuccessfulPayment(payment({ order_id: "OTHER_ORDER" }), order),
    false
  );
  assert.equal(
    isSuccessfulPayment(payment({ payment_amount: 498.99 }), order),
    false
  );
  assert.equal(
    isSuccessfulPayment(payment({ payment_currency: "USD" }), order),
    false
  );
  assert.equal(
    isSuccessfulPayment(payment({ payment_status: "PENDING" }), order),
    false
  );
});

test("a valid success wins even when an earlier attempt failed", () => {
  const outcome = classifyPaymentHistory(
    [
      payment({
        cf_payment_id: "failed-1",
        payment_status: "FAILED",
        error_details: { error_reason: "Insufficient funds" },
      }),
      payment({ cf_payment_id: "success-2" }),
    ],
    order
  );

  assert.equal(outcome.status, "SUCCESSFUL");
  assert.equal(outcome.payment.cf_payment_id, "success-2");
});

test("reported successes that do not match the order stay pending", () => {
  for (const override of [
    { order_id: "OTHER_ORDER" },
    { payment_amount: 1 },
    { payment_currency: "USD" },
  ]) {
    const outcome = classifyPaymentHistory([payment(override)], order);
    assert.equal(outcome.status, "PENDING");
    assert.match(outcome.reason, /did not match/);
  }
});

test("empty, in-flight and abandoned checkouts stay pending", () => {
  for (const history of [
    [],
    [payment({ payment_status: "PENDING" })],
    [payment({ payment_status: "NOT_ATTEMPTED" })],
    [payment({ payment_status: "USER_DROPPED" })],
  ]) {
    const outcome = classifyPaymentHistory(history, order);
    assert.equal(outcome.status, "PENDING");
  }
});

test("only a history made entirely of confirmed failures becomes FAILED", () => {
  const outcome = classifyPaymentHistory(
    [
      payment({
        cf_payment_id: "failed-1",
        payment_status: "FAILED",
        payment_message: "Declined",
      }),
      payment({
        cf_payment_id: "failed-2",
        payment_status: "CANCELLED",
        error_details: { error_reason: "Cancelled by bank" },
      }),
    ],
    order
  );

  assert.equal(outcome.status, "FAILED");
  assert.equal(outcome.reason, "Cancelled by bank");
  assert.equal(outcome.payment.cf_payment_id, "failed-2");

  const unknown = classifyPaymentHistory(
    [payment({ payment_status: "SOMETHING_NEW" })],
    order
  );
  assert.equal(unknown.status, "PENDING");
});

test("payment configuration is sandbox-only and public output excludes secrets", () => {
  const config = getPaymentConfig();
  assert.equal(config.environment, "SANDBOX");
  assert.equal(config.price, "499.00");
  assert.equal(config.currency, "INR");
  assert.equal(config.paymentsEnabled, true);

  const publicConfig = getPublicPaymentConfig();
  assert.deepEqual(publicConfig, {
    price: { amount: "499.00", currency: "INR" },
    paymentsEnabled: true,
    environment: "SANDBOX",
  });
  assert.ok(!JSON.stringify(publicConfig).includes(config.clientSecret));
  assert.ok(!JSON.stringify(publicConfig).includes(config.clientId));

  const saved = process.env.CASHFREE_ENVIRONMENT;
  try {
    process.env.CASHFREE_ENVIRONMENT = "PRODUCTION";
    assert.throws(
      () => getPaymentConfig(),
      /CASHFREE_ENVIRONMENT must be SANDBOX/
    );
  } finally {
    process.env.CASHFREE_ENVIRONMENT = saved;
  }
});

test("invalid premium amounts are rejected instead of being guessed", () => {
  const saved = process.env.PREMIUM_PRICE;
  try {
    for (const invalid of ["0", "-1", "12.345", "abc"]) {
      process.env.PREMIUM_PRICE = invalid;
      assert.throws(() => getPaymentConfig(), /PREMIUM_PRICE/);
    }
  } finally {
    process.env.PREMIUM_PRICE = saved;
  }
});
