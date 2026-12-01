import express from "express";
import Stripe from "stripe";
import { pool } from "./db.js";
import { authRequired } from "./auth.js";

export const paymentRouter = express.Router();

const SUPPORTED_WALLET_CURRENCIES = new Set(["GBP", "USD", "NGN"]);

function stripeClient() {
  if (!process.env.STRIPE_SECRET_KEY) {
    const error = new Error("Stripe is not configured");
    error.status = 503;
    throw error;
  }
  return new Stripe(process.env.STRIPE_SECRET_KEY);
}

function parseAmount(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isSafeInteger(Math.round(amount * 100))) {
    return null;
  }
  // GBP, USD and NGN use two decimal places for this integration.
  if (Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-7) return null;
  return Math.round(amount * 100);
}

paymentRouter.post("/intents", authRequired, async (req, res) => {
  const idempotencyKey = req.get("Idempotency-Key");
  const walletCurrency = String(req.body?.currency || "").toUpperCase();
  const amountMinor = parseAmount(req.body?.amount);

  if (!idempotencyKey || idempotencyKey.length < 8 || idempotencyKey.length > 255) {
    return res.status(400).json({ error: "Provide an Idempotency-Key header (8–255 characters)." });
  }
  if (!SUPPORTED_WALLET_CURRENCIES.has(walletCurrency)) {
    return res.status(400).json({ error: "Top-ups are currently supported only for GBP, USD and NGN wallets." });
  }
  if (!amountMinor) {
    return res.status(400).json({ error: "Amount must be positive and have no more than two decimal places." });
  }

  let client;
  try {
    const stripe = stripeClient();
    client = await pool.connect();

    const prior = await client.query(
      `SELECT stripe_payment_intent_id, amount_minor, currency, wallet_currency, status
       FROM payment_intents WHERE user_id = $1 AND idempotency_key = $2`,
      [req.user.sub, idempotencyKey]
    );

    if (prior.rowCount) {
      const saved = prior.rows[0];
      if (Number(saved.amount_minor) !== amountMinor ||
          saved.currency !== walletCurrency.toLowerCase() ||
          saved.wallet_currency !== walletCurrency) {
        return res.status(409).json({ error: "This idempotency key was already used for a different payment." });
      }
      const existing = await stripe.paymentIntents.retrieve(saved.stripe_payment_intent_id);
      return res.status(200).json({
        paymentIntentId: existing.id,
        clientSecret: existing.client_secret,
        status: existing.status,
        currency: walletCurrency,
        amount: amountMinor / 100
      });
    }

    const userResult = await client.query(
      "SELECT id, email, status FROM users WHERE id = $1",
      [req.user.sub]
    );
    if (!userResult.rowCount || userResult.rows[0].status !== "active") {
      return res.status(403).json({ error: "This account cannot make payments." });
    }

    const paymentIntent = await stripe.paymentIntents.create(
      {
        amount: amountMinor,
        currency: walletCurrency.toLowerCase(),
        automatic_payment_methods: { enabled: true },
        receipt_email: userResult.rows[0].email,
        metadata: {
          efikpay_user_id: req.user.sub,
          efikpay_wallet_currency: walletCurrency
        }
      },
      { idempotencyKey: `efikpay:${req.user.sub}:${idempotencyKey}` }
    );

    await client.query(
      `INSERT INTO payment_intents
       (user_id, stripe_payment_intent_id, idempotency_key, amount_minor, currency, wallet_currency, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (user_id, idempotency_key) DO NOTHING`,
      [
        req.user.sub,
        paymentIntent.id,
        idempotencyKey,
        amountMinor,
        walletCurrency.toLowerCase(),
        walletCurrency,
        paymentIntent.status
      ]
    );

    return res.status(201).json({
      paymentIntentId: paymentIntent.id,
      clientSecret: paymentIntent.client_secret,
      status: paymentIntent.status,
      currency: walletCurrency,
      amount: amountMinor / 100
    });
  } catch (error) {
    console.error("EfikPay payment intent error:", error.message);
    return res.status(error.status || 500).json({
      error: error.status ? error.message : "Unable to start payment."
    });
  } finally {
    client?.release();
  }
});

paymentRouter.get("/intents/:id", authRequired, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT stripe_payment_intent_id, amount_minor, currency, wallet_currency, status, created_at
       FROM payment_intents
       WHERE stripe_payment_intent_id = $1 AND user_id = $2`,
      [req.params.id, req.user.sub]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Payment not found." });

    return res.json({
      paymentIntentId: result.rows[0].stripe_payment_intent_id,
      amount: Number(result.rows[0].amount_minor) / 100,
      currency: result.rows[0].wallet_currency,
      status: result.rows[0].status,
      createdAt: result.rows[0].created_at
    });
  } catch (error) {
    console.error("EfikPay payment lookup error:", error.message);
    return res.status(500).json({ error: "Unable to retrieve payment." });
  }
});

export async function stripeWebhookHandler(req, res) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return res.status(503).send("Webhook is not configured.");

  let event;
  try {
    event = stripeClient().webhooks.constructEvent(
      req.body,
      req.get("stripe-signature"),
      secret
    );
  } catch (error) {
    console.warn("Stripe webhook signature rejected:", error.message);
    return res.status(400).send("Invalid webhook signature.");
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const eventInsert = await client.query(
      `INSERT INTO stripe_webhook_events (stripe_event_id, event_type)
       VALUES ($1,$2) ON CONFLICT (stripe_event_id) DO NOTHING RETURNING stripe_event_id`,
      [event.id, event.type]
    );

    if (!eventInsert.rowCount) {
      await client.query("COMMIT");
      return res.json({ received: true, duplicate: true });
    }

    if (event.type === "payment_intent.succeeded") {
      const pi = event.data.object;
      const paymentResult = await client.query(
        `SELECT id, user_id, amount_minor, currency, wallet_currency, status
         FROM payment_intents WHERE stripe_payment_intent_id = $1 FOR UPDATE`,
        [pi.id]
      );

      if (!paymentResult.rowCount) {
        // Roll back the event marker so Stripe can retry after the create request persists.
        await client.query("ROLLBACK");
        return res.status(500).send("Payment record not ready; retry webhook.");
      }

      const payment = paymentResult.rows[0];
      if (Number(payment.amount_minor) !== pi.amount ||
          payment.currency !== pi.currency ||
          payment.user_id !== pi.metadata.efikpay_user_id ||
          payment.wallet_currency !== pi.metadata.efikpay_wallet_currency) {
        await client.query("ROLLBACK");
        console.error("Stripe payment metadata/amount mismatch for", pi.id);
        return res.status(400).send("Payment verification failed.");
      }

      // Different Stripe event IDs can describe the same successful PaymentIntent.
      // The row lock plus this status check prevents a second wallet credit.
      if (payment.status === "succeeded") {
        await client.query(
          "INSERT INTO stripe_webhook_events (stripe_event_id, event_type) VALUES ($1,$2) ON CONFLICT (stripe_event_id) DO NOTHING",
          [event.id, event.type]
        );
        await client.query("COMMIT");
        return res.json({ received: true, alreadyCredited: true });
      }

      const walletResult = await client.query(
        `UPDATE wallets
         SET balance = balance + ($1::numeric / 100),
             available_balance = available_balance + ($1::numeric / 100)
         WHERE user_id = $2 AND currency = $3
         RETURNING id`,
        [payment.amount_minor, payment.user_id, payment.wallet_currency]
      );

      if (!walletResult.rowCount) {
        await client.query("ROLLBACK");
        return res.status(500).send("Wallet not found; retry webhook.");
      }

      await client.query(
        `INSERT INTO ledger_entries
         (user_id, wallet_id, entry_type, direction, amount, currency, reference, status, metadata)
         VALUES ($1,$2,'stripe_top_up','credit',($3::numeric / 100),$4,$5,'posted',$6::jsonb)
         ON CONFLICT (reference) DO NOTHING`,
        [
          payment.user_id,
          walletResult.rows[0].id,
          payment.amount_minor,
          payment.wallet_currency,
          `STRIPE-${pi.id}`,
          JSON.stringify({ stripePaymentIntentId: pi.id, stripeEventId: event.id })
        ]
      );

      await client.query(
        "UPDATE payment_intents SET status = 'succeeded', updated_at = NOW() WHERE id = $1",
        [payment.id]
      );
    } else if (event.type === "payment_intent.payment_failed" ||
               event.type === "payment_intent.canceled") {
      const pi = event.data.object;
      await client.query(
        `UPDATE payment_intents SET status = $2, updated_at = NOW()
         WHERE stripe_payment_intent_id = $1`,
        [pi.id, event.type === "payment_intent.canceled" ? "canceled" : "failed"]
      );
    }

    await client.query("COMMIT");
    return res.json({ received: true });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("EfikPay Stripe webhook processing error:", error.message);
    return res.status(500).send("Webhook processing failed.");
  } finally {
    client.release();
  }
}
