//! Deterministic 12-month household seed generator (`HEARTH_DEMO_MODE=1`).
//!
//! Seeds `Alex & Sam` (admin + member), 6 shared/private accounts, ~600 transactions
//! (including pending charges, linked transfer pairs, splits, 12 unreviewed triage items,
//! recurring bills with a price hike, and Spend Pulse variance drivers), rules,
//! 12 months of balance history, and sample `network_log` entries.

use crate::types::{
    AccountType, AccountVisibility, ConnectionStatus, ConnectorKind, NetworkPurpose, PrivacyScope,
    RecurringCadence, RecurringStatus, RuleActions, RuleConditions, RuleDirection, UserRole,
};
use argon2::password_hash::{PasswordHasher, SaltString};
use argon2::{Algorithm, Argon2, Params, Version};
use chrono::{Datelike, Duration, NaiveDate};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use thiserror::Error;

pub const DEMO_DEFAULT_PASSWORD: &str = "hearth-demo";
pub const DEMO_ALEX_ID: &str = "user-alex";
pub const DEMO_SAM_ID: &str = "user-sam";

#[derive(Debug, Error)]
pub enum DemoError {
    #[error("database error while seeding demo data: {0}")]
    Database(#[from] rusqlite::Error),
    #[error("serialization error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("password hashing error: {0}")]
    PasswordHash(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DemoSeedSummary {
    pub users: usize,
    pub connections: usize,
    pub accounts: usize,
    pub categories: usize,
    pub tags: usize,
    pub transactions: usize,
    pub unreviewed_transactions: usize,
    pub pending_transactions: usize,
    pub rules: usize,
    pub recurring_series: usize,
    pub balance_snapshots: usize,
    pub network_logs: usize,
}

/// Minimal deterministic PRNG (XorShift64) so demo seeds are 100% reproducible.
struct DetRng(u64);

impl DetRng {
    fn new(seed: u64) -> Self {
        Self(seed)
    }

    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }

    fn range_i64(&mut self, min: i64, max: i64) -> i64 {
        if max <= min {
            return min;
        }
        let span = (max - min + 1) as u64;
        min + (self.next_u64() % span) as i64
    }

    fn pick<'a, T>(&mut self, slice: &'a [T]) -> &'a T {
        let idx = (self.next_u64() as usize) % slice.len();
        &slice[idx]
    }
}

fn demo_fingerprint(account_id: &str, date: &str, amount_cents: i64, merchant: &str, seq: usize) -> String {
    let mut hasher = Sha256::new();
    hasher.update(format!("{account_id}|{date}|{amount_cents}|{merchant}|{seq}"));
    hex::encode(&hasher.finalize()[..12])
}

fn demo_password_hash() -> Result<String, DemoError> {
    let params = Params::new(4096, 1, 1, None)
        .map_err(|e| DemoError::PasswordHash(e.to_string()))?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let salt = SaltString::encode_b64(b"hearthdemosalt01")
        .map_err(|e| DemoError::PasswordHash(e.to_string()))?;
    let hash = argon2
        .hash_password(DEMO_DEFAULT_PASSWORD.as_bytes(), &salt)
        .map_err(|e| DemoError::PasswordHash(e.to_string()))?;
    Ok(hash.to_string())
}

fn month_start_offset(as_of: NaiveDate, months_back: i32) -> NaiveDate {
    let total_months = as_of.year() * 12 + (as_of.month0() as i32) - months_back;
    let year = total_months.div_euclid(12);
    let month = (total_months.rem_euclid(12) + 1) as u32;
    NaiveDate::from_ymd_opt(year, month, 1).expect("valid first of month")
}

fn clamp_day(year: i32, month: u32, day: u32) -> NaiveDate {
    let mut d = day.min(28);
    if day > 28 {
        for cand in (28..=day).rev() {
            if let Some(date) = NaiveDate::from_ymd_opt(year, month, cand) {
                return date;
            }
        }
    } else if let Some(date) = NaiveDate::from_ymd_opt(year, month, d) {
        return date;
    }
    d = 28;
    NaiveDate::from_ymd_opt(year, month, d).expect("valid clamped date")
}

/// Seeds the database with deterministic 12-month demo data anchored at `2026-12-17`.
pub fn seed_demo_data(conn: &Connection) -> Result<DemoSeedSummary, DemoError> {
    let as_of = NaiveDate::from_ymd_opt(2026, 12, 17).expect("valid demo reference date");
    seed_demo_data_as_of(conn, as_of)
}

/// Seeds the database with deterministic 12-month demo data anchored at `as_of`.
pub fn seed_demo_data_as_of(
    conn: &Connection,
    as_of: NaiveDate,
) -> Result<DemoSeedSummary, DemoError> {
    let mut rng = DetRng::new(0x4845_4152_5448_2026);
    let ts = format!("{}T12:00:00Z", as_of.format("%Y-%m-%d"));
    let pw_hash = demo_password_hash()?;

    // 1. Household Users
    let users = [
        (DEMO_ALEX_ID, "alex@hearth.local", "Alex", UserRole::Admin),
        (DEMO_SAM_ID, "sam@hearth.local", "Sam", UserRole::Member),
    ];
    for (id, email, name, role) in users {
        conn.execute(
            "INSERT OR IGNORE INTO users (id, email, display_name, role, password_hash, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![id, email, name, role.as_str(), pw_hash, ts, ts],
        )?;
    }

    // 2. Connections
    let connections = [
        (
            "conn-simplefin",
            DEMO_ALEX_ID,
            ConnectorKind::Simplefin,
            "SimpleFIN Bridge (Chase & Ally)",
            ConnectionStatus::Healthy,
            Some(ts.as_str()),
            None::<&str>,
        ),
        (
            "conn-teller",
            DEMO_ALEX_ID,
            ConnectorKind::Teller,
            "Teller BYO (Amex Personal)",
            ConnectionStatus::Healthy,
            Some(ts.as_str()),
            None::<&str>,
        ),
        (
            "conn-plaid",
            DEMO_SAM_ID,
            ConnectorKind::Plaid,
            "Plaid BYO (Vanguard & Mortgage)",
            ConnectionStatus::NeedsReauth,
            Some("2026-12-10T08:30:00Z"),
            Some("ITEM_LOGIN_REQUIRED: Please re-authenticate with Vanguard"),
        ),
    ];
    for (id, owner, kind, name, status, last_sync, last_err) in connections {
        conn.execute(
            "INSERT OR IGNORE INTO connections (
                id, owner_user_id, connector_kind, display_name, status,
                last_sync_at, last_error, cursor_json, config_json, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, '{}', ?8, ?8)",
            rusqlite::params![
                id,
                owner,
                kind.as_str(),
                name,
                status.as_str(),
                last_sync,
                last_err,
                ts,
            ],
        )?;
    }

    // 3. Accounts (5 shared + 1 private to Alex)
    let accounts = [
        (
            "acct-checking",
            Some("conn-simplefin"),
            DEMO_ALEX_ID,
            AccountVisibility::Shared,
            "Joint Checking",
            "4821",
            "Chase",
            AccountType::Checking,
            1_425_000_i64,
        ),
        (
            "acct-sapphire",
            Some("conn-simplefin"),
            DEMO_ALEX_ID,
            AccountVisibility::Shared,
            "Joint Sapphire Card",
            "9012",
            "Chase",
            AccountType::Credit,
            -284_500_i64,
        ),
        (
            "acct-savings",
            Some("conn-simplefin"),
            DEMO_SAM_ID,
            AccountVisibility::Shared,
            "High-Yield Savings",
            "3304",
            "Ally Bank",
            AccountType::Savings,
            4_850_000_i64,
        ),
        (
            "acct-mortgage",
            Some("conn-plaid"),
            DEMO_ALEX_ID,
            AccountVisibility::Shared,
            "Home Mortgage",
            "7710",
            "Better Mortgage",
            AccountType::Mortgage,
            -38_200_000_i64,
        ),
        (
            "acct-alex-private",
            Some("conn-teller"),
            DEMO_ALEX_ID,
            AccountVisibility::Private,
            "Alex Personal Card",
            "1008",
            "American Express",
            AccountType::Credit,
            -64_200_i64,
        ),
        (
            "acct-brokerage",
            Some("conn-plaid"),
            DEMO_SAM_ID,
            AccountVisibility::Shared,
            "Joint Brokerage",
            "5519",
            "Vanguard",
            AccountType::Investment,
            14_600_000_i64,
        ),
    ];
    for (id, conn_id, owner, vis, name, mask, inst, acct_type, bal) in accounts {
        conn.execute(
            "INSERT OR IGNORE INTO accounts (
                id, connection_id, owner_user_id, visibility, external_id, name, mask,
                institution_name, account_type, account_subtype, currency,
                current_balance_cents, available_balance_cents, is_manual, is_hidden,
                created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL, 'USD', ?10, ?10, 0, 0, ?11, ?11)",
            rusqlite::params![
                id,
                conn_id,
                owner,
                vis.as_str(),
                format!("ext-{id}"),
                name,
                mask,
                inst,
                acct_type.as_str(),
                bal,
                ts,
            ],
        )?;
    }

    // 4. Categories
    let categories = [
        ("cat-paycheck", "Income", "Paycheck", "briefcase", "#4ade9a", true, false, 1),
        ("cat-interest", "Income", "Interest & Dividends", "trending-up", "#34d399", true, false, 2),
        ("cat-mortgage", "Housing", "Mortgage", "home", "#7b889e", false, false, 10),
        ("cat-utilities", "Housing", "Utilities", "zap", "#9aa2b0", false, false, 11),
        ("cat-internet", "Housing", "Internet & Phone", "wifi", "#6cc0f5", false, false, 12),
        ("cat-groceries", "Food & Drink", "Groceries", "shopping-cart", "#4ade9a", false, false, 20),
        ("cat-dining", "Food & Drink", "Dining & Restaurants", "utensils", "#f0b44c", false, false, 21),
        ("cat-coffee", "Food & Drink", "Coffee & Cafes", "coffee", "#f0b44c", false, false, 22),
        ("cat-transit", "Transportation", "Gas & Transit", "car", "#6cc0f5", false, false, 30),
        ("cat-subscriptions", "Subscriptions", "Subscriptions", "repeat", "#f98a98", false, false, 40),
        ("cat-shopping", "Shopping", "Shopping", "shopping-bag", "#7b889e", false, false, 50),
        ("cat-household", "Shopping", "Home & Household", "package", "#9aa2b0", false, false, 51),
        ("cat-health", "Health", "Health & Pharmacy", "heart", "#4ade9a", false, false, 60),
        ("cat-fitness", "Health", "Fitness", "activity", "#6cc0f5", false, false, 61),
        ("cat-travel", "Travel", "Travel", "plane", "#6cc0f5", false, false, 70),
        ("cat-personal", "Personal", "Personal Care", "user", "#9aa2b0", false, false, 80),
        ("cat-transfer", "Transfers", "Internal Transfer", "arrow-left-right", "#6a7280", false, true, 90),
        ("cat-cc-payment", "Transfers", "Credit Card Payment", "credit-card", "#6a7280", false, true, 91),
    ];
    for (id, group, name, icon, color, is_inc, is_xfer, order) in categories {
        conn.execute(
            "INSERT OR IGNORE INTO categories (
                id, group_name, name, icon, color, is_income, is_transfer, is_system, sort_order
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1, ?8)",
            rusqlite::params![id, group, name, icon, color, is_inc as i32, is_xfer as i32, order],
        )?;
    }

    // 5. Tags
    let tags = [
        ("tag-tax", "Tax Deductible", "#4ade9a"),
        ("tag-reimbursable", "Reimbursable", "#6cc0f5"),
        ("tag-vacation", "Vacation", "#f0b44c"),
        ("tag-split", "Shared Split", "#9aa2b0"),
    ];
    for (id, name, color) in tags {
        conn.execute(
            "INSERT OR IGNORE INTO tags (id, name, color) VALUES (?1, ?2, ?3)",
            rusqlite::params![id, name, color],
        )?;
    }

    // 6. 12 Months of Transactions
    let mut tx_seq: usize = 0;
    let mut insert_tx = |account_id: &str,
                         date: NaiveDate,
                         amount_cents: i64,
                         raw_name: &str,
                         merchant_name: &str,
                         category_id: Option<&str>,
                         notes: &str,
                         is_pending: bool,
                         is_reviewed: bool,
                         is_transfer: bool,
                         transfer_pair_id: Option<&str>,
                         parent_id: Option<&str>,
                         ai_conf: Option<f64>,
                         ai_provider: Option<&str>,
                         ai_suggested: Option<&str>|
     -> Result<String, DemoError> {
        tx_seq += 1;
        let id = format!("tx-demo-{tx_seq:04}");
        let date_str = date.format("%Y-%m-%d").to_string();
        let fp = demo_fingerprint(account_id, &date_str, amount_cents, merchant_name, tx_seq);
        let created = format!("{date_str}T14:00:00Z");
        conn.execute(
            "INSERT INTO transactions (
                id, account_id, external_id, fingerprint, posted_date, authorized_date,
                amount_cents, currency, raw_name, merchant_name, category_id, notes,
                is_pending, is_reviewed, is_hidden, is_transfer, transfer_pair_id,
                parent_transaction_id, ai_confidence, ai_provider_id, ai_suggested_category_id,
                user_locked_category, created_at, updated_at
             ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?5, ?6, 'USD', ?7, ?8, ?9, ?10,
                ?11, ?12, 0, ?13, ?14, ?15, ?16, ?17, ?18, 0, ?19, ?19
             )",
            rusqlite::params![
                id,
                account_id,
                format!("ext-tx-{tx_seq:04}"),
                fp,
                date_str,
                amount_cents,
                raw_name,
                merchant_name,
                category_id,
                notes,
                is_pending as i32,
                is_reviewed as i32,
                is_transfer as i32,
                transfer_pair_id,
                parent_id,
                ai_conf,
                ai_provider,
                ai_suggested,
                created,
            ],
        )?;
        Ok(id)
    };

    let grocery_merchants = [
        ("WHOLEFDS MKT #1024", "Whole Foods Market"),
        ("TRADER JOE S #084", "Trader Joe's"),
        ("COSTCO WHSE #0412", "Costco"),
    ];
    let dining_merchants = [
        ("SQ *SWEETGREEN SF", "Sweetgreen"),
        ("TST* OSTERIA BELLA", "Osteria Bella"),
        ("SQ *MARUFUKU RAMEN", "Marufuku Ramen"),
        ("TST* TARTINE BAKERY", "Tartine Bakery"),
        ("CHIPOTLE ONLINE", "Chipotle"),
    ];
    let coffee_merchants = [
        ("SQ *BLUE BOTTLE COFFEE", "Blue Bottle Coffee"),
        ("SQ *SIGHTGLASS COFFEE", "Sightglass Coffee"),
    ];
    let transit_merchants = [
        ("SHELL OIL 57442", "Shell"),
        ("CLIPPER TRANSIT", "Clipper Transit"),
        ("UBER *TRIP", "Uber"),
    ];
    let shopping_merchants = [
        ("AMZN MKTP US*2K9", "Amazon"),
        ("TARGET 0002765", "Target"),
        ("REI #0012", "REI"),
        ("THE HOME DEPOT #0614", "Home Depot"),
    ];
    let health_merchants = [
        ("CVS/PHARMACY #0412", "CVS Pharmacy"),
        ("ONE MEDICAL GROUP", "One Medical"),
    ];
    let private_merchants = [
        ("STEAM GAMES", "Steam"),
        ("APPLE.COM/BILL", "Apple Store"),
        ("POWELLS BOOKS", "Powell's Books"),
    ];

    for months_back in (0..12).rev() {
        let m_start = month_start_offset(as_of, months_back);
        let y = m_start.year();
        let m = m_start.month();
        let is_current_month = months_back == 0;
        let max_day = if is_current_month {
            as_of.day().saturating_sub(1).max(1)
        } else {
            28
        };

        let capped_date = |day: u32| -> Option<NaiveDate> {
            if is_current_month && day > max_day {
                None
            } else {
                Some(clamp_day(y, m, day))
            }
        };

        // Paychecks (1st & 15th)
        for day in [1_u32, 15_u32] {
            if let Some(d) = capped_date(day) {
                insert_tx(
                    "acct-checking",
                    d,
                    415_000,
                    "DIRECT DEP ACME CORP ALEX",
                    "Acme Corp Payroll (Alex)",
                    Some("cat-paycheck"),
                    "",
                    false,
                    true,
                    false,
                    None,
                    None,
                    None,
                    None,
                    None,
                )?;
                insert_tx(
                    "acct-checking",
                    d,
                    365_000,
                    "DIRECT DEP NORTHSTAR LABS SAM",
                    "Northstar Labs Payroll (Sam)",
                    Some("cat-paycheck"),
                    "",
                    false,
                    true,
                    false,
                    None,
                    None,
                    None,
                    None,
                    None,
                )?;
            }
        }

        // Fixed monthly bills
        if let Some(d) = capped_date(2) {
            insert_tx(
                "acct-checking",
                d,
                -248_000,
                "BETTER MORTGAGE ACH PMT",
                "Better Mortgage",
                Some("cat-mortgage"),
                "Monthly principal & interest",
                false,
                true,
                false,
                None,
                None,
                None,
                None,
                None,
            )?;
        }
        if let Some(d) = capped_date(5) {
            let elec = -rng.range_i64(13_500, 19_800);
            insert_tx(
                "acct-checking",
                d,
                elec,
                "PG&E ELECTRIC AUTOPAY",
                "PG&E Utilities",
                Some("cat-utilities"),
                "",
                false,
                true,
                false,
                None,
                None,
                None,
                None,
                None,
            )?;
        }
        if let Some(d) = capped_date(7) {
            insert_tx(
                "acct-sapphire",
                d,
                -7_500,
                "SONIC FIBER INTERNET",
                "Sonic Fiber",
                Some("cat-internet"),
                "",
                false,
                true,
                false,
                None,
                None,
                None,
                None,
                None,
            )?;
        }
        if let Some(d) = capped_date(9) {
            // StreamFlix price hike from $15.99 to $22.99 in the most recent 2 months!
            let stream_amt = if months_back <= 1 { -2_299 } else { -1_599 };
            insert_tx(
                "acct-sapphire",
                d,
                stream_amt,
                "STREAMFLIX.COM *SUB",
                "StreamFlix",
                Some("cat-subscriptions"),
                if months_back <= 1 { "Price increased from $15.99" } else { "" },
                false,
                true,
                false,
                None,
                None,
                None,
                None,
                None,
            )?;
        }
        if let Some(d) = capped_date(11) {
            insert_tx(
                "acct-sapphire",
                d,
                -1_099,
                "CLOUDMUSIC FAMILY PLAN",
                "CloudMusic",
                Some("cat-subscriptions"),
                "",
                false,
                true,
                false,
                None,
                None,
                None,
                None,
                None,
            )?;
        }
        if let Some(d) = capped_date(12) {
            insert_tx(
                "acct-sapphire",
                d,
                -5_900,
                "MOVEMENT CLIMBING GYM",
                "Movement Gym",
                Some("cat-fitness"),
                "",
                false,
                true,
                false,
                None,
                None,
                None,
                None,
                None,
            )?;
        }

        // Groceries (8/mo, scaled for current month)
        let grocery_count = if is_current_month { 5 } else { 8 };
        for i in 0..grocery_count {
            let day = ((i * 3 + 2) as u32).min(max_day);
            let d = clamp_day(y, m, day);
            let (raw, merch) = *rng.pick(&grocery_merchants);
            let amt = -rng.range_i64(4_800, 14_500);
            insert_tx(
                "acct-sapphire",
                d,
                amt,
                raw,
                merch,
                Some("cat-groceries"),
                "",
                false,
                true,
                false,
                None,
                None,
                None,
                None,
                None,
            )?;
        }

        // Dining (7/mo normally; +6 extra in current month to create a clear Spend Pulse spike!)
        let dining_count = if is_current_month { 11 } else { 7 };
        for i in 0..dining_count {
            let day = ((i + 1) as u32 * max_day / dining_count.max(1) as u32).max(1).min(max_day);
            let d = clamp_day(y, m, day);
            let (raw, merch) = if is_current_month && i >= 6 {
                ("TST* OSTERIA BELLA", "Osteria Bella")
            } else {
                *rng.pick(&dining_merchants)
            };
            let amt = if is_current_month && i >= 6 {
                -rng.range_i64(7_500, 12_800)
            } else {
                -rng.range_i64(1_800, 6_800)
            };
            insert_tx(
                "acct-sapphire",
                d,
                amt,
                raw,
                merch,
                Some("cat-dining"),
                "",
                false,
                true,
                false,
                None,
                None,
                None,
                None,
                None,
            )?;
        }

        // Coffee (4/mo)
        let coffee_count = if is_current_month { 3 } else { 4 };
        for i in 0..coffee_count {
            let day = ((i * 4 + 2) as u32).min(max_day);
            let d = clamp_day(y, m, day);
            let (raw, merch) = *rng.pick(&coffee_merchants);
            let amt = -rng.range_i64(550, 1_150);
            insert_tx(
                "acct-sapphire",
                d,
                amt,
                raw,
                merch,
                Some("cat-coffee"),
                "",
                false,
                true,
                false,
                None,
                None,
                None,
                None,
                None,
            )?;
        }

        // Gas & Transit (4/mo)
        let transit_count = if is_current_month { 2 } else { 4 };
        for i in 0..transit_count {
            let day = ((i * 5 + 3) as u32).min(max_day);
            let d = clamp_day(y, m, day);
            let (raw, merch) = *rng.pick(&transit_merchants);
            let amt = -rng.range_i64(1_800, 6_400);
            insert_tx(
                "acct-sapphire",
                d,
                amt,
                raw,
                merch,
                Some("cat-transit"),
                "",
                false,
                true,
                false,
                None,
                None,
                None,
                None,
                None,
            )?;
        }

        // Shopping (5/mo)
        let shopping_count = if is_current_month { 3 } else { 5 };
        for i in 0..shopping_count {
            let day = ((i * 4 + 4) as u32).min(max_day);
            let d = clamp_day(y, m, day);
            let (raw, merch) = *rng.pick(&shopping_merchants);
            let amt = -rng.range_i64(2_200, 11_500);
            insert_tx(
                "acct-sapphire",
                d,
                amt,
                raw,
                merch,
                Some("cat-shopping"),
                "",
                false,
                true,
                false,
                None,
                None,
                None,
                None,
                None,
            )?;
        }

        // Health (2/mo)
        let health_count = if is_current_month { 1 } else { 2 };
        for i in 0..health_count {
            let day = ((i * 9 + 6) as u32).min(max_day);
            let d = clamp_day(y, m, day);
            let (raw, merch) = *rng.pick(&health_merchants);
            let amt = -rng.range_i64(1_600, 7_500);
            insert_tx(
                "acct-sapphire",
                d,
                amt,
                raw,
                merch,
                Some("cat-health"),
                "",
                false,
                true,
                false,
                None,
                None,
                None,
                None,
                None,
            )?;
        }

        // Alex Private Card (4/mo)
        let private_count = if is_current_month { 2 } else { 4 };
        for i in 0..private_count {
            let day = ((i * 5 + 3) as u32).min(max_day);
            let d = clamp_day(y, m, day);
            let (raw, merch) = *rng.pick(&private_merchants);
            let amt = -rng.range_i64(1_500, 8_900);
            insert_tx(
                "acct-alex-private",
                d,
                amt,
                raw,
                merch,
                Some("cat-personal"),
                "Private account expense",
                false,
                true,
                false,
                None,
                None,
                None,
                None,
                None,
            )?;
        }

        // Internal Transfer Pair 1: Checking -> High-Yield Savings (16th)
        if let Some(d) = capped_date(16) {
            let out_id = insert_tx(
                "acct-checking",
                d,
                -100_000,
                "ALLY BANK ONLINE TRANSFER",
                "Transfer to High-Yield Savings",
                Some("cat-transfer"),
                "",
                false,
                true,
                true,
                None,
                None,
                None,
                None,
                None,
            )?;
            let in_id = insert_tx(
                "acct-savings",
                d,
                100_000,
                "CHASE CHECKING TRANSFER IN",
                "Transfer from Joint Checking",
                Some("cat-transfer"),
                "",
                false,
                true,
                true,
                Some(&out_id),
                None,
                None,
                None,
                None,
            )?;
            conn.execute(
                "UPDATE transactions SET transfer_pair_id = ?1 WHERE id = ?2",
                rusqlite::params![in_id, out_id],
            )?;
        }

        // Internal Transfer Pair 2: Checking -> Sapphire Card Payment (20th)
        if let Some(d) = capped_date(20) {
            let out_id = insert_tx(
                "acct-checking",
                d,
                -220_000,
                "CHASE CREDIT CRD AUTOPAY",
                "Chase Sapphire Payment",
                Some("cat-cc-payment"),
                "",
                false,
                true,
                true,
                None,
                None,
                None,
                None,
                None,
            )?;
            let in_id = insert_tx(
                "acct-sapphire",
                d,
                220_000,
                "PAYMENT THANK YOU - WEB",
                "Payment from Joint Checking",
                Some("cat-cc-payment"),
                "",
                false,
                true,
                true,
                Some(&out_id),
                None,
                None,
                None,
                None,
            )?;
            conn.execute(
                "UPDATE transactions SET transfer_pair_id = ?1 WHERE id = ?2",
                rusqlite::params![in_id, out_id],
            )?;
        }

        // Quarterly Split Transaction (Target run split across Groceries & Home/Household)
        if months_back % 3 == 0 {
            if let Some(d) = capped_date(10) {
                let parent_id = insert_tx(
                    "acct-sapphire",
                    d,
                    -12_400,
                    "TARGET 0002765 SAN FRANCISCO",
                    "Target",
                    None,
                    "Split between groceries and household supplies",
                    false,
                    true,
                    false,
                    None,
                    None,
                    None,
                    None,
                    None,
                )?;
                insert_tx(
                    "acct-sapphire",
                    d,
                    -7_600,
                    "TARGET 0002765 SAN FRANCISCO",
                    "Target (Groceries)",
                    Some("cat-groceries"),
                    "Split 1/2",
                    false,
                    true,
                    false,
                    None,
                    Some(&parent_id),
                    None,
                    None,
                    None,
                )?;
                insert_tx(
                    "acct-sapphire",
                    d,
                    -4_800,
                    "TARGET 0002765 SAN FRANCISCO",
                    "Target (Household)",
                    Some("cat-household"),
                    "Split 2/2",
                    false,
                    true,
                    false,
                    None,
                    Some(&parent_id),
                    None,
                    None,
                    None,
                )?;
                conn.execute(
                    "INSERT OR IGNORE INTO transaction_tags (transaction_id, tag_id) VALUES (?1, 'tag-split')",
                    [&parent_id],
                )?;
            }
        }

        // Monthly Balance Snapshots for Net Worth chart
        let snap_date = clamp_day(y, m, if is_current_month { as_of.day() } else { 28 })
            .format("%Y-%m-%d")
            .to_string();
        let progress = (11 - months_back) as i64;
        let snapshots = [
            ("acct-checking", 1_180_000 + progress * 22_000),
            ("acct-sapphire", -240_000 - (progress % 3) * 18_000),
            ("acct-savings", 3_750_000 + progress * 100_000),
            ("acct-mortgage", -39_650_000 + progress * 130_000),
            ("acct-alex-private", -52_000 - (progress % 4) * 6_000),
            ("acct-brokerage", 12_900_000 + progress * 155_000),
        ];
        for (acct_id, bal) in snapshots {
            let snap_id = format!("bal-{acct_id}-{snap_date}");
            conn.execute(
                "INSERT OR IGNORE INTO account_balances (id, account_id, as_of_date, balance_cents, source)
                 VALUES (?1, ?2, ?3, ?4, 'sync')",
                rusqlite::params![snap_id, acct_id, snap_date, bal],
            )?;
        }
    }

    // 7. Exactly 12 Unreviewed Triage Queue Items (including 3 pending)
    let triage_items = [
        ("acct-sapphire", 0, -685, "SQ *BLUE BOTTLE FERRY BLDG", "Blue Bottle Coffee", "cat-coffee", 0.94, true),
        ("acct-sapphire", 0, -9_420, "WHOLEFDS MKT #1024", "Whole Foods Market", "cat-groceries", 0.96, true),
        ("acct-sapphire", 0, -14_850, "TST* OSTERIA BELLA DINNER", "Osteria Bella", "cat-dining", 0.88, true),
        ("acct-sapphire", 1, -4_290, "AMZN MKTP US*9Q8Z1", "Amazon", "cat-shopping", 0.67, false),
        ("acct-sapphire", 1, -2_299, "STREAMFLIX.COM *SUB", "StreamFlix", "cat-subscriptions", 0.92, false),
        ("acct-sapphire", 2, -6_140, "TRADER JOE S #084", "Trader Joe's", "cat-groceries", 0.95, false),
        ("acct-sapphire", 2, -3_850, "UBER *TRIP HELP.UBER.COM", "Uber", "cat-transit", 0.89, false),
        ("acct-alex-private", 3, -5_999, "STEAM GAMES BELLEVUE", "Steam", "cat-personal", 0.74, false),
        ("acct-sapphire", 3, -18_400, "UNITED AIRLINES 016241", "United Airlines", "cat-travel", 0.91, false),
        ("acct-sapphire", 4, -8_750, "THE HOME DEPOT #0614", "Home Depot", "cat-household", 0.71, false),
        ("acct-sapphire", 4, -2_450, "CVS/PHARMACY #0412", "CVS Pharmacy", "cat-health", 0.87, false),
        ("acct-checking", 5, -12_500, "VENMO *PAYMENT SAM", "Venmo", "cat-dining", 0.58, false),
    ];

    for (acct, days_ago, amt, raw, merch, suggested_cat, conf, is_pending) in triage_items {
        let d = as_of - Duration::days(days_ago);
        let auto_cat = if conf >= 0.85 { Some(suggested_cat) } else { None };
        insert_tx(
            acct,
            d,
            amt,
            raw,
            merch,
            auto_cat,
            "",
            is_pending,
            false,
            false,
            None,
            None,
            Some(conf),
            Some("local-clef"),
            Some(suggested_cat),
        )?;
    }

    // 8. Deterministic Rules
    let rules = [
        (
            "rule-whole-foods",
            "Whole Foods -> Groceries",
            10,
            RuleConditions {
                merchant_contains: Some("whole foods".to_string()),
                direction: Some(RuleDirection::Outflow),
                ..Default::default()
            },
            RuleActions {
                set_category_id: Some("cat-groceries".to_string()),
                rename_merchant: Some("Whole Foods Market".to_string()),
                ..Default::default()
            },
        ),
        (
            "rule-blue-bottle",
            "Blue Bottle -> Coffee & Cafes",
            20,
            RuleConditions {
                merchant_contains: Some("blue bottle".to_string()),
                ..Default::default()
            },
            RuleActions {
                set_category_id: Some("cat-coffee".to_string()),
                rename_merchant: Some("Blue Bottle Coffee".to_string()),
                ..Default::default()
            },
        ),
        (
            "rule-payroll",
            "Direct Deposit -> Paycheck",
            30,
            RuleConditions {
                raw_name_contains: Some("DIRECT DEP".to_string()),
                direction: Some(RuleDirection::Inflow),
                ..Default::default()
            },
            RuleActions {
                set_category_id: Some("cat-paycheck".to_string()),
                mark_reviewed: Some(true),
                ..Default::default()
            },
        ),
        (
            "rule-sonic",
            "Sonic Fiber -> Internet & Phone",
            40,
            RuleConditions {
                merchant_contains: Some("sonic fiber".to_string()),
                ..Default::default()
            },
            RuleActions {
                set_category_id: Some("cat-internet".to_string()),
                ..Default::default()
            },
        ),
        (
            "rule-streamflix",
            "StreamFlix -> Subscriptions",
            50,
            RuleConditions {
                merchant_contains: Some("streamflix".to_string()),
                ..Default::default()
            },
            RuleActions {
                set_category_id: Some("cat-subscriptions".to_string()),
                ..Default::default()
            },
        ),
    ];

    for (id, name, priority, cond, act) in rules {
        conn.execute(
            "INSERT OR IGNORE INTO rules (
                id, name, priority, is_enabled, conditions_json, actions_json,
                stop_processing, created_at, updated_at
             ) VALUES (?1, ?2, ?3, 1, ?4, ?5, 1, ?6, ?6)",
            rusqlite::params![
                id,
                name,
                priority,
                serde_json::to_string(&cond)?,
                serde_json::to_string(&act)?,
                ts,
            ],
        )?;
    }

    // 9. Recurring Series (including StreamFlix Price Hike)
    let next_month = month_start_offset(as_of, -1);
    let recurring = [
        (
            "rec-mortgage",
            "Better Mortgage",
            "cat-mortgage",
            "acct-checking",
            RecurringCadence::Monthly,
            -248_000_i64,
            -248_000_i64,
            clamp_day(next_month.year(), next_month.month(), 2),
            RecurringStatus::Active,
            None::<f64>,
        ),
        (
            "rec-internet",
            "Sonic Fiber",
            "cat-internet",
            "acct-sapphire",
            RecurringCadence::Monthly,
            -7_500,
            -7_500,
            clamp_day(next_month.year(), next_month.month(), 7),
            RecurringStatus::Active,
            None,
        ),
        (
            "rec-streamflix",
            "StreamFlix",
            "cat-subscriptions",
            "acct-sapphire",
            RecurringCadence::Monthly,
            -1_599,
            -2_299,
            clamp_day(next_month.year(), next_month.month(), 9),
            RecurringStatus::PriceHike,
            Some(43.8),
        ),
        (
            "rec-cloudmusic",
            "CloudMusic",
            "cat-subscriptions",
            "acct-sapphire",
            RecurringCadence::Monthly,
            -1_099,
            -1_099,
            clamp_day(next_month.year(), next_month.month(), 11),
            RecurringStatus::Active,
            None,
        ),
        (
            "rec-gym",
            "Movement Gym",
            "cat-fitness",
            "acct-sapphire",
            RecurringCadence::Monthly,
            -5_900,
            -5_900,
            clamp_day(next_month.year(), next_month.month(), 12),
            RecurringStatus::Active,
            None,
        ),
    ];

    for (id, merch, cat, acct, cadence, expected, last, next_date, status, pct) in recurring {
        conn.execute(
            "INSERT OR IGNORE INTO recurring_series (
                id, merchant_name, category_id, account_id, cadence,
                expected_amount_cents, last_amount_cents, next_expected_date,
                status, price_change_pct, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)",
            rusqlite::params![
                id,
                merch,
                cat,
                acct,
                cadence.as_str(),
                expected,
                last,
                next_date.format("%Y-%m-%d").to_string(),
                status.as_str(),
                pct,
                ts,
            ],
        )?;
    }

    // 10. Sample "What Left My Server" network_log entries
    let net_logs = [
        (
            "net-1",
            NetworkPurpose::AiDecision,
            "local-clef",
            "POST",
            "127.0.0.1",
            "/v1/decide",
            Some(200),
            612,
            248,
            14,
            PrivacyScope::OnThisHost,
            None::<&str>,
            format!("{}T11:58:10Z", as_of.format("%Y-%m-%d")),
        ),
        (
            "net-2",
            NetworkPurpose::AiInsights,
            "lan-ollama",
            "POST",
            "192.168.1.42",
            "/v1/chat/completions",
            Some(200),
            1_420,
            890,
            285,
            PrivacyScope::OnYourNetwork,
            None,
            format!("{}T11:52:04Z", as_of.format("%Y-%m-%d")),
        ),
        (
            "net-3",
            NetworkPurpose::BankSync,
            "simplefin-bridge",
            "GET",
            "beta-bridge.simplefin.org",
            "/simplefin/accounts",
            Some(200),
            0,
            24_810,
            430,
            PrivacyScope::ExternalHost,
            None,
            format!("{}T09:00:02Z", as_of.format("%Y-%m-%d")),
        ),
        (
            "net-4",
            NetworkPurpose::BankSync,
            "teller-byo",
            "GET",
            "api.teller.io",
            "/accounts/acc_demo/transactions",
            Some(200),
            0,
            8_140,
            310,
            PrivacyScope::ExternalHost,
            None,
            format!("{}T09:00:05Z", as_of.format("%Y-%m-%d")),
        ),
        (
            "net-5",
            NetworkPurpose::BankSync,
            "plaid-byo",
            "POST",
            "production.plaid.com",
            "/transactions/sync",
            Some(400),
            184,
            312,
            245,
            PrivacyScope::ExternalHost,
            Some("ITEM_LOGIN_REQUIRED"),
            format!("{}T09:00:08Z", as_of.format("%Y-%m-%d")),
        ),
    ];
    for (id, purpose, prov, method, host, path, status, sent, recv, dur, scope, err, created) in
        net_logs
    {
        conn.execute(
            "INSERT OR IGNORE INTO network_log (
                id, purpose, provider_id, method, host, path,
                status_code, bytes_sent, bytes_received, duration_ms,
                privacy_scope, error, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            rusqlite::params![
                id,
                purpose.as_str(),
                prov,
                method,
                host,
                path,
                status,
                sent,
                recv,
                dur,
                scope.as_str(),
                err,
                created,
            ],
        )?;
    }

    let summary = DemoSeedSummary {
        users: query_count(conn, "users")?,
        connections: query_count(conn, "connections")?,
        accounts: query_count(conn, "accounts")?,
        categories: query_count(conn, "categories")?,
        tags: query_count(conn, "tags")?,
        transactions: query_count(conn, "transactions")?,
        unreviewed_transactions: conn.query_row(
            "SELECT count(*) FROM transactions WHERE is_reviewed = 0",
            [],
            |r| r.get::<_, usize>(0),
        )?,
        pending_transactions: conn.query_row(
            "SELECT count(*) FROM transactions WHERE is_pending = 1",
            [],
            |r| r.get::<_, usize>(0),
        )?,
        rules: query_count(conn, "rules")?,
        recurring_series: query_count(conn, "recurring_series")?,
        balance_snapshots: query_count(conn, "account_balances")?,
        network_logs: query_count(conn, "network_log")?,
    };

    Ok(summary)
}

fn query_count(conn: &Connection, table: &str) -> Result<usize, DemoError> {
    let sql = format!("SELECT count(*) FROM {table}");
    let count = conn.query_row(&sql, [], |r| r.get::<_, usize>(0))?;
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{Database, MasterKey};

    #[test]
    fn demo_seed_is_deterministic_and_rich() {
        let key = MasterKey::from_bytes([0x33; 32]);
        let db1 = Database::open_in_memory(&key).unwrap();
        let db2 = Database::open_in_memory(&key).unwrap();

        let s1 = seed_demo_data(db1.conn()).expect("seed 1");
        let s2 = seed_demo_data(db2.conn()).expect("seed 2");

        assert_eq!(s1, s2, "demo seed summaries must be identical");
        assert_eq!(s1.users, 2);
        assert_eq!(s1.accounts, 6);
        assert_eq!(s1.unreviewed_transactions, 12);
        assert_eq!(s1.pending_transactions, 3);
        assert!(
            (450..=700).contains(&s1.transactions),
            "expected ~550-600 transactions, got {}",
            s1.transactions
        );
        assert_eq!(s1.balance_snapshots, 72);
        assert!(s1.rules >= 5);
        assert!(s1.recurring_series >= 5);
        assert!(s1.network_logs >= 5);

        // Verify identical total sum of all transaction amounts across both runs.
        let sum1: i64 = db1
            .conn()
            .query_row("SELECT SUM(amount_cents) FROM transactions", [], |r| r.get(0))
            .unwrap();
        let sum2: i64 = db2
            .conn()
            .query_row("SELECT SUM(amount_cents) FROM transactions", [], |r| r.get(0))
            .unwrap();
        assert_eq!(sum1, sum2);

        // Verify FTS5 search works on seeded data.
        let fts_hits: i64 = db1
            .conn()
            .query_row(
                "SELECT count(*) FROM transactions_fts WHERE transactions_fts MATCH 'Osteria'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(fts_hits > 0);

        // Verify price hike recurring series exists.
        let price_hikes: i64 = db1
            .conn()
            .query_row(
                "SELECT count(*) FROM recurring_series WHERE status = 'price_hike'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(price_hikes, 1);

        // Verify split transactions and linked transfers exist.
        let splits: i64 = db1
            .conn()
            .query_row(
                "SELECT count(*) FROM transactions WHERE parent_transaction_id IS NOT NULL",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(splits >= 8);

        let linked_transfers: i64 = db1
            .conn()
            .query_row(
                "SELECT count(*) FROM transactions WHERE transfer_pair_id IS NOT NULL",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(linked_transfers >= 20);
    }
}
