import express from "express";
import crypto from "node:crypto";
import { rateLimit } from "express-rate-limit";
import { pool } from "./db.js";
import { authRequired } from "./auth.js";

const router = express.Router();
const API = "https://api.paystack.co";
const secretKey = () => process.env.PAYSTACK_SECRET_KEY;

async function ps(path, options = {}) {
  const res = await fetch(API + path, {
    ...options,
    headers: { Authorization: `Bearer ${secretKey()}`, "Content-Type": "application/json" },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.status === false) {
    const err = new Error(body.message || "Paystack request failed");
    err.status = res.status;
    throw err;
  }
  return body.data;
}

router.use(express.json());
router.use((req, res, next) =>
  secretKey() ? next() : res.status(503).json({ error: "Bank deposits are not available yet." })
);

router.get("/account", authRequired, async (req, res) => {
  const r = await pool.query(
    "SELECT account_number, account_name, bank_name FROM paystack_accounts WHERE user_id = $1",
    [req.user.sub]
  );
  if (!r.rowCount) return res.status(404).json({ error: "No account number yet." });
  return res.json({ brand: "EfikPay", account: r.rows[0] });
});

router.post("/account", authRequired, async (req, res) => {
  try {
    const ex = await pool.query(
      "SELECT account_number, account_name, bank_name FROM paystack_accounts WHERE user_id = $1",
      [req.user.sub]
    );
    if (ex.rowCount) return res.json({ brand: "EfikPay", account: ex.rows[0] });

    const u = (await pool.query("SELECT * FROM users WHERE id = $1", [req.user.sub])).rows[0];
    const parts = String(u.full_name || u.name || "").trim().split(/\s+/).filter(Boolean);
    const first = u.first_name || parts[0] || "EfikPay";
    const last = u.last_name || parts.slice(1).join(" ") || "User";
    const phone = u.phone || u.phone_number;
    if (!phone) return res.status(400).json({ error: "Add your phone number first." });

    const customer = await ps("/customer", {
      method: "POST",
      body: JSON.stringify({ email: u.email, first_name: first, last_name: last, phone }),
    });
    const bank =
      process.env.PAYSTACK_PREFERRED_BANK ||
      (secretKey().startsWith("sk_test") ? "test-bank" : "wema-bank");
    const acct = await ps("/dedicated_account", {
      method: "POST",
      body: JSON.stringify({ customer: customer.customer_code, preferred_bank: bank }),
    });
    await pool.query(
      `INSERT INTO paystack_accounts (user_id, customer_code, account_number, account_name, bank_name)
       VALUES ($1,$2,$3,$4,$5) ON CONFLICT (user_id) DO NOTHING`,
      [req.user.sub, customer.customer_code, acct.account_number, acct.account_name, acct.bank.name]
    );
    return res.status(201).json({
      brand: "EfikPay",
      account: { account_number: acct.account_number, account_name: acct.account_name, bank_name: acct.bank.name },
    });
  } catch (error) {
    console.error("EfikPay Paystack account error:", error.message);
    return res.status(500).json({ error: "Unable to create an account number right now." });
  }
});

const lookupLimiter = rateLimit({ windowMs: 60_000, limit: 10 });

router.get("/banks", authRequired, async (_req, res) => {
  try {
    const banks = await ps("/bank?country=nigeria&perPage=200");
    return res.json({ banks: banks.map((b) => ({ name: b.name, code: b.code })) });
  } catch {
    return res.status(500).json({ error: "Unable to load banks." });
  }
});

router.get("/resolve", authRequired, lookupLimiter, async (req, res) => {
  const acct = String(req.query.account_number || "");
  const code = String(req.query.bank_code || "");
  if (!/^\d{10}$/.test(acct) || !/^\d{3,6}$/.test(code))
    return res.status(400).json({ error: "Invalid account details." });
  try {
    const d = await ps(`/bank/resolve?account_number=${acct}&bank_code=${code}`);
    return res.json({ account_name: d.account_name });
  } catch {
    return res.status(404).json({ error: "Account not found." });
  }
});

export async function paystackWebhookHandler(req, res) {
  if (!secretKey()) return res.status(503).send("Not configured.");
  const sig = String(req.get("x-paystack-signature") || "");
  const expected = crypto.createHmac("sha512", secretKey()).update(req.body).digest("hex");
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected)))
    return res.status(400).send("Invalid signature.");

  let event;
  try { event = JSON.parse(req.body.toString("utf8")); } catch { return res.status(400).send("Bad body."); }
  if (event.event !== "charge.success" || event.data?.channel !== "dedicated_nuban")
    return res.json({ received: true, ignored: true });

  const ref = String(event.data.reference || "");
  const client = await pool.connect();
  try {
    const v = await ps(`/transaction/verify/${encodeURIComponent(ref)}`);
    if (v.status !== "success" || v.currency !== "NGN" || v.amount !== event.data.amount || !(v.amount > 0))
      return res.status(400).send("Verification failed.");

    const acct = await client.query(
      "SELECT user_id FROM paystack_accounts WHERE customer_code = $1",
      [v.customer?.customer_code]
    );
    if (!acct.rowCount) return res.status(202).send("Unknown customer; will not credit.");
    const userId = acct.rows[0].user_id;
    const naira = (v.amount / 100).toFixed(2);

    await client.query("BEGIN");
    const w = await client.query(
      "SELECT id FROM wallets WHERE user_id = $1 AND currency = 'NGN' FOR UPDATE",
      [userId]
    );
    if (!w.rowCount) { await client.query("ROLLBACK"); return res.status(500).send("Wallet not found; retry."); }

    const seen = await client.query(
      "INSERT INTO paystack_events (reference, event_type) VALUES ($1,$2) ON CONFLICT (reference) DO NOTHING RETURNING reference",
      [ref, event.event]
    );
    if (!seen.rowCount) { await client.query("COMMIT"); return res.json({ received: true, duplicate: true }); }

    await client.query(
      `UPDATE wallets SET balance = balance + $1::numeric, available_balance = available_balance + $1::numeric WHERE id = $2`,
      [naira, w.rows[0].id]
    );
    await client.query(
      `INSERT INTO ledger_entries (user_id, wallet_id, entry_type, direction, amount, currency, reference, status, metadata)
       VALUES ($1,$2,'bank_deposit','credit',$3::numeric,'NGN',$4,'posted',$5::jsonb)
       ON CONFLICT (reference) DO NOTHING`,
      [userId, w.rows[0].id, naira, `PAYSTACK-${ref}`, JSON.stringify({ paystackReference: ref })]
    );
    await client.query("COMMIT");
    return res.json({ received: true });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("EfikPay Paystack webhook error:", error.message);
    return res.status(500).send("Webhook processing failed.");
  } finally {
    client.release();
  }
}

export default router;
