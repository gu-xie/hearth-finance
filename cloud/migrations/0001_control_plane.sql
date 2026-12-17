-- Hearth Money Cloud — Control Plane PostgreSQL Schema (v0001)
-- Phase 1 stores zero financial transactions or bank credentials; all ledgers
-- reside in each household's paired Mac/Windows Privacy Vault (SQLCipher).

CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- Users & Households (Tenants)
-- ============================================================================

CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    google_sub TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL UNIQUE CHECK (email = LOWER(email)),
    display_name TEXT NOT NULL,
    avatar_url TEXT,
    platform_role TEXT NOT NULL DEFAULT 'user'
        CHECK (platform_role IN ('superadmin', 'user')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_login_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS households (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    storage_mode TEXT NOT NULL DEFAULT 'privacy_vault'
        CHECK (storage_mode IN ('privacy_vault', 'cloud_vault')),
    plan_code TEXT NOT NULL DEFAULT 'beta_trial'
        CHECK (plan_code IN ('beta_trial', 'founding_member', 'comped', 'pro_managed_sync')),
    subscription_status TEXT NOT NULL DEFAULT 'trialing'
        CHECK (subscription_status IN ('trialing', 'active', 'past_due', 'canceled', 'comped')),
    trial_ends_at TIMESTAMPTZ,
    stripe_customer_id TEXT UNIQUE,
    stripe_subscription_id TEXT UNIQUE,
    max_members INTEGER NOT NULL DEFAULT 4 CHECK (max_members BETWEEN 1 AND 20),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS household_members (
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (household_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_household_members_user ON household_members(user_id);

-- ============================================================================
-- Invite-Only Whitelist, Household Partner Invites & Waitlist
-- ============================================================================

CREATE TABLE IF NOT EXISTS platform_invites (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE CHECK (email = LOWER(email)),
    invited_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    trial_days INTEGER NOT NULL DEFAULT 14 CHECK (trial_days BETWEEN 1 AND 3650),
    comped BOOLEAN NOT NULL DEFAULT FALSE,
    note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'accepted', 'revoked')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    accepted_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_platform_invites_status ON platform_invites(status);

CREATE TABLE IF NOT EXISTS household_invites (
    id TEXT PRIMARY KEY,
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    email TEXT NOT NULL CHECK (email = LOWER(email)),
    role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
    invited_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'accepted', 'revoked')),
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_household_invites_email ON household_invites(email, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_household_invites_pending_unique
    ON household_invites(household_id, email)
    WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS waitlist_requests (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE CHECK (email = LOWER(email)),
    name TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'dismissed')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    reviewed_at TIMESTAMPTZ,
    reviewed_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_waitlist_status ON waitlist_requests(status, created_at DESC);

-- ============================================================================
-- Sessions
-- ============================================================================

CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    active_household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

-- ============================================================================
-- Privacy Vault Registry & Browser Device Pairing
-- ============================================================================

CREATE TABLE IF NOT EXISTS vaults (
    id TEXT PRIMARY KEY,
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    device_name TEXT NOT NULL,
    os TEXT NOT NULL CHECK (os IN ('macos', 'windows', 'linux')),
    app_version TEXT NOT NULL DEFAULT '',
    token_hash TEXT NOT NULL UNIQUE,
    is_primary BOOLEAN NOT NULL DEFAULT TRUE,
    last_seen_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_vaults_household ON vaults(household_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_vaults_primary_active
    ON vaults(household_id)
    WHERE is_primary = TRUE AND revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS vault_pairing_codes (
    id TEXT PRIMARY KEY,
    code_hash TEXT NOT NULL UNIQUE,
    device_name TEXT NOT NULL,
    os TEXT NOT NULL CHECK (os IN ('macos', 'windows', 'linux')),
    app_version TEXT NOT NULL DEFAULT '',
    temp_secret_hash TEXT NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    claimed_household_id TEXT REFERENCES households(id) ON DELETE CASCADE,
    claimed_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    issued_vault_id TEXT REFERENCES vaults(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_vault_pairing_expires ON vault_pairing_codes(expires_at);

-- ============================================================================
-- Managed AI Monthly Quota Ledger
-- ============================================================================

CREATE TABLE IF NOT EXISTS ai_usage_monthly (
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    year_month TEXT NOT NULL CHECK (year_month ~ '^[0-9]{4}-[0-9]{2}$'),
    decision_calls INTEGER NOT NULL DEFAULT 0 CHECK (decision_calls >= 0),
    insights_calls INTEGER NOT NULL DEFAULT 0 CHECK (insights_calls >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (household_id, year_month)
);
