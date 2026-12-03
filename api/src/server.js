import rateLimit from "express-rate-limit";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import crypto from "crypto";
import "dotenv/config";

import { query, pool } from "./db.js";
import {
  hashPassword,
  checkPassword,
  createToken,
  authRequired
} from "./auth.js";
import { paymentRouter, stripeWebhookHandler } from "./payments.js";
import paystackRouter, { paystackWebhookHandler } from "./paystack.js";

const app = express();
app.get('/api/config', (req, res) => res.json({ env: process.env.APP_ENV === 'production' ? 'live' : 'sandbox' }));

app.set("trust proxy", 1);
app.use("/api/auth", rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false }));

app.use(helmet());

app.use(
  cors({
    origin: process.env.CORS_ORIGIN || "*"
  })
);

app.post("/api/payments/webhook", express.raw({ type: "application/json" }), stripeWebhookHandler);
app.post("/api/paystack/webhook", express.raw({ type: "application/json" }), paystackWebhookHandler);
app.use("/api/paystack", paystackRouter);
app.use(express.json({
  limit: "1mb"
}));

app.use("/api/payments", paymentRouter);

function reference(prefix = "EFIK") {
  return `${prefix}-${Date.now()}-${crypto.randomBytes(5).toString("hex")}`;
}

app.get("/health", async (_req, res) => {
  try {
    await query("SELECT 1");

    res.json({
      ok: true,
      brand: "EfikPay",
      service: "EfikPay Core",
      network: "EfikChain",
      chainId: Number(process.env.EFIKCHAIN_ID || 199714)
    });
  } catch (err) {
    console.error("Health DB error:", err.message);
    res.status(503).json({
      ok: false,
      error: "Database unavailable"
    });
  }
});


app.get("/wallet.js", (_req, res) => { res.type("text/javascript"); res.sendFile(process.cwd() + "/public/wallet.js"); });
app.get("/wallet.css", (_req, res) => { res.type("text/css"); res.sendFile(process.cwd() + "/public/wallet.css"); });
app.get("/app", (_req, res) => { res.set("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:[STRIPPED] connect-src 'self'"); res.sendFile(process.cwd() + "/public/wallet.html"); });
app.get("/wallet", (_req, res) => { res.sendFile(process.cwd() + "/public/wallet.html"); });
app.get("/", (_req, res) => res.redirect("/app"));
app.get("/", (_req, res) => {
  res.json({ ok: true, brand: "EfikPay", service: "EfikPay Core", message: "EfikPay API is running", health: "/health" });
});

// REGISTER
app.post("/api/auth/register", async (req, res) => {
  try {
    const {
      email,
      phone,
      password,
      firstName,
      lastName
    } = req.body;

    if (
      !email ||
      !phone ||
      !password ||
      !firstName ||
      !lastName
    ) {
      return res.status(400).json({
        error: "All account fields are required"
      });
    }

    if (password.length < 8) {
      return res.status(400).json({
        error: "Password must contain at least 8 characters"
      });
    }

    const exists = await query(
      `
      SELECT id
      FROM users
      WHERE email = $1 OR phone = $2
      `,
      [
        email.toLowerCase(),
        phone
      ]
    );

    if (exists.rowCount) {
      return res.status(409).json({
        error: "Email or phone already registered"
      });
    }

    const passwordHash =
      await hashPassword(password);

    const result = await query(
      `
      INSERT INTO users
      (
        email,
        phone,
        password_hash,
        first_name,
        last_name
      )
      VALUES ($1,$2,$3,$4,$5)
      RETURNING
        id,
        email,
        phone,
        first_name,
        last_name,
        kyc_status,
        account_number
      `,
      [
        email.toLowerCase(),
        phone,
        passwordHash,
        firstName.trim(),
        lastName.trim()
      ]
    );

    const user = result.rows[0];

    await query(
      `
      INSERT INTO wallets
      (user_id, currency)
      VALUES
      ($1, 'NGN'),
      ($1, 'GBP'),
      ($1, 'USD'),
      ($1, 'EFIK')
      `,
      [user.id]
    );

    res.status(201).json({
      brand: "EfikPay",
      token: createToken(user),
      user
    });

  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Unable to create EfikPay account"
    });
  }
});


// LOGIN
app.post("/api/auth/login", async (req, res) => {
  try {
    const {
      email,
      password
    } = req.body;

    const result = await query(
      `
      SELECT *
      FROM users
      WHERE email = $1
      `,
      [(email || "").toLowerCase()]
    );

    if (!result.rowCount) {
      return res.status(401).json({
        error: "Invalid email or password"
      });
    }

    const user = result.rows[0];

    const valid =
      await checkPassword(
        password || "",
        user.password_hash
      );

    if (!valid) {
      return res.status(401).json({
        error: "Invalid email or password"
      });
    }

    delete user.password_hash;

    res.json({
      brand: "EfikPay",
      token: createToken(user),
      user
    });

  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Login failed"
    });
  }
});


// CURRENT USER
app.get(
  "/api/me",
  authRequired,
  async (req, res) => {

    const result = await query(
      `
      SELECT
        id,
        email,
        phone,
        first_name,
        last_name,
        kyc_status,
        account_number,
        status,
        created_at
      FROM users
      WHERE id = $1
      `,
      [req.user.sub]
    );

    res.json({
      brand: "EfikPay",
      user: result.rows[0]
    });
  }
);


// WALLETS
app.get(
  "/api/wallets",
  authRequired,
  async (req, res) => {

    const result = await query(
      `
      SELECT
        currency,
        balance,
        available_balance
      FROM wallets
      WHERE user_id = $1
      ORDER BY currency
      `,
      [req.user.sub]
    );

    res.json({
      brand: "EfikPay",
      wallets: result.rows
    });
  }
);


// TRANSACTIONS
app.get(
  "/api/transactions",
  authRequired,
  async (req, res) => {

    const result = await query(
      `
      SELECT
        entry_type,
        direction,
        amount,
        currency,
        reference,
        status,
        metadata,
        created_at
      FROM ledger_entries
      WHERE user_id = $1
      ORDER BY created_at DESC
      LIMIT 100
      `,
      [req.user.sub]
    );

    res.json({
      brand: "EfikPay",
      transactions: result.rows
    });
  }
);


// INTERNAL EFIKPAY TRANSFER
app.post(
  "/api/transfers/internal",
  authRequired,
  async (req, res) => {

    const client = await pool.connect();

    try {
      const {
        receiverEmail,
        amount,
        currency
      } = req.body;

      const numericAmount =
        Number(amount);

      if (
        !receiverEmail ||
        !Number.isFinite(numericAmount) ||
        numericAmount <= 0 ||
        !currency
      ) {
        return res.status(400).json({
          error: "Invalid transfer"
        });
      }

      await client.query("BEGIN");

      const senderResult =
        await client.query(
          `
          SELECT id
          FROM wallets
          WHERE user_id = $1
          AND currency = $2
          FOR UPDATE
          `,
          [
            req.user.sub,
            currency
          ]
        );

      if (!senderResult.rowCount) {
        throw new Error(
          "Sender wallet does not exist"
        );
      }

      const receiverResult =
        await client.query(
          `
          SELECT id
          FROM users
          WHERE email = $1
          `,
          [
            receiverEmail.toLowerCase()
          ]
        );

      if (!receiverResult.rowCount) {
        throw new Error(
          "EfikPay recipient not found"
        );
      }

      const receiverId =
        receiverResult.rows[0].id;

      if (receiverId === req.user.sub) {
        throw new Error(
          "Cannot transfer to yourself"
        );
      }

      const receiverWallet =
        await client.query(
          `
          SELECT id
          FROM wallets
          WHERE user_id = $1
          AND currency = $2
          FOR UPDATE
          `,
          [
            receiverId,
            currency
          ]
        );

      if (!receiverWallet.rowCount) {
        throw new Error(
          "Recipient wallet does not exist"
        );
      }

      const senderWallet =
        senderResult.rows[0].id;

      const recipientWallet =
        receiverWallet.rows[0].id;

      const balance =
        await client.query(
          `
          SELECT available_balance
          FROM wallets
          WHERE id = $1
          FOR UPDATE
          `,
          [senderWallet]
        );

      const available =
        Number(
          balance.rows[0]
            .available_balance
        );

      if (available < numericAmount) {
        throw new Error(
          "Insufficient available balance"
        );
      }

      const ref =
        makeRef(req);

      await client.query(
        `
        UPDATE wallets
        SET
          balance = balance - $1,
          available_balance =
            available_balance - $1
        WHERE id = $2
        `,
        [
          numericAmount,
          senderWallet
        ]
      );

      await client.query(
        `
        UPDATE wallets
        SET
          balance = balance + $1,
          available_balance =
            available_balance + $1
        WHERE id = $2
        `,
        [
          numericAmount,
          recipientWallet
        ]
      );

      await client.query(
        `
        INSERT INTO ledger_entries
        (
          user_id,
          wallet_id,
          entry_type,
          direction,
          amount,
          currency,
          reference,
          status,
          metadata
        )
        VALUES
        ($1,$2,'internal_transfer','debit',$3,$4,$5::text||':debit','posted',$6),
        ($7,$8,'internal_transfer','credit',$3,$4,$5::text||':credit','posted',$9)
        `,
        [
          req.user.sub,
          senderWallet,
          numericAmount,
          currency,
          ref,
          JSON.stringify({
            recipient: receiverEmail
          }),

          receiverId,
          recipientWallet,

          JSON.stringify({
            sender: req.user.sub
          })
        ]
      );

      await client.query(
        `
        INSERT INTO transfers
        (
          sender_user_id,
          receiver_user_id,
          amount,
          currency,
          reference,
          status
        )
        VALUES ($1,$2,$3,$4,$5,'completed')
        `,
        [
          req.user.sub,
          receiverId,
          numericAmount,
          currency,
          ref
        ]
      );

      await client.query("COMMIT");

      res.status(201).json({
        brand: "EfikPay",
        status: "completed",
        reference: ref,
        amount: numericAmount,
        currency
      });

    } catch (error) {

      await client.query("ROLLBACK");

      res.status(400).json({
        error: safeMessage(error)
      });

    } finally {
      client.release();
    }
  }
);


// EFIKCHAIN CONFIG
app.get(
  "/api/efikchain",
  (_req, res) => {

    res.json({
      brand: "EfikPay",

      network: "EfikChain",

      chainId:
        Number(
          process.env.EFIKCHAIN_ID || 199714
        ),

      rpc:
        process.env.EFIKCHAIN_RPC_URL
    });
  }
);


const PORT =
  Number(process.env.PORT || 8080);

app.listen(
  PORT,
  () => {
    console.log(
      `EfikPay Core running on port ${PORT}`
    );
  }
);
function makeRef(req) {
  const key = String(req.get("Idempotency-Key") || "")
    .replace(/[^A-Za-z0-9_-]/g, "")
    .slice(0, 64);
  return key ? `EFIKPAY-${req.user.sub}-${key}` : reference("EFIKPAY");
}

function safeMessage(error) {
  if (error.code === "23505") return "Duplicate request";
  if (error.code) return "Transfer failed. Please try again.";
  return error.message;
}
