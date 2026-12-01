# EfikPay Stripe foundation patch

This patch adds Stripe PaymentIntent creation and webhook-verified wallet top-ups for GBP, USD and NGN.
It does not activate live money movement by itself.

## Apply

1. Install the Stripe SDK in `api/`:
   `npm install stripe`
2. Copy `api/src/payments.js` into your repository at the same path.
3. Apply `api/sql/002_stripe_payments.sql` to the existing PostgreSQL database.
4. In `api/src/server.js`, add this import:
   `import { paymentRouter, stripeWebhookHandler } from "./payments.js";`
5. Register the raw-body webhook route BEFORE `express.json()`:
   `app.post("/api/stripe/webhook", express.raw({ type: "application/json" }), stripeWebhookHandler);`
6. After `express.json()` is registered, mount the authenticated API:
   `app.use("/api/payments", paymentRouter);`
7. Configure `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` in the hosting secret manager.
8. In Stripe Dashboard, add webhook endpoint:
   `https://YOUR_API_HOST/api/stripe/webhook`
   Subscribe to:
   - `payment_intent.succeeded`
   - `payment_intent.payment_failed`
   - `payment_intent.canceled`
9. Keep test keys and test webhook secret until all tests pass.

## API

Create a top-up PaymentIntent:
`POST /api/payments/intents`
Headers:
- `Authorization: Bearer <EfikPay JWT>`
- `Idempotency-Key: <unique random key per intended payment>`

JSON:
`{"amount": 25.00, "currency": "GBP"}`

The response includes a Stripe `clientSecret`. Confirm the payment in the frontend using Stripe.js / Payment Element.
Never mark a top-up as successful in the browser. Only the verified Stripe webhook credits the wallet.

Get payment status:
`GET /api/payments/intents/:id`

## Important limitations before live launch

- GBP, USD and NGN are supported by this initial top-up implementation. EFIK is not a Stripe currency and must not be charged through Stripe.
- The integration is a wallet top-up foundation, not a complete regulated e-money, safeguarding, KYC/AML, dispute, refund, tax, or payout system.
- Confirm your Stripe account's eligibility, country, payment methods and settlement currencies in your Stripe Dashboard.
- Add frontend Stripe Elements, automated tests, rate limiting, admin controls, refund/reversal accounting, reconciliation, and operational monitoring before production.
- A failed/contested payment must not be treated as a final credit. Define and implement dispute and refund debit/reversal flows before accepting customers' funds.
