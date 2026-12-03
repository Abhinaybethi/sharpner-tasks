"use strict";

const crypto = require("node:crypto");
const { sequelize } = require("../config/database");
const { getPaymentConfig, getPublicPaymentConfig } = require("../config/payments");
const Expense = require("../models/expense");
const Order = require("../models/order");
const User = require("../models/user");
const cashfreeService = require("../services/cashfree");
const { reconcileOrder } = require("../services/paymentReconciliation");

const ACTIVE_CHECKOUT_WINDOW_MS = 30 * 60 * 1000;

function toPublicOrder(order) {
  return {
    id: order.id,
    merchantOrderId: order.merchantOrderId,
    cashfreeOrderId: order.cashfreeOrderId,
    paymentSessionId: order.paymentSessionId,
    amount: Number(order.amount),
    currency: order.currency,
    status: order.status,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  };
}

function makeMerchantOrderId(userId) {
  const timestamp = Date.now().toString(36).toUpperCase();
  const random = crypto.randomBytes(6).toString("hex").toUpperCase();
  return `PREMIUM_${userId}_${timestamp}_${random}`;
}

function isActiveCheckout(order) {
  if (!order || order.status !== "PENDING" || !order.paymentSessionId) {
    return false;
  }

  const createdAt = new Date(order.createdAt).getTime();
  return (
    Number.isFinite(createdAt) &&
    Date.now() - createdAt < ACTIVE_CHECKOUT_WINDOW_MS
  );
}

function extractWebhookOrderId(event) {
  const payload = event && event.object ? event.object : {};
  const data = payload.data || {};
  const order = data.order || payload.order || {};
  const payment = data.payment || payload.payment || {};

  return order.order_id || payment.order_id || payload.order_id || null;
}

async function getPremiumStatus(request, response) {
  let publicConfig;

  try {
    publicConfig = getPublicPaymentConfig();
  } catch (error) {
    console.error("Premium configuration is invalid:", error.name || "Error");
    publicConfig = {
      price: null,
      paymentsEnabled: false,
      environment: "SANDBOX",
    };
  }

  return response.json({
    isPremium: request.user.isPremium === true,
    ...publicConfig,
  });
}

async function getLeaderboard(request, response) {
  try {
    // One grouped join computes every user's total. Eager loading avoids the
    // N+1 pattern of fetching users and then summing expenses for each one.
    const rows = await User.findAll({
      attributes: [
        ["id", "userId"],
        "name",
        [
          sequelize.fn("SUM", sequelize.col("expenses.amount")),
          "totalAmount",
        ],
      ],
      include: [
        {
          model: Expense,
          as: "expenses",
          attributes: [],
          required: true,
        },
      ],
      group: [sequelize.col("User.id"), sequelize.col("User.name")],
      order: [
        [sequelize.literal("totalAmount"), "DESC"],
        [sequelize.col("User.id"), "ASC"],
      ],
      raw: true,
      subQuery: false,
    });

    const leaderboard = rows.map((row, index) => ({
      rank: index + 1,
      userId: Number(row.userId),
      name: row.name,
      totalAmount: Number(row.totalAmount),
    }));

    return response.json({ leaderboard });
  } catch (error) {
    console.error("Leaderboard query failed:", error.name || "Error");
    return response
      .status(500)
      .json({ message: "Unable to load the leaderboard right now." });
  }
}

async function createPremiumOrder(request, response) {
  let config;

  try {
    config = getPaymentConfig();
  } catch (error) {
    console.error("Premium payment configuration failed:", error.name || "Error");
    return response
      .status(503)
      .json({ message: "Payments are temporarily unavailable." });
  }

  if (!config.paymentsEnabled) {
    return response
      .status(503)
      .json({ message: "Payments are temporarily unavailable." });
  }

  let result;

  try {
    result = await sequelize.transaction(async (transaction) => {
      // Locking the user row makes duplicate purchase requests serialise, so a
      // double-click does not create two provider orders or charge twice.
      const user = await User.findByPk(request.user.id, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (!user) {
        const error = new Error("Authenticated user no longer exists.");
        error.statusCode = 401;
        throw error;
      }

      if (user.isPremium) {
        const error = new Error("Premium membership is already active.");
        error.statusCode = 409;
        throw error;
      }

      const existingOrder = await Order.findOne({
        where: { userId: user.id, status: "PENDING" },
        order: [["createdAt", "DESC"]],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (isActiveCheckout(existingOrder)) {
        return { order: existingOrder, reused: true };
      }

      if (existingOrder) {
        await existingOrder.update(
          {
            status: "FAILED",
            failureReason: "Checkout session expired before payment.",
          },
          { transaction }
        );
      }

      const localOrder = await Order.create(
        {
          merchantOrderId: makeMerchantOrderId(user.id),
          userId: user.id,
          amount: config.price,
          currency: config.currency,
          status: "PENDING",
        },
        { transaction }
      );

      let providerOrder;

      try {
        providerOrder = await cashfreeService.createOrder({
          merchantOrderId: localOrder.merchantOrderId,
          amount: config.price,
          currency: config.currency,
          customer: {
            id: user.id,
            name: user.name,
            email: user.email,
          },
        });
      } catch (error) {
        await localOrder.update(
          {
            status: "FAILED",
            failureReason: "Cashfree order creation failed.",
          },
          { transaction }
        );

        return {
          order: localOrder,
          providerError: error,
          creationFailed: true,
          reused: false,
        };
      }

      if (!providerOrder || !providerOrder.paymentSessionId) {
        await localOrder.update(
          {
            status: "FAILED",
            failureReason: "Cashfree did not return a payment session.",
          },
          { transaction }
        );

        return {
          order: localOrder,
          creationFailed: true,
          reused: false,
        };
      }

      await localOrder.update(
        {
          cashfreeOrderId: providerOrder.cashfreeOrderId,
          paymentSessionId: providerOrder.paymentSessionId,
        },
        { transaction }
      );

      return { order: localOrder, reused: false };
    });
  } catch (error) {
    if (error.statusCode === 409) {
      return response.status(409).json({ message: error.message });
    }

    if (error.statusCode === 401) {
      return response.status(401).json({ message: "Authentication required." });
    }

    console.error("Premium order creation failed:", error.name || "Error");
    return response
      .status(500)
      .json({ message: "Unable to create a payment order." });
  }

  if (result.creationFailed) {
    const disabled =
      result.providerError && result.providerError.code === "PAYMENTS_DISABLED";

    return response.status(disabled ? 503 : 502).json({
      message: disabled
        ? "Payments are temporarily unavailable."
        : "Unable to start the payment. Please try again.",
    });
  }

  return response.status(201).json({
    message: result.reused
      ? "Existing payment order reused."
      : "Payment order created.",
    order: toPublicOrder(result.order),
  });
}

async function verifyPremiumOrder(request, response) {
  const orderId = Number(request.params.orderId);

  if (!Number.isSafeInteger(orderId) || orderId <= 0) {
    return response.status(400).json({ message: "Invalid payment order ID." });
  }

  const order = await Order.findOne({
    where: { id: orderId, userId: request.user.id },
  });

  if (!order) {
    return response
      .status(404)
      .json({ message: "Payment order not found." });
  }

  try {
    const result = await reconcileOrder(order);
    const status = result ? result.status : "PENDING";

    if (status === "SUCCESSFUL") {
      return response.json({
        status,
        isPremium: true,
        message: "Transaction successful",
        order: toPublicOrder(await order.reload()),
      });
    }

    if (status === "FAILED") {
      return response.json({
        status,
        isPremium: Boolean(result.isPremium),
        message: "TRANSACTION FAILED",
        order: toPublicOrder(await order.reload()),
      });
    }

    return response.json({
      status: "PENDING",
      isPremium: Boolean(result && result.isPremium),
      message: "Payment is still processing.",
      order: toPublicOrder(await order.reload()),
    });
  } catch (error) {
    console.error("Premium payment verification failed:", error.name || "Error");
    return response
      .status(500)
      .json({ message: "Unable to verify the payment right now." });
  }
}

async function handleCashfreeWebhook(request, response) {
  const signatureHeader = request.headers["x-webhook-signature"];
  const timestampHeader = request.headers["x-webhook-timestamp"];
  const signature = Array.isArray(signatureHeader)
    ? signatureHeader[0]
    : signatureHeader;
  const timestamp = Array.isArray(timestampHeader)
    ? timestampHeader[0]
    : timestampHeader;

  if (!signature || !timestamp || !request.rawBody) {
    return response.status(401).json({ message: "Invalid webhook signature." });
  }

  let event;

  try {
    event = cashfreeService.verifyWebhookSignature(
      String(signature),
      request.rawBody,
      String(timestamp)
    );
  } catch (error) {
    console.warn(
      "Rejected Cashfree webhook with an invalid signature:",
      error.name || "Error"
    );
    return response.status(401).json({ message: "Invalid webhook signature." });
  }

  const merchantOrderId = extractWebhookOrderId(event);

  if (!merchantOrderId) {
    return response.json({ message: "Webhook ignored." });
  }

  const order = await Order.findOne({
    where: { merchantOrderId: String(merchantOrderId) },
  });

  // Unknown orders are acknowledged so Cashfree does not retry them forever.
  if (!order) {
    return response.json({ message: "Webhook ignored." });
  }

  try {
    await reconcileOrder(order);
    return response.json({ message: "Webhook processed." });
  } catch (error) {
    console.error("Cashfree webhook reconciliation failed:", error.name || "Error");
    return response
      .status(500)
      .json({ message: "Unable to process the webhook." });
  }
}

module.exports = {
  createPremiumOrder,
  getLeaderboard,
  getPremiumStatus,
  handleCashfreeWebhook,
  verifyPremiumOrder,
  extractWebhookOrderId,
  isActiveCheckout,
  toPublicOrder,
};
