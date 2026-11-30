CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    email TEXT UNIQUE NOT NULL,
    phone TEXT UNIQUE NOT NULL,

    password_hash TEXT NOT NULL,

    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,

    kyc_status TEXT NOT NULL DEFAULT 'pending',

    status TEXT NOT NULL DEFAULT 'active',

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE wallets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id UUID NOT NULL
        REFERENCES users(id)
        ON DELETE CASCADE,

    currency TEXT NOT NULL,

    balance NUMERIC(30, 8) NOT NULL DEFAULT 0,

    available_balance NUMERIC(30, 8) NOT NULL DEFAULT 0,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE(user_id, currency)
);

CREATE TABLE ledger_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id UUID NOT NULL
        REFERENCES users(id),

    wallet_id UUID NOT NULL
        REFERENCES wallets(id),

    entry_type TEXT NOT NULL,

    direction TEXT NOT NULL,

    amount NUMERIC(30, 8) NOT NULL,

    currency TEXT NOT NULL,

    reference TEXT UNIQUE NOT NULL,

    status TEXT NOT NULL DEFAULT 'posted',

    metadata JSONB NOT NULL DEFAULT '{}',

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE transfers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    sender_user_id UUID NOT NULL
        REFERENCES users(id),

    receiver_user_id UUID NOT NULL
        REFERENCES users(id),

    amount NUMERIC(30, 8) NOT NULL,

    currency TEXT NOT NULL,

    reference TEXT UNIQUE NOT NULL,

    status TEXT NOT NULL DEFAULT 'completed',

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE security_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id UUID REFERENCES users(id),

    event_type TEXT NOT NULL,

    ip_address TEXT,

    metadata JSONB NOT NULL DEFAULT '{}',

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ledger_user_idx
ON ledger_entries(user_id, created_at DESC);

CREATE INDEX transfers_sender_idx
ON transfers(sender_user_id, created_at DESC);

CREATE INDEX transfers_receiver_idx
ON transfers(receiver_user_id, created_at DESC);
