-- EfikPay Stripe payment records and webhook replay protection.
-- Apply once to the existing PostgreSQL database before enabling Stripe routes.

CREATE TABLE IF NOT EXISTS payment_intents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id),
    stripe_payment_intent_id TEXT NOT NULL UNIQUE,
    idempotency_key TEXT NOT NULL,
    amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
    currency TEXT NOT NULL CHECK (currency IN ('gbp', 'usd', 'ngn')),
    wallet_currency TEXT NOT NULL CHECK (wallet_currency IN ('GBP', 'USD', 'NGN')),
    status TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(user_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS payment_intents_user_created_idx
ON payment_intents(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS stripe_webhook_events (
    stripe_event_id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
