//! Recurring bill & subscription cadence detector with next-date prediction
//! and price-hike alerts.

use chrono::{Datelike, Duration, NaiveDate, Utc};
use hearth_core::types::{RecurringCadence, RecurringSeries, RecurringStatus, Transaction};
use std::collections::BTreeMap;
use uuid::Uuid;

/// Normalizes a merchant name for recurring series clustering by lowercasing,
/// collapsing whitespace, and stripping trailing store/reference numbers.
pub fn normalize_merchant_key(merchant: &str) -> String {
    let lower = merchant.trim().to_ascii_lowercase();
    let tokens: Vec<&str> = lower
        .split_whitespace()
        .filter(|tok| {
            let stripped = tok.trim_start_matches('#');
            !(stripped.len() >= 2 && stripped.chars().all(|c| c.is_ascii_digit()))
        })
        .collect();
    if tokens.is_empty() {
        lower
    } else {
        tokens.join(" ")
    }
}

fn median_i64(values: &mut [i64]) -> i64 {
    values.sort_unstable();
    let mid = values.len() / 2;
    if values.len() % 2 == 1 {
        values[mid]
    } else {
        (values[mid - 1] + values[mid]) / 2
    }
}

fn classify_cadence(median_days: i64) -> Option<(RecurringCadence, i64, i64)> {
    // Returns (cadence, nominal_days, tolerance_days)
    match median_days {
        5..=9 => Some((RecurringCadence::Weekly, 7, 3)),
        12..=17 => Some((RecurringCadence::Biweekly, 14, 4)),
        25..=35 => Some((RecurringCadence::Monthly, 30, 6)),
        80..=105 => Some((RecurringCadence::Quarterly, 91, 12)),
        350..=380 => Some((RecurringCadence::Annual, 365, 16)),
        _ => None,
    }
}

fn add_months(date: NaiveDate, months: u32) -> NaiveDate {
    let total_months = date.year() * 12 + (date.month() as i32 - 1) + (months as i32);
    let year = total_months.div_euclid(12);
    let month = (total_months.rem_euclid(12) + 1) as u32;
    let max_day = days_in_month(year, month);
    let day = date.day().min(max_day);
    NaiveDate::from_ymd_opt(year, month, day).expect("valid date")
}

fn days_in_month(year: i32, month: u32) -> u32 {
    let (ny, nm) = if month == 12 {
        (year + 1, 1)
    } else {
        (year, month + 1)
    };
    let a = NaiveDate::from_ymd_opt(year, month, 1).expect("valid");
    let b = NaiveDate::from_ymd_opt(ny, nm, 1).expect("valid");
    (b - a).num_days() as u32
}

fn advance_once(date: NaiveDate, cadence: RecurringCadence) -> NaiveDate {
    match cadence {
        RecurringCadence::Weekly => date + Duration::days(7),
        RecurringCadence::Biweekly => date + Duration::days(14),
        RecurringCadence::Monthly => add_months(date, 1),
        RecurringCadence::Quarterly => add_months(date, 3),
        RecurringCadence::Annual => add_months(date, 12),
    }
}

fn predict_next_date(last_date: NaiveDate, cadence: RecurringCadence, as_of: NaiveDate) -> NaiveDate {
    let mut next = advance_once(last_date, cadence);
    let mut guard = 0;
    while next <= as_of && guard < 24 {
        next = advance_once(next, cadence);
        guard += 1;
    }
    next
}

/// Detects recurring bills & subscriptions from historical transactions,
/// predicts `next_expected_date`, and flags price hikes (`price_change_pct >= 3.0%`).
pub fn detect_recurring_series(
    transactions: &[Transaction],
    as_of_date: NaiveDate,
) -> Vec<RecurringSeries> {
    let mut groups: BTreeMap<String, Vec<(&Transaction, NaiveDate)>> = BTreeMap::new();

    for tx in transactions {
        if tx.is_hidden || tx.is_transfer || tx.is_pending || tx.amount_cents >= 0 {
            continue;
        }
        let Ok(date) = NaiveDate::parse_from_str(&tx.posted_date, "%Y-%m-%d") else {
            continue;
        };
        let key = normalize_merchant_key(&tx.merchant_name);
        if key.is_empty() {
            continue;
        }
        groups.entry(key).or_default().push((tx, date));
    }

    let now_str = Utc::now().to_rfc3339();
    let mut results = Vec::new();

    for (key, mut items) in groups {
        items.sort_by_key(|(_, d)| *d);
        if items.len() < 2 {
            continue;
        }

        let mut intervals: Vec<i64> = items
            .windows(2)
            .map(|w| (w[1].1 - w[0].1).num_days())
            .filter(|&d| d > 0)
            .collect();
        if intervals.is_empty() {
            continue;
        }

        let mut intervals_sorted = intervals.clone();
        let median_interval = median_i64(&mut intervals_sorted);
        let Some((cadence, nominal_days, tolerance)) = classify_cadence(median_interval) else {
            continue;
        };

        // Require at least 3 occurrences for short cadences (weekly/biweekly) to avoid noise.
        if matches!(cadence, RecurringCadence::Weekly | RecurringCadence::Biweekly)
            && items.len() < 3
        {
            continue;
        }

        // Verify cadence regularity: at least 65% of intervals must be within tolerance.
        let matching_intervals = intervals
            .iter()
            .filter(|&&d| (d - nominal_days).abs() <= tolerance)
            .count();
        if (matching_intervals as f64) / (intervals.len() as f64) < 0.65 {
            continue;
        }

        // Amount stability check: compare against prior median (or overall median if len == 2).
        let amounts: Vec<i64> = items.iter().map(|(tx, _)| tx.amount_cents).collect();
        let last_amount_cents = *amounts.last().unwrap();
        let mut prior_amounts = if amounts.len() >= 3 {
            amounts[..amounts.len() - 1].to_vec()
        } else {
            amounts.clone()
        };
        let baseline_amount_cents = median_i64(&mut prior_amounts);

        // Reject wildly variable merchants (e.g., grocery stores visited weekly with random totals)
        // by checking that most prior amounts are within ±35% of the baseline.
        let baseline_abs = baseline_amount_cents.abs().max(1) as f64;
        let stable_prior_count = prior_amounts
            .iter()
            .filter(|&&a| ((a.abs() as f64 - baseline_abs).abs() / baseline_abs) <= 0.35)
            .count();
        if (stable_prior_count as f64) / (prior_amounts.len() as f64) < 0.70 {
            continue;
        }

        let last_abs = last_amount_cents.abs() as f64;
        let pct_change = ((last_abs - baseline_abs) / baseline_abs) * 100.0;
        let pct_rounded = (pct_change * 10.0).round() / 10.0;

        let (last_tx, last_date) = *items.last().unwrap();
        let days_since_last = (as_of_date - last_date).num_days();

        let (status, price_change_pct) = if days_since_last > nominal_days * 4 {
            (RecurringStatus::Canceled, None)
        } else if days_since_last > (nominal_days * 5) / 2 {
            (RecurringStatus::Paused, None)
        } else if pct_rounded >= 3.0 {
            (RecurringStatus::PriceHike, Some(pct_rounded))
        } else {
            (
                RecurringStatus::Active,
                if pct_rounded.abs() >= 0.5 {
                    Some(pct_rounded)
                } else {
                    None
                },
            )
        };

        let next_expected_date = predict_next_date(last_date, cadence, as_of_date)
            .format("%Y-%m-%d")
            .to_string();

        let id = Uuid::new_v5(&Uuid::NAMESPACE_OID, format!("hearth-recurring:{key}").as_bytes())
            .to_string();

        results.push(RecurringSeries {
            id,
            merchant_name: last_tx.merchant_name.clone(),
            category_id: last_tx.category_id.clone(),
            account_id: Some(last_tx.account_id.clone()),
            cadence,
            expected_amount_cents: baseline_amount_cents,
            last_amount_cents,
            next_expected_date,
            status,
            price_change_pct,
            created_at: now_str.clone(),
            updated_at: now_str.clone(),
        });

        let _ = intervals.pop();
    }

    results.sort_by(|a, b| {
        a.next_expected_date
            .cmp(&b.next_expected_date)
            .then_with(|| a.merchant_name.cmp(&b.merchant_name))
    });

    results
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_tx(id: &str, date: &str, merchant: &str, amount_cents: i64) -> Transaction {
        Transaction {
            id: id.to_string(),
            account_id: "acct-cc".to_string(),
            external_id: None,
            fingerprint: format!("fp-{id}"),
            posted_date: date.to_string(),
            authorized_date: None,
            amount_cents,
            currency: "USD".to_string(),
            raw_name: merchant.to_string(),
            merchant_name: merchant.to_string(),
            category_id: Some("cat-subs".to_string()),
            notes: String::new(),
            is_pending: false,
            is_reviewed: true,
            is_hidden: false,
            is_transfer: false,
            transfer_pair_id: None,
            parent_transaction_id: None,
            ai_confidence: None,
            ai_provider_id: None,
            ai_suggested_category_id: None,
            ai_scores: None,
            ai_privacy_scope: None,
            ai_latency_ms: None,
            provider_category: None,
            payment_channel: None,
            user_locked_category: false,
            tag_ids: Vec::new(),
            created_at: "2026-01-01T00:00:00Z".to_string(),
            updated_at: "2026-01-01T00:00:00Z".to_string(),
        }
    }

    #[test]
    fn detects_monthly_subscription_with_price_hike_and_next_date() {
        let txs = vec![
            make_tx("n1", "2026-08-15", "Netflix", -1549),
            make_tx("n2", "2026-09-15", "Netflix", -1549),
            make_tx("n3", "2026-10-15", "Netflix", -1549),
            make_tx("n4", "2026-11-15", "Netflix", -1549),
            make_tx("n5", "2026-12-15", "Netflix", -1799),
            // Annual subscription (2 occurrences)
            make_tx("p1", "2025-11-20", "Amazon Prime", -13900),
            make_tx("p2", "2026-11-20", "Amazon Prime", -13900),
            // Weekly with wildly varying amounts (groceries) should NOT be flagged as fixed recurring
            make_tx("g1", "2026-11-10", "Trader Joes", -4200),
            make_tx("g2", "2026-11-17", "Trader Joes", -13800),
            make_tx("g3", "2026-11-24", "Trader Joes", -2900),
            make_tx("g4", "2026-12-01", "Trader Joes", -16500),
        ];

        let as_of = NaiveDate::from_ymd_opt(2026, 12, 16).unwrap();
        let series = detect_recurring_series(&txs, as_of);

        let netflix = series
            .iter()
            .find(|s| s.merchant_name == "Netflix")
            .expect("Netflix detected");
        assert_eq!(netflix.cadence, RecurringCadence::Monthly);
        assert_eq!(netflix.status, RecurringStatus::PriceHike);
        assert_eq!(netflix.expected_amount_cents, -1549);
        assert_eq!(netflix.last_amount_cents, -1799);
        assert_eq!(netflix.next_expected_date, "2027-01-15");
        assert!(netflix.price_change_pct.unwrap() > 15.0);

        let prime = series
            .iter()
            .find(|s| s.merchant_name == "Amazon Prime")
            .expect("Amazon Prime detected");
        assert_eq!(prime.cadence, RecurringCadence::Annual);
        assert_eq!(prime.status, RecurringStatus::Active);
        assert_eq!(prime.next_expected_date, "2027-11-20");

        assert!(
            !series.iter().any(|s| s.merchant_name == "Trader Joes"),
            "highly variable grocery trips should not be flagged as fixed recurring bills"
        );
    }
}
