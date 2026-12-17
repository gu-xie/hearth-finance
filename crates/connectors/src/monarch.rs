//! Dedicated Monarch Money Migration Importer (`transactions.csv` & `balance-history.csv`)
//! plus bundled synthetic sample fixtures for 1-click demo import testing.

use crate::reconcile::{apply_reconciliation_to_db, ReconcileConfig, ReconcileSummary};
use crate::{parse_amount_to_cents, parse_flexible_date, ConnectorError, ConnectorTransaction};
use chrono::Utc;
use hearth_core::types::{AccountType, AccountVisibility};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::Read;
use uuid::Uuid;

/// Parsed Monarch Money `transactions.csv` payload ready for preview or database commit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MonarchTransactionsImport {
    pub transactions: Vec<ConnectorTransaction>,
    pub discovered_accounts: Vec<String>,
    pub discovered_categories: Vec<String>,
    pub discovered_tags: Vec<String>,
    pub warnings: Vec<String>,
}

/// One row from Monarch Money's `balance-history.csv`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MonarchBalanceRow {
    pub as_of_date: String,
    pub account_name: String,
    pub balance_cents: i64,
}

/// Parsed Monarch Money `balance-history.csv` payload.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MonarchBalancesImport {
    pub balances: Vec<MonarchBalanceRow>,
    pub discovered_accounts: Vec<String>,
    pub warnings: Vec<String>,
}

/// Summary returned after committing a Monarch Money migration into SQLCipher.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MonarchCommitSummary {
    pub accounts_created: usize,
    pub categories_created: usize,
    pub tags_created: usize,
    pub transactions: ReconcileSummary,
    pub balance_snapshots_upserted: usize,
}

/// Parses a Monarch Money `transactions.csv` export.
///
/// Expected columns (case-insensitive):
/// `Date,Merchant,Category,Account,Original Statement,Notes,Amount,Tags`
pub fn parse_monarch_transactions_csv<R: Read>(
    reader: R,
) -> Result<MonarchTransactionsImport, ConnectorError> {
    let mut rdr = csv::ReaderBuilder::new()
        .flexible(true)
        .trim(csv::Trim::All)
        .from_reader(reader);

    let headers: Vec<String> = rdr
        .headers()
        .map_err(|e| ConnectorError::Parse(format!("Monarch CSV header error: {e}")))?
        .iter()
        .map(|h| h.trim().trim_start_matches('\u{feff}').to_ascii_lowercase())
        .collect();

    let idx = |name: &str| headers.iter().position(|h| h == name);

    let date_i = idx("date")
        .ok_or_else(|| ConnectorError::Parse("Monarch CSV missing 'Date' column".to_string()))?;
    let merchant_i = idx("merchant").ok_or_else(|| {
        ConnectorError::Parse("Monarch CSV missing 'Merchant' column".to_string())
    })?;
    let category_i = idx("category");
    let account_i = idx("account").ok_or_else(|| {
        ConnectorError::Parse("Monarch CSV missing 'Account' column".to_string())
    })?;
    let orig_stmt_i = idx("original statement");
    let notes_i = idx("notes");
    let amount_i = idx("amount")
        .ok_or_else(|| ConnectorError::Parse("Monarch CSV missing 'Amount' column".to_string()))?;
    let tags_i = idx("tags");

    let mut transactions = Vec::new();
    let mut accounts = BTreeSet::new();
    let mut categories = BTreeSet::new();
    let mut tags_set = BTreeSet::new();
    let mut warnings = Vec::new();

    for (row_num, rec_res) in rdr.records().enumerate() {
        let record = match rec_res {
            Ok(r) => r,
            Err(e) => {
                warnings.push(format!("row {}: CSV error: {e}", row_num + 2));
                continue;
            }
        };

        let date_raw = record.get(date_i).unwrap_or("").trim();
        let amount_raw = record.get(amount_i).unwrap_or("").trim();
        if date_raw.is_empty() && amount_raw.is_empty() {
            continue;
        }

        let posted_date = match parse_flexible_date(date_raw) {
            Ok(d) => d,
            Err(e) => {
                warnings.push(format!("row {}: skipped invalid date ({e})", row_num + 2));
                continue;
            }
        };

        let amount_cents = match parse_amount_to_cents(amount_raw) {
            Ok(v) => v,
            Err(e) => {
                warnings.push(format!("row {}: skipped invalid amount ({e})", row_num + 2));
                continue;
            }
        };

        let account_name = record
            .get(account_i)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Monarch Account")
            .to_string();
        accounts.insert(account_name.clone());

        let merchant_raw = record.get(merchant_i).unwrap_or("").trim();
        let orig_stmt = orig_stmt_i
            .and_then(|i| record.get(i))
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let raw_name = orig_stmt
            .unwrap_or(if merchant_raw.is_empty() {
                "Unknown Merchant"
            } else {
                merchant_raw
            })
            .to_string();
        let merchant_name = if merchant_raw.is_empty() {
            raw_name.clone()
        } else {
            merchant_raw.to_string()
        };

        let category_hint = category_i
            .and_then(|i| record.get(i))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|c| {
                categories.insert(c.to_string());
                c.to_string()
            });

        let notes = notes_i
            .and_then(|i| record.get(i))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);

        let tags: Vec<String> = tags_i
            .and_then(|i| record.get(i))
            .unwrap_or("")
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|t| {
                tags_set.insert(t.to_string());
                t.to_string()
            })
            .collect();

        transactions.push(ConnectorTransaction {
            external_id: None,
            account_external_id: account_name,
            posted_date,
            authorized_date: None,
            amount_cents,
            currency: "USD".to_string(),
            raw_name,
            merchant_name,
            is_pending: false,
            category_hint,
            notes,
            tags,
        });
    }

    Ok(MonarchTransactionsImport {
        transactions,
        discovered_accounts: accounts.into_iter().collect(),
        discovered_categories: categories.into_iter().collect(),
        discovered_tags: tags_set.into_iter().collect(),
        warnings,
    })
}

/// Parses a Monarch Money `balance-history.csv` export (`Date,Amount,Account` or `Date,Balance,Account`).
pub fn parse_monarch_balances_csv<R: Read>(
    reader: R,
) -> Result<MonarchBalancesImport, ConnectorError> {
    let mut rdr = csv::ReaderBuilder::new()
        .flexible(true)
        .trim(csv::Trim::All)
        .from_reader(reader);

    let headers: Vec<String> = rdr
        .headers()
        .map_err(|e| ConnectorError::Parse(format!("Monarch balances CSV header error: {e}")))?
        .iter()
        .map(|h| h.trim().trim_start_matches('\u{feff}').to_ascii_lowercase())
        .collect();

    let idx = |name: &str| headers.iter().position(|h| h == name);

    let date_i = idx("date").ok_or_else(|| {
        ConnectorError::Parse("Monarch balances CSV missing 'Date' column".to_string())
    })?;
    let amount_i = idx("amount").or_else(|| idx("balance")).ok_or_else(|| {
        ConnectorError::Parse("Monarch balances CSV missing 'Amount' or 'Balance' column".to_string())
    })?;
    let account_i = idx("account").ok_or_else(|| {
        ConnectorError::Parse("Monarch balances CSV missing 'Account' column".to_string())
    })?;

    let mut balances = Vec::new();
    let mut accounts = BTreeSet::new();
    let mut warnings = Vec::new();

    for (row_num, rec_res) in rdr.records().enumerate() {
        let record = match rec_res {
            Ok(r) => r,
            Err(e) => {
                warnings.push(format!("row {}: CSV error: {e}", row_num + 2));
                continue;
            }
        };

        let date_raw = record.get(date_i).unwrap_or("").trim();
        let amt_raw = record.get(amount_i).unwrap_or("").trim();
        if date_raw.is_empty() && amt_raw.is_empty() {
            continue;
        }

        let as_of_date = match parse_flexible_date(date_raw) {
            Ok(d) => d,
            Err(e) => {
                warnings.push(format!("row {}: skipped invalid date ({e})", row_num + 2));
                continue;
            }
        };
        let balance_cents = match parse_amount_to_cents(amt_raw) {
            Ok(v) => v,
            Err(e) => {
                warnings.push(format!("row {}: skipped invalid balance ({e})", row_num + 2));
                continue;
            }
        };
        let account_name = record
            .get(account_i)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Monarch Account")
            .to_string();

        accounts.insert(account_name.clone());
        balances.push(MonarchBalanceRow {
            as_of_date,
            account_name,
            balance_cents,
        });
    }

    Ok(MonarchBalancesImport {
        balances,
        discovered_accounts: accounts.into_iter().collect(),
        warnings,
    })
}

/// Commits parsed Monarch Money transactions and/or balance history into SQLCipher:
/// - Creates missing accounts, categories, and tags without duplicating existing ones.
/// - Reconciles transactions per account using [`apply_reconciliation_to_db`] (zero duplicates on re-import).
/// - Attaches Monarch categories and tags to newly inserted transactions.
/// - Upserts `account_balances` snapshots idempotently.
pub fn commit_monarch_import(
    conn: &Connection,
    owner_user_id: &str,
    tx_import: Option<&MonarchTransactionsImport>,
    bal_import: Option<&MonarchBalancesImport>,
    reconcile_config: &ReconcileConfig,
) -> Result<MonarchCommitSummary, ConnectorError> {
    let mut summary = MonarchCommitSummary::default();
    let now = Utc::now().to_rfc3339();

    // 1. Ensure all discovered accounts exist.
    let mut all_account_names = BTreeSet::new();
    if let Some(ti) = tx_import {
        for a in &ti.discovered_accounts {
            all_account_names.insert(a.clone());
        }
    }
    if let Some(bi) = bal_import {
        for a in &bi.discovered_accounts {
            all_account_names.insert(a.clone());
        }
    }

    let mut account_id_by_name: HashMap<String, String> = HashMap::new();
    for acct_name in &all_account_names {
        let existing: Option<String> = conn
            .query_row(
                "SELECT id FROM accounts WHERE lower(name) = lower(?1) LIMIT 1",
                [acct_name],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(id) = existing {
            account_id_by_name.insert(acct_name.clone(), id);
        } else {
            let new_id = format!("acct-{}", Uuid::new_v4());
            let acct_type = infer_monarch_account_type(acct_name);
            conn.execute(
                "INSERT INTO accounts (
                    id, connection_id, owner_user_id, visibility, external_id, name, mask,
                    institution_name, account_type, currency, current_balance_cents, is_manual,
                    is_hidden, created_at, updated_at
                 ) VALUES (
                    ?1, NULL, ?2, ?3, NULL, ?4, NULL,
                    'Monarch Import', ?5, 'USD', 0, 1,
                    0, ?6, ?6
                 )",
                rusqlite::params![
                    new_id,
                    owner_user_id,
                    AccountVisibility::Shared.as_str(),
                    acct_name,
                    acct_type.as_str(),
                    now,
                ],
            )?;
            account_id_by_name.insert(acct_name.clone(), new_id);
            summary.accounts_created += 1;
        }
    }

    // 2. Ensure all discovered categories exist.
    let mut category_id_by_name: HashMap<String, String> = HashMap::new();
    if let Some(ti) = tx_import {
        for cat_name in &ti.discovered_categories {
            let existing: Option<String> = conn
                .query_row(
                    "SELECT id FROM categories WHERE lower(name) = lower(?1) LIMIT 1",
                    [cat_name],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(id) = existing {
                category_id_by_name.insert(cat_name.clone(), id);
            } else {
                let new_id = format!("cat-{}", Uuid::new_v4());
                let is_income = i32::from(
                    cat_name.to_ascii_lowercase().contains("income")
                        || cat_name.to_ascii_lowercase().contains("paycheck")
                        || cat_name.to_ascii_lowercase().contains("dividend"),
                );
                let is_transfer = i32::from(cat_name.to_ascii_lowercase().contains("transfer"));
                conn.execute(
                    "INSERT INTO categories (id, group_name, name, is_income, is_transfer)
                     VALUES (?1, 'Imported', ?2, ?3, ?4)",
                    rusqlite::params![new_id, cat_name, is_income, is_transfer],
                )?;
                category_id_by_name.insert(cat_name.clone(), new_id);
                summary.categories_created += 1;
            }
        }
    }

    // 3. Ensure all discovered tags exist.
    let mut tag_id_by_name: HashMap<String, String> = HashMap::new();
    if let Some(ti) = tx_import {
        for tag_name in &ti.discovered_tags {
            let existing: Option<String> = conn
                .query_row(
                    "SELECT id FROM tags WHERE lower(name) = lower(?1) LIMIT 1",
                    [tag_name],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(id) = existing {
                tag_id_by_name.insert(tag_name.clone(), id);
            } else {
                let new_id = format!("tag-{}", Uuid::new_v4());
                conn.execute(
                    "INSERT INTO tags (id, name) VALUES (?1, ?2)",
                    rusqlite::params![new_id, tag_name],
                )?;
                tag_id_by_name.insert(tag_name.clone(), new_id);
                summary.tags_created += 1;
            }
        }
    }

    // 4. Reconcile transactions per account and attach categories/tags.
    if let Some(ti) = tx_import {
        let mut by_acct: BTreeMap<String, Vec<ConnectorTransaction>> = BTreeMap::new();
        for tx in &ti.transactions {
            by_acct
                .entry(tx.account_external_id.clone())
                .or_default()
                .push(tx.clone());
        }

        for (acct_name, txs) in by_acct {
            let Some(account_id) = account_id_by_name.get(&acct_name) else {
                continue;
            };
            let res = apply_reconciliation_to_db(conn, account_id, &txs, &[], reconcile_config)?;
            summary.transactions.inserted += res.inserted;
            summary.transactions.updated_in_place += res.updated_in_place;
            summary.transactions.promoted_pending += res.promoted_pending;
            summary.transactions.skipped_duplicates += res.skipped_duplicates;
            summary.transactions.removed += res.removed;

            // Attach Monarch categories and tags for rows where category_id is still NULL.
            for tx in &txs {
                let fp = crate::reconcile::compute_fingerprint(
                    account_id,
                    &tx.posted_date,
                    tx.amount_cents,
                    &tx.merchant_name,
                );
                let tx_id: Option<String> = conn
                    .query_row(
                        "SELECT id FROM transactions WHERE account_id = ?1 AND fingerprint = ?2 LIMIT 1",
                        rusqlite::params![account_id, fp],
                        |r| r.get(0),
                    )
                    .optional()?;
                let Some(tx_id) = tx_id else { continue };

                if let Some(cat_name) = tx.category_hint.as_deref() {
                    if let Some(cat_id) = category_id_by_name.get(cat_name) {
                        conn.execute(
                            "UPDATE transactions SET category_id = COALESCE(category_id, ?1) WHERE id = ?2",
                            rusqlite::params![cat_id, tx_id],
                        )?;
                    }
                }
                for tag_name in &tx.tags {
                    if let Some(tag_id) = tag_id_by_name.get(tag_name) {
                        conn.execute(
                            "INSERT OR IGNORE INTO transaction_tags (transaction_id, tag_id) VALUES (?1, ?2)",
                            rusqlite::params![tx_id, tag_id],
                        )?;
                    }
                }
            }
        }
    }

    // 5. Upsert balance history snapshots and update latest account balance.
    if let Some(bi) = bal_import {
        let mut latest_by_acct: HashMap<String, (&str, i64)> = HashMap::new();
        for row in &bi.balances {
            let Some(account_id) = account_id_by_name.get(&row.account_name) else {
                continue;
            };
            let bal_id = format!("bal-{}", Uuid::new_v4());
            conn.execute(
                "INSERT INTO account_balances (id, account_id, as_of_date, balance_cents, source)
                 VALUES (?1, ?2, ?3, ?4, 'monarch_import')
                 ON CONFLICT(account_id, as_of_date) DO UPDATE SET
                   balance_cents = excluded.balance_cents,
                   source = excluded.source",
                rusqlite::params![bal_id, account_id, row.as_of_date, row.balance_cents],
            )?;
            summary.balance_snapshots_upserted += 1;

            let entry = latest_by_acct
                .entry(account_id.clone())
                .or_insert((&row.as_of_date, row.balance_cents));
            if row.as_of_date.as_str() >= entry.0 {
                *entry = (&row.as_of_date, row.balance_cents);
            }
        }

        for (account_id, (_, latest_balance)) in latest_by_acct {
            conn.execute(
                "UPDATE accounts SET current_balance_cents = ?1, updated_at = ?2 WHERE id = ?3",
                rusqlite::params![latest_balance, now, account_id],
            )?;
        }
    }

    Ok(summary)
}

fn infer_monarch_account_type(name: &str) -> AccountType {
    let lower = name.to_ascii_lowercase();
    if lower.contains("card") || lower.contains("sapphire") || lower.contains("amex") || lower.contains("credit") {
        AccountType::Credit
    } else if lower.contains("saving") || lower.contains("hysa") {
        AccountType::Savings
    } else if lower.contains("mortgage") {
        AccountType::Mortgage
    } else if lower.contains("loan") {
        AccountType::Loan
    } else if lower.contains("vanguard") || lower.contains("401k") || lower.contains("ira") || lower.contains("brokerage") {
        AccountType::Investment
    } else {
        AccountType::Checking
    }
}

/// Bundled synthetic Monarch Money `transactions.csv` fixture for 1-click demo import testing.
pub const SAMPLE_MONARCH_TRANSACTIONS_CSV: &str = "\
Date,Merchant,Category,Account,Original Statement,Notes,Amount,Tags
2026-11-01,Direct Deposit - Acme Corp,Paychecks,Joint Checking,ACH CREDIT ACME CORP PAYROLL,Biweekly payroll,4250.00,Income
2026-11-02,Trader Joe's,Groceries,Joint Sapphire Card,TRADER JOE S #142 SAN FRANCISCO,Weekly groceries,-134.82,Household
2026-11-04,Blue Bottle Coffee,Coffee & Cafes,Joint Sapphire Card,SQ *BLUE BOTTLE COFFEE,, -6.75,
2026-11-06,Osteria Mozza,Dining,Joint Sapphire Card,TST* OSTERIA MOZZA,Date night with Sam,-148.50,\"Date Night,Shared\"
2026-11-09,PG&E Utilities,Utilities,Joint Checking,PGE WEB ONLINE PMT,Monthly electric & gas,-168.40,Recurring
2026-11-12,Spotify,Subscriptions,Amex Personal Gold,SPOTIFY USA,Duo plan,-16.99,Recurring
2026-11-15,Direct Deposit - Acme Corp,Paychecks,Joint Checking,ACH CREDIT ACME CORP PAYROLL,Biweekly payroll,4250.00,Income
2026-11-18,Whole Foods Market,Groceries,Joint Sapphire Card,WHOLEFDS MKT 10293,Thanksgiving prep,-214.30,\"Household,Holiday\"
2026-11-22,Alaska Airlines,Travel,Joint Sapphire Card,ALASKA AIR 0272199381,Holiday flights,-482.00,\"Travel,Holiday\"
2026-11-28,Ally Bank Interest,Dividends & Interest,High-Yield Savings,INTEREST PAYMENT,Monthly HYSA interest,142.15,Income
";

/// Bundled synthetic Monarch Money `balance-history.csv` fixture for 1-click demo import testing.
pub const SAMPLE_MONARCH_BALANCES_CSV: &str = "\
Date,Amount,Account
2026-10-31,12450.00,Joint Checking
2026-10-31,-2140.25,Joint Sapphire Card
2026-10-31,38500.00,High-Yield Savings
2026-10-31,-640.10,Amex Personal Gold
2026-11-30,14250.00,Joint Checking
2026-11-30,-2845.00,Joint Sapphire Card
2026-11-30,39142.15,High-Yield Savings
2026-11-30,-924.00,Amex Personal Gold
";

#[cfg(test)]
mod tests {
    use super::*;
    use hearth_core::db::{Database, MasterKey};

    #[test]
    fn parses_sample_monarch_fixtures_and_commits_idempotently() {
        let tx_imp =
            parse_monarch_transactions_csv(SAMPLE_MONARCH_TRANSACTIONS_CSV.as_bytes()).unwrap();
        assert_eq!(tx_imp.transactions.len(), 10);
        assert!(tx_imp.warnings.is_empty());
        assert_eq!(tx_imp.discovered_accounts.len(), 4);
        assert!(tx_imp.discovered_tags.contains(&"Date Night".to_string()));
        assert!(tx_imp.discovered_tags.contains(&"Holiday".to_string()));

        let bal_imp = parse_monarch_balances_csv(SAMPLE_MONARCH_BALANCES_CSV.as_bytes()).unwrap();
        assert_eq!(bal_imp.balances.len(), 8);
        assert!(bal_imp.warnings.is_empty());

        let db = Database::open_in_memory(&MasterKey::from_bytes([0x55; 32])).unwrap();
        let conn = db.conn();
        let now = "2026-12-01T00:00:00Z";
        conn.execute(
            "INSERT INTO users (id, email, display_name, role, password_hash, created_at, updated_at)
             VALUES ('u1', 'alex@hearth.local', 'Alex', 'admin', 'hash', ?1, ?1)",
            [now],
        )
        .unwrap();

        let cfg = ReconcileConfig::default();
        let first =
            commit_monarch_import(conn, "u1", Some(&tx_imp), Some(&bal_imp), &cfg).unwrap();
        assert_eq!(first.accounts_created, 4);
        assert_eq!(first.transactions.inserted, 10);
        assert_eq!(first.transactions.skipped_duplicates, 0);
        assert_eq!(first.balance_snapshots_upserted, 8);

        // Re-importing the exact same Monarch files MUST create zero duplicates!
        let second =
            commit_monarch_import(conn, "u1", Some(&tx_imp), Some(&bal_imp), &cfg).unwrap();
        assert_eq!(second.accounts_created, 0);
        assert_eq!(second.categories_created, 0);
        assert_eq!(second.tags_created, 0);
        assert_eq!(second.transactions.inserted, 0);
        assert_eq!(second.transactions.skipped_duplicates, 10);

        let total_tx: i64 = conn
            .query_row("SELECT COUNT(*) FROM transactions", [], |r| r.get(0))
            .unwrap();
        assert_eq!(total_tx, 10);

        let total_bals: i64 = conn
            .query_row("SELECT COUNT(*) FROM account_balances", [], |r| r.get(0))
            .unwrap();
        assert_eq!(total_bals, 8);
    }
}
