-- Accounts and authentication. Secrets are never stored in plaintext.
CREATE TABLE drift_accounts (
    id UUID PRIMARY KEY,
    email TEXT NOT NULL,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'suspended', 'closed')),
    email_verified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT drift_accounts_email_normalized CHECK (email = lower(email)),
    CONSTRAINT drift_accounts_email_length CHECK (char_length(email) BETWEEN 3 AND 254),
    CONSTRAINT drift_accounts_display_name_length CHECK (char_length(display_name) BETWEEN 1 AND 80)
);

CREATE UNIQUE INDEX drift_accounts_email_unique ON drift_accounts (email);

CREATE TABLE drift_sessions (
    id UUID PRIMARY KEY,
    account_id UUID NOT NULL REFERENCES drift_accounts(id) ON DELETE CASCADE,
    token_hash BYTEA NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMPTZ NOT NULL,
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    revoked_at TIMESTAMPTZ,
    CONSTRAINT drift_sessions_token_hash_length CHECK (octet_length(token_hash) = 32),
    CONSTRAINT drift_sessions_expiry_after_creation CHECK (expires_at > created_at)
);

CREATE INDEX drift_sessions_account_active
    ON drift_sessions (account_id, expires_at)
    WHERE revoked_at IS NULL;

CREATE TABLE drift_identity_audit_events (
    id UUID PRIMARY KEY,
    account_id UUID REFERENCES drift_accounts(id) ON DELETE SET NULL,
    session_id UUID REFERENCES drift_sessions(id) ON DELETE SET NULL,
    action TEXT NOT NULL
        CHECK (action IN (
            'account.created',
            'auth.session.created',
            'auth.session.revoked',
            'auth.password.changed'
        )),
    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX drift_identity_audit_account_created
    ON drift_identity_audit_events (account_id, created_at DESC);
