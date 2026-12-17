-- Hearth Money Cloud — Phase 2 Managed Cloud Vault Schema with FORCE RLS (v0002)
--
-- IMPORTANT: Connect the runtime application server with a NOSUPERUSER, NOBYPASSRLS
-- PostgreSQL role (e.g. `hearth_app`) and execute inside every tenant transaction:
--   SELECT set_config('app.current_household_id', $1, true);
-- Superusers and BYPASSRLS roles bypass Row-Level Security even with FORCE enabled.

CREATE TABLE IF NOT EXISTS tenant_secrets (
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    nonce BYTEA NOT NULL,
    ciphertext BYTEA NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (household_id, key)
);

CREATE TABLE IF NOT EXISTS connections (
    id TEXT PRIMARY KEY,
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    connector_kind TEXT NOT NULL CHECK (connector_kind IN ('simplefin', 'teller', 'plaid', 'manual', 'import')),
    display_name TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('healthy', 'needs_reauth', 'rate_limited', 'error', 'disconnected')),
    last_sync_at TIMESTAMPTZ,
    last_error TEXT,
    cursor_json JSONB,
    config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_connections_hh ON connections(household_id, owner_user_id);

CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    connection_id TEXT REFERENCES connections(id) ON DELETE SET NULL,
    owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    visibility TEXT NOT NULL DEFAULT 'shared' CHECK (visibility IN ('shared', 'private')),
    external_id TEXT,
    name TEXT NOT NULL,
    mask TEXT,
    institution_name TEXT NOT NULL,
    account_type TEXT NOT NULL CHECK (account_type IN ('checking', 'savings', 'credit', 'investment', 'loan', 'mortgage', 'cash', 'other')),
    account_subtype TEXT,
    currency TEXT NOT NULL DEFAULT 'USD',
    current_balance_cents BIGINT NOT NULL DEFAULT 0,
    available_balance_cents BIGINT,
    is_manual BOOLEAN NOT NULL DEFAULT FALSE,
    is_hidden BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_accounts_hh_vis ON accounts(household_id, owner_user_id, visibility);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pg_accounts_conn_ext
    ON accounts(connection_id, external_id) WHERE external_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS account_balances (
    id TEXT PRIMARY KEY,
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    as_of_date DATE NOT NULL,
    balance_cents BIGINT NOT NULL,
    source TEXT NOT NULL DEFAULT 'sync',
    UNIQUE (account_id, as_of_date)
);

CREATE TABLE IF NOT EXISTS categories (
    id TEXT PRIMARY KEY,
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    group_name TEXT NOT NULL,
    name TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT 'tag',
    color TEXT NOT NULL DEFAULT '#7b889e',
    is_income BOOLEAN NOT NULL DEFAULT FALSE,
    is_transfer BOOLEAN NOT NULL DEFAULT FALSE,
    is_system BOOLEAN NOT NULL DEFAULT FALSE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    UNIQUE (household_id, name)
);

CREATE TABLE IF NOT EXISTS tags (
    id TEXT PRIMARY KEY,
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#6cc0f5',
    UNIQUE (household_id, name)
);

CREATE TABLE IF NOT EXISTS transactions (
    id TEXT PRIMARY KEY,
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    external_id TEXT,
    fingerprint TEXT NOT NULL,
    posted_date DATE NOT NULL,
    authorized_date DATE,
    amount_cents BIGINT NOT NULL,
    currency TEXT NOT NULL DEFAULT 'USD',
    raw_name TEXT NOT NULL,
    merchant_name TEXT NOT NULL,
    category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
    notes TEXT NOT NULL DEFAULT '',
    is_pending BOOLEAN NOT NULL DEFAULT FALSE,
    is_reviewed BOOLEAN NOT NULL DEFAULT FALSE,
    is_hidden BOOLEAN NOT NULL DEFAULT FALSE,
    is_transfer BOOLEAN NOT NULL DEFAULT FALSE,
    transfer_pair_id TEXT REFERENCES transactions(id) ON DELETE SET NULL,
    parent_transaction_id TEXT REFERENCES transactions(id) ON DELETE CASCADE,
    ai_confidence DOUBLE PRECISION,
    ai_provider_id TEXT,
    ai_suggested_category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
    ai_scores_json JSONB,
    ai_privacy_scope TEXT,
    ai_latency_ms INTEGER,
    user_locked_category BOOLEAN NOT NULL DEFAULT FALSE,
    search_vector TSVECTOR GENERATED ALWAYS AS (
        to_tsvector('english', coalesce(merchant_name, '') || ' ' || coalesce(raw_name, '') || ' ' || coalesce(notes, ''))
    ) STORED,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_tx_hh_date ON transactions(household_id, posted_date DESC);
CREATE INDEX IF NOT EXISTS idx_pg_tx_acct_date ON transactions(account_id, posted_date DESC);
CREATE INDEX IF NOT EXISTS idx_pg_tx_search ON transactions USING GIN(search_vector);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pg_tx_acct_ext
    ON transactions(account_id, external_id) WHERE external_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS transaction_tags (
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (transaction_id, tag_id)
);

CREATE TABLE IF NOT EXISTS rules (
    id TEXT PRIMARY KEY,
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 100,
    is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    conditions_json JSONB NOT NULL,
    actions_json JSONB NOT NULL,
    stop_processing BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_rules_hh_priority ON rules(household_id, priority ASC);

CREATE TABLE IF NOT EXISTS category_baselines (
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    category_id TEXT PRIMARY KEY REFERENCES categories(id) ON DELETE CASCADE,
    default_baseline_window TEXT NOT NULL DEFAULT 'avg_6m'
        CHECK (default_baseline_window IN ('last_month', 'avg_3m', 'avg_6m', 'same_month_last_year')),
    optional_soft_cap_cents BIGINT,
    excluded_from_pulse BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS recurring_series (
    id TEXT PRIMARY KEY,
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    merchant_name TEXT NOT NULL,
    category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
    account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
    cadence TEXT NOT NULL CHECK (cadence IN ('weekly', 'biweekly', 'monthly', 'quarterly', 'annual')),
    expected_amount_cents BIGINT NOT NULL,
    last_amount_cents BIGINT NOT NULL,
    next_expected_date DATE NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'canceled', 'price_hike')),
    price_change_pct DOUBLE PRECISION,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_recurring_hh_date ON recurring_series(household_id, next_expected_date ASC);

CREATE TABLE IF NOT EXISTS saved_reports (
    id TEXT PRIMARY KEY,
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    report_type TEXT NOT NULL,
    query_json JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS op_log (
    id TEXT PRIMARY KEY,
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    op_kind TEXT NOT NULL,
    before_json JSONB,
    after_json JSONB,
    undone_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_op_log_hh_user ON op_log(household_id, user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS network_log (
    id TEXT PRIMARY KEY,
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    purpose TEXT NOT NULL CHECK (purpose IN ('bank_sync', 'ai_decision', 'ai_insights', 'health_check')),
    provider_id TEXT NOT NULL,
    method TEXT NOT NULL,
    host TEXT NOT NULL,
    path TEXT NOT NULL,
    status_code INTEGER,
    bytes_sent INTEGER NOT NULL DEFAULT 0,
    bytes_received INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    privacy_scope TEXT NOT NULL CHECK (privacy_scope IN ('on_this_host', 'on_your_network', 'external_host', 'blocked')),
    error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_network_log_hh ON network_log(household_id, created_at DESC);

-- ============================================================================
-- Enforce Row-Level Security (RLS) on every tenant-owned financial table
-- ============================================================================

DO $$
DECLARE
    tbl TEXT;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'tenant_secrets',
        'connections',
        'accounts',
        'account_balances',
        'categories',
        'tags',
        'transactions',
        'transaction_tags',
        'rules',
        'category_baselines',
        'recurring_series',
        'saved_reports',
        'op_log',
        'network_log'
    ] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', tbl);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I;', tbl);
        EXECUTE format(
            'CREATE POLICY tenant_isolation ON %I USING (household_id = current_setting(''app.current_household_id'', true)) WITH CHECK (household_id = current_setting(''app.current_household_id'', true));',
            tbl
        );
    END LOOP;
END $$;
