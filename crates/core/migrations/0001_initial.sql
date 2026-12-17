-- Hearth Finance Initial SQLCipher Schema (v0001)
-- Enforces PRAGMA foreign_keys = ON at connection open.

CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    applied_at TEXT NOT NULL
);

-- ============================================================================
-- Household & Auth
-- ============================================================================

CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS vault_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    salt BLOB NOT NULL,
    verifier_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS secrets (
    key TEXT PRIMARY KEY,
    nonce BLOB NOT NULL,
    ciphertext BLOB NOT NULL,
    updated_at TEXT NOT NULL
);

-- ============================================================================
-- Connections & Accounts
-- ============================================================================

CREATE TABLE IF NOT EXISTS connections (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    connector_kind TEXT NOT NULL CHECK (connector_kind IN ('simplefin', 'teller', 'plaid', 'manual', 'import')),
    display_name TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('healthy', 'needs_reauth', 'rate_limited', 'error', 'disconnected')),
    last_sync_at TEXT,
    last_error TEXT,
    cursor_json TEXT,
    config_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_connections_owner ON connections(owner_user_id);

CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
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
    current_balance_cents INTEGER NOT NULL DEFAULT 0,
    available_balance_cents INTEGER,
    is_manual INTEGER NOT NULL DEFAULT 0 CHECK (is_manual IN (0, 1)),
    is_hidden INTEGER NOT NULL DEFAULT 0 CHECK (is_hidden IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_accounts_owner_visibility ON accounts(owner_user_id, visibility);
CREATE INDEX IF NOT EXISTS idx_accounts_connection ON accounts(connection_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_conn_ext ON accounts(connection_id, external_id) WHERE external_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS account_balances (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    as_of_date TEXT NOT NULL,
    balance_cents INTEGER NOT NULL,
    source TEXT NOT NULL DEFAULT 'sync'
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_account_balances_acct_date ON account_balances(account_id, as_of_date);

-- ============================================================================
-- Categories, Tags & Transactions
-- ============================================================================

CREATE TABLE IF NOT EXISTS categories (
    id TEXT PRIMARY KEY,
    group_name TEXT NOT NULL,
    name TEXT NOT NULL UNIQUE,
    icon TEXT NOT NULL DEFAULT 'tag',
    color TEXT NOT NULL DEFAULT '#7b889e',
    is_income INTEGER NOT NULL DEFAULT 0 CHECK (is_income IN (0, 1)),
    is_transfer INTEGER NOT NULL DEFAULT 0 CHECK (is_transfer IN (0, 1)),
    is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0, 1)),
    sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS tags (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    color TEXT NOT NULL DEFAULT '#6cc0f5'
);

CREATE TABLE IF NOT EXISTS transactions (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    external_id TEXT,
    fingerprint TEXT NOT NULL,
    posted_date TEXT NOT NULL,
    authorized_date TEXT,
    amount_cents INTEGER NOT NULL,
    currency TEXT NOT NULL DEFAULT 'USD',
    raw_name TEXT NOT NULL,
    merchant_name TEXT NOT NULL,
    category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
    notes TEXT NOT NULL DEFAULT '',
    is_pending INTEGER NOT NULL DEFAULT 0 CHECK (is_pending IN (0, 1)),
    is_reviewed INTEGER NOT NULL DEFAULT 0 CHECK (is_reviewed IN (0, 1)),
    is_hidden INTEGER NOT NULL DEFAULT 0 CHECK (is_hidden IN (0, 1)),
    is_transfer INTEGER NOT NULL DEFAULT 0 CHECK (is_transfer IN (0, 1)),
    transfer_pair_id TEXT REFERENCES transactions(id) ON DELETE SET NULL,
    parent_transaction_id TEXT REFERENCES transactions(id) ON DELETE CASCADE,
    ai_confidence REAL,
    ai_provider_id TEXT,
    ai_suggested_category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
    user_locked_category INTEGER NOT NULL DEFAULT 0 CHECK (user_locked_category IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_transactions_account_date ON transactions(account_id, posted_date DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_posted_date ON transactions(posted_date DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_category ON transactions(category_id);
CREATE INDEX IF NOT EXISTS idx_transactions_reviewed ON transactions(is_reviewed);
CREATE INDEX IF NOT EXISTS idx_transactions_fingerprint ON transactions(fingerprint);
CREATE INDEX IF NOT EXISTS idx_transactions_parent ON transactions(parent_transaction_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_acct_ext ON transactions(account_id, external_id) WHERE external_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS transaction_tags (
    transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (transaction_id, tag_id)
);

-- FTS5 full-text search index over merchant_name, raw_name, and notes
CREATE VIRTUAL TABLE IF NOT EXISTS transactions_fts USING fts5(
    merchant_name,
    raw_name,
    notes,
    content='transactions',
    content_rowid='rowid'
);

CREATE TRIGGER IF NOT EXISTS transactions_ai AFTER INSERT ON transactions BEGIN
    INSERT INTO transactions_fts(rowid, merchant_name, raw_name, notes)
    VALUES (new.rowid, new.merchant_name, new.raw_name, new.notes);
END;

CREATE TRIGGER IF NOT EXISTS transactions_ad AFTER DELETE ON transactions BEGIN
    INSERT INTO transactions_fts(transactions_fts, rowid, merchant_name, raw_name, notes)
    VALUES ('delete', old.rowid, old.merchant_name, old.raw_name, old.notes);
END;

CREATE TRIGGER IF NOT EXISTS transactions_au AFTER UPDATE ON transactions BEGIN
    INSERT INTO transactions_fts(transactions_fts, rowid, merchant_name, raw_name, notes)
    VALUES ('delete', old.rowid, old.merchant_name, old.raw_name, old.notes);
    INSERT INTO transactions_fts(rowid, merchant_name, raw_name, notes)
    VALUES (new.rowid, new.merchant_name, new.raw_name, new.notes);
END;

-- ============================================================================
-- Rules, Spend Pulse Baselines, Recurring & Saved Reports
-- ============================================================================

CREATE TABLE IF NOT EXISTS rules (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 100,
    is_enabled INTEGER NOT NULL DEFAULT 1 CHECK (is_enabled IN (0, 1)),
    conditions_json TEXT NOT NULL,
    actions_json TEXT NOT NULL,
    stop_processing INTEGER NOT NULL DEFAULT 1 CHECK (stop_processing IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rules_priority ON rules(priority ASC);

CREATE TABLE IF NOT EXISTS category_baselines (
    category_id TEXT PRIMARY KEY REFERENCES categories(id) ON DELETE CASCADE,
    default_baseline_window TEXT NOT NULL DEFAULT 'avg_6m'
        CHECK (default_baseline_window IN ('last_month', 'avg_3m', 'avg_6m', 'same_month_last_year')),
    optional_soft_cap_cents INTEGER,
    excluded_from_pulse INTEGER NOT NULL DEFAULT 0 CHECK (excluded_from_pulse IN (0, 1))
);

CREATE TABLE IF NOT EXISTS recurring_series (
    id TEXT PRIMARY KEY,
    merchant_name TEXT NOT NULL,
    category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
    account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
    cadence TEXT NOT NULL CHECK (cadence IN ('weekly', 'biweekly', 'monthly', 'quarterly', 'annual')),
    expected_amount_cents INTEGER NOT NULL,
    last_amount_cents INTEGER NOT NULL,
    next_expected_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'canceled', 'price_hike')),
    price_change_pct REAL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_recurring_next_date ON recurring_series(next_expected_date ASC);

CREATE TABLE IF NOT EXISTS saved_reports (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    report_type TEXT NOT NULL,
    query_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- ============================================================================
-- Undo Log & Outbound Network Audit Log ("What Left My Server")
-- ============================================================================

CREATE TABLE IF NOT EXISTS op_log (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    op_kind TEXT NOT NULL,
    before_json TEXT,
    after_json TEXT,
    undone_at TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_op_log_user_created ON op_log(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS network_log (
    id TEXT PRIMARY KEY,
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
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_network_log_created ON network_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_network_log_scope ON network_log(privacy_scope);
