"use strict";

const { sequelize } = require("../config/database");
const Order = require("../models/order");
const User = require("../models/user");
const cashfreeService = require("./cashfree");

const FAILED_PROVIDER_STATUSES = new Set(["FAILED", "CANCELLED", "VOID"]);
const WAITING_PROVIDER_STATUSES = new Set(["PENDING", "NOT_ATTEMPTED"]);

function normalizeStatus(value) {
  return String(value || "").trim().toUpperCase();
}

function amountsMatch(payment, order) {
  const paymentAmount = Number(payment.payment_amount);
  const orderAmount = Number(order.amount);

  return (
    Number.isFinite(paymentAmount) &&
    Number.isFinite(orderAmount) &&
    paymentAmount.toFixed(2) === orderAmount.toFixed(2)
  );
}

function currenciesMatch(payment, order) {
  if (!payment.payment_currency) {
    return true;
  }

  return (
    String(payment.payment_currency).trim().toUpperCase() ===
    String(order.currency).trim().toUpperCase()
  );
}

function isMatchingOrder(payment, order) {
  return (
    String(payment.order_id || "") === String(order.merchantOrderId || "")
  );
}

function isSuccessfulPayment(payment, order) {
  return (
    normalizeStatus(payment.payment_status) === "SUCCESS" &&
    isMatchingOrder(payment, order) &&
    amountsMatch(payment, order) &&
    currenciesMatch(payment, order)
  );
}

function failureReasonFromPayment(payment) {
  const errorDetails = payment && payment.error_details;
  const reason =
    (errorDetails && (errorDetails.error_reason || errorDetails.error_description)) ||
    (payment && payment.payment_message) ||
    "Payment was declined.";

  return String(reason).slice(0, 500);
}

/**
 * Converts Cashfree's list of attempted payments into one local state.
 *
 * A valid successful payment always wins, even when earlier attempts failed.
 * Empty histories, in-flight attempts, abandoned checkouts, amount mismatches,
 * and unknown statuses remain PENDING for a later reconciliation.
 */
function classifyPaymentHistory(payments, order) {
  if (!Array.isArray(payments) || payments.length === 0) {
    return {
      status: "PENDING",
      reason: "No payment attempt is available yet.",
      payment: null,
    };
  }

  const successfulPayment = payments.find((payment) =>
    isSuccessfulPayment(payment, order)
  );

  if (successfulPayment) {
    return {
      status: "SUCCESSFUL",
      reason: null,
      payment: successfulPayment,
    };
  }

  // A reported success that does not match this merchant order, amount, or
  // currency must never grant premium. Treat it as an uncertain result.
  const hasUnverifiedSuccess = payments.some(
    (payment) => normalizeStatus(payment.payment_status) === "SUCCESS"
  );

  if (hasUnverifiedSuccess) {
    return {
      status: "PENDING",
      reason:
        "A successful payment did not match the expected order amount or currency and needs review.",
      payment: null,
    };
  }

  const statuses = payments
    .map((payment) => normalizeStatus(payment.payment_status))
    .filter(Boolean);

  if (statuses.some((status) => WAITING_PROVIDER_STATUSES.has(status))) {
    return {
      status: "PENDING",
      reason: "A payment attempt is still being processed.",
      payment: null,
    };
  }

  // USER_DROPPED means the customer closed checkout. It is not a confirmed
  // decline, so keep the order pending and allow a later attempt.
  if (statuses.includes("USER_DROPPED")) {
    return {
      status: "PENDING",
      reason: "Checkout was not completed.",
      payment: null,
    };
  }

  const failedPayments = payments.filter((payment) =>
    FAILED_PROVIDER_STATUSES.has(normalizeStatus(payment.payment_status))
  );

  if (failedPayments.length === payments.length) {
    const latestFailure = failedPayments[failedPayments.length - 1];

    return {
      status: "FAILED",
      reason: failureReasonFromPayment(latestFailure),
      payment: latestFailure,
    };
  }

  return {
    status: "PENDING",
    reason: "The payment status could not be confirmed yet.",
    payment: null,
  };
}

async function applySuccessfulOutcome(orderId, payment) {
  return sequelize.transaction(async (transaction) => {
    const lockedOrder = await Order.findByPk(orderId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (!lockedOrder) {
      return null;
    }

    const user = await User.findByPk(lockedOrder.userId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (!user) {
      throw new Error("Order owner no longer exists.");
    }

    if (lockedOrder.status !== "SUCCESSFUL") {
      await lockedOrder.update(
        {
          status: "SUCCESSFUL",
          cashfreePaymentId: payment.cf_payment_id
            ? String(payment.cf_payment_id)
            : null,
          failureReason: null,
        },
        { transaction }
      );
    }

    if (!user.isPremium || !user.premiumActivatedAt) {
      await user.update(
        {
          isPremium: true,
          premiumActivatedAt: user.premiumActivatedAt || new Date(),
        },
        { transaction }
      );
    }

    return {
      status: "SUCCESSFUL",
      isPremium: true,
      failureReason: null,
    };
  });
}

async function applyFailedOutcome(orderId, reason, payment) {
  return sequelize.transaction(async (transaction) => {
    const lockedOrder = await Order.findByPk(orderId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (!lockedOrder) {
      return null;
    }

    // A successful order is terminal and is never downgraded by a delayed,
    // duplicate, or failed provider event.
    if (lockedOrder.status === "SUCCESSFUL") {
      return {
        status: "SUCCESSFUL",
        isPremium: true,
        failureReason: null,
      };
    }

    await lockedOrder.update(
      {
        status: "FAILED",
        cashfreePaymentId:
          payment && payment.cf_payment_id
            ? String(payment.cf_payment_id)
            : lockedOrder.cashfreePaymentId,
        failureReason: String(reason || "Payment was declined.").slice(0, 500),
      },
      { transaction }
    );

    const user = await User.findByPk(lockedOrder.userId, { transaction });

    return {
      status: "FAILED",
      isPremium: Boolean(user && user.isPremium),
      failureReason: lockedOrder.failureReason,
    };
  });
}

/**
 * Re-fetches authoritative payment data from Cashfree and updates the local
 * order only inside a transaction. The browser callback and webhook payload
 * are merely triggers; neither is trusted as payment proof.
 */
async function reconcileOrder(order) {
  if (!order) {
    return { status: "PENDING", isPremium: false, failureReason: null };
  }

  if (order.status === "SUCCESSFUL") {
    const user = await User.findByPk(order.userId, { attributes: ["isPremium"] });
    return {
      status: "SUCCESSFUL",
      isPremium: Boolean(user && user.isPremium),
      failureReason: null,
    };
  }

  let payments;
  try {
    payments = await cashfreeService.fetchPayments(order.merchantOrderId);
  } catch (error) {
    console.error(
      "Cashfree payment reconciliation failed:",
      error.name || "Error"
    );

    return {
      status: "PENDING",
      isPremium: false,
      failureReason:
        "Cashfree could not be reached. The payment remains pending and will be checked again.",
    };
  }

  const outcome = classifyPaymentHistory(payments, order);

  if (outcome.status === "SUCCESSFUL") {
    return applySuccessfulOutcome(order.id, outcome.payment);
  }

  if (outcome.status === "FAILED") {
    return applyFailedOutcome(order.id, outcome.reason, outcome.payment);
  }

  // A previously failed order is not moved back to pending automatically. It
  // can still become successful if a later verified payment is found.
  if (order.status === "FAILED") {
    const user = await User.findByPk(order.userId, { attributes: ["isPremium"] });
    return {
      status: "FAILED",
      isPremium: Boolean(user && user.isPremium),
      failureReason: order.failureReason,
    };
  }

  return {
    status: "PENDING",
    isPremium: false,
    failureReason: outcome.reason,
  };
}

module.exports = {
  FAILED_PROVIDER_STATUSES,
  WAITING_PROVIDER_STATUSES,
  classifyPaymentHistory,
  isSuccessfulPayment,
  reconcileOrder,
};
