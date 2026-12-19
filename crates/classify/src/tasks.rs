//! Finance decision tasks built on `DecisionProvider`:
//! - `categorize_transaction` (respecting deterministic rules and `user_locked_category`)
//! - `confirm_duplicate_or_transfer` (`yes_no`)
//! - `score_anomaly` (`score`)

use crate::{
    build_category_criteria, select_candidate_categories, ClassifyError, DecisionProvider,
    TransactionAccountContext,
};
use chrono::NaiveDate;
use hearth_core::types::{
    AccountType, Category, DecisionKind, DecisionRequest, DecisionResponse, Transaction,
};

/// Result of running AI categorization on a single transaction.
#[derive(Debug, Clone, PartialEq)]
pub enum CategorizationOutcome {
    /// Transaction has `user_locked_category == true`; AI was not invoked.
    SkippedUserLocked,
    /// A deterministic rule already matched this transaction; AI was not invoked.
    SkippedRuleMatched,
    /// Confidence met or exceeded `auto_apply_threshold`.
    AutoApplied {
        category_id: String,
        confidence: f64,
        provider_id: String,
        response: DecisionResponse,
    },
    /// Confidence was below `auto_apply_threshold`; route to Triage Queue.
    NeedsTriage {
        suggested_category_id: String,
        confidence: f64,
        provider_id: String,
        response: DecisionResponse,
    },
}

fn format_cents(cents: i64) -> String {
    let abs = cents.unsigned_abs();
    let sign = if cents < 0 { "-" } else { "+" };
    format!("{sign}${}.{:02}", abs / 100, abs % 100)
}

/// Runs AI categorization on `tx` ONLY when no deterministic rule matched
/// (`rule_matched == false`) and `!tx.user_locked_category`.
pub async fn categorize_transaction(
    provider: &dyn DecisionProvider,
    tx: &Transaction,
    categories: &[Category],
    rule_matched: bool,
    auto_apply_threshold: f64,
) -> Result<CategorizationOutcome, ClassifyError> {
    categorize_transaction_with_context(
        provider,
        tx,
        None,
        categories,
        rule_matched,
        auto_apply_threshold,
    )
    .await
}

/// Runs AI categorization with optional account metadata (`account_type`, `institution_name`),
/// direction-aware candidate filtering, duplicate alias deduplication, and rich category criteria.
pub async fn categorize_transaction_with_context(
    provider: &dyn DecisionProvider,
    tx: &Transaction,
    account_ctx: Option<&TransactionAccountContext>,
    categories: &[Category],
    rule_matched: bool,
    auto_apply_threshold: f64,
) -> Result<CategorizationOutcome, ClassifyError> {
    if tx.user_locked_category {
        return Ok(CategorizationOutcome::SkippedUserLocked);
    }
    if rule_matched {
        return Ok(CategorizationOutcome::SkippedRuleMatched);
    }

    let candidate_cats = select_candidate_categories(tx, account_ctx, categories);
    if candidate_cats.is_empty() {
        return Err(ClassifyError::InvalidRequest(
            "no candidate categories available for classification".to_string(),
        ));
    }

    let labels: Vec<String> = candidate_cats.iter().map(|c| c.name.clone()).collect();
    let label_criteria = build_category_criteria(&candidate_cats);

    let acct_type = account_ctx.and_then(|a| a.account_type);
    let direction_label = match (tx.amount_cents < 0, acct_type) {
        (true, Some(AccountType::Credit)) => "Credit Card Purchase (Outflow)",
        (false, Some(AccountType::Credit)) => "Credit Card Payment or Refund (Inflow)",
        (true, _) => "Debit / Expense (Outflow)",
        (false, _) => "Deposit / Credit (Inflow)",
    };

    let mut prompt = format!(
        "Direction: {} | Merchant: {} | Raw: {} | Amount: {} | Date: {}",
        direction_label,
        tx.merchant_name,
        tx.raw_name,
        format_cents(tx.amount_cents),
        tx.posted_date,
    );
    if let Some(ctx) = account_ctx {
        let mut parts = Vec::new();
        if let Some(t) = ctx.account_type {
            parts.push(t.as_str().to_string());
        }
        if let Some(inst) = ctx
            .institution_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            parts.push(inst.to_string());
        }
        if !parts.is_empty() {
            prompt.push_str(&format!(" | Account: {}", parts.join(" / ")));
        }
    }
    if let Some(ref pcat) = tx.provider_category {
        if !pcat.trim().is_empty() {
            prompt.push_str(&format!(" | BankCategory: {}", pcat.trim()));
        }
    }
    if let Some(ref chan) = tx.payment_channel {
        if !chan.trim().is_empty() {
            prompt.push_str(&format!(" | Channel: {}", chan.trim()));
        }
    }
    if !tx.notes.trim().is_empty() {
        prompt.push_str(&format!(" | Notes: {}", tx.notes.trim()));
    }

    let req = DecisionRequest {
        task: "categorize_transaction".to_string(),
        kind: DecisionKind::Choice,
        prompt,
        labels,
        context: serde_json::json!({
            "account_id": tx.account_id,
            "account_type": acct_type.map(|t| t.as_str()),
            "amount_cents": tx.amount_cents,
            "currency": tx.currency,
            "is_pending": tx.is_pending,
            "label_criteria": label_criteria,
        }),
    };

    let response = provider.decide(&req).await?;
    let matched_cat = candidate_cats
        .iter()
        .find(|c| c.name.eq_ignore_ascii_case(&response.label))
        .ok_or_else(|| {
            ClassifyError::InvalidResponse(format!(
                "provider returned unknown category label '{}'",
                response.label
            ))
        })?;

    if response.confidence >= auto_apply_threshold {
        Ok(CategorizationOutcome::AutoApplied {
            category_id: matched_cat.id.clone(),
            confidence: response.confidence,
            provider_id: response.provider_id.clone(),
            response,
        })
    } else {
        Ok(CategorizationOutcome::NeedsTriage {
            suggested_category_id: matched_cat.id.clone(),
            confidence: response.confidence,
            provider_id: response.provider_id.clone(),
            response,
        })
    }
}

/// Runs a `yes_no` decision check to confirm whether two transactions are a
/// duplicate or an internal transfer pair.
pub async fn confirm_duplicate_or_transfer(
    provider: &dyn DecisionProvider,
    tx_a: &Transaction,
    tx_b: &Transaction,
    check_kind: &str,
) -> Result<DecisionResponse, ClassifyError> {
    let days_apart = match (
        NaiveDate::parse_from_str(&tx_a.posted_date, "%Y-%m-%d"),
        NaiveDate::parse_from_str(&tx_b.posted_date, "%Y-%m-%d"),
    ) {
        (Ok(da), Ok(db)) => (db - da).num_days().abs(),
        _ => 999,
    };

    let prompt = format!(
        "Check: {check_kind} | TxA: {} ({}, {}) on {} | TxB: {} ({}, {}) on {} | DaysApart: {}",
        tx_a.merchant_name,
        tx_a.raw_name,
        format_cents(tx_a.amount_cents),
        tx_a.posted_date,
        tx_b.merchant_name,
        tx_b.raw_name,
        format_cents(tx_b.amount_cents),
        tx_b.posted_date,
        days_apart
    );

    let req = DecisionRequest {
        task: "confirm_duplicate_or_transfer".to_string(),
        kind: DecisionKind::YesNo,
        prompt,
        labels: vec!["yes".to_string(), "no".to_string()],
        context: serde_json::json!({
            "check_kind": check_kind,
            "same_account": tx_a.account_id == tx_b.account_id,
            "same_amount": tx_a.amount_cents == tx_b.amount_cents,
            "opposite_sign": tx_a.amount_cents == -tx_b.amount_cents,
            "days_apart": days_apart,
        }),
    };

    provider.decide(&req).await
}

/// Scores whether `tx` is an unusual spend anomaly or potential double-charge
/// compared against its merchant/category historical average.
pub async fn score_anomaly(
    provider: &dyn DecisionProvider,
    tx: &Transaction,
    historical_avg_cents: i64,
    historical_count: u32,
) -> Result<DecisionResponse, ClassifyError> {
    let prompt = format!(
        "Merchant: {} | Amount: {} | HistoricalAvg: {} (n={}) | Date: {}",
        tx.merchant_name,
        format_cents(tx.amount_cents),
        format_cents(historical_avg_cents),
        historical_count,
        tx.posted_date
    );

    let req = DecisionRequest {
        task: "score_anomaly".to_string(),
        kind: DecisionKind::Score,
        prompt,
        labels: vec!["normal".to_string(), "anomaly".to_string()],
        context: serde_json::json!({
            "amount_cents": tx.amount_cents,
            "historical_avg_cents": historical_avg_cents,
            "historical_count": historical_count,
        }),
    };

    provider.decide(&req).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::MockDecisionProvider;

    fn sample_categories() -> Vec<Category> {
        vec![
            Category {
                id: "cat-coffee".to_string(),
                group_name: "Food".to_string(),
                name: "Coffee & Cafes".to_string(),
                icon: "coffee".to_string(),
                color: "#d9a066".to_string(),
                is_income: false,
                is_transfer: false,
                is_system: false,
                sort_order: 1,
            },
            Category {
                id: "cat-dining".to_string(),
                group_name: "Food".to_string(),
                name: "Dining".to_string(),
                icon: "utensils".to_string(),
                color: "#e06c75".to_string(),
                is_income: false,
                is_transfer: false,
                is_system: false,
                sort_order: 2,
            },
            Category {
                id: "cat-groceries".to_string(),
                group_name: "Food".to_string(),
                name: "Groceries".to_string(),
                icon: "cart".to_string(),
                color: "#98c379".to_string(),
                is_income: false,
                is_transfer: false,
                is_system: false,
                sort_order: 3,
            },
            Category {
                id: "cat-transfer".to_string(),
                group_name: "Transfers".to_string(),
                name: "Transfer".to_string(),
                icon: "arrows".to_string(),
                color: "#7b889e".to_string(),
                is_income: false,
                is_transfer: true,
                is_system: true,
                sort_order: 99,
            },
        ]
    }

    fn sample_tx(id: &str, merchant: &str, amount_cents: i64, locked: bool) -> Transaction {
        Transaction {
            id: id.to_string(),
            account_id: "acct-1".to_string(),
            external_id: None,
            fingerprint: format!("fp-{id}"),
            posted_date: "2026-12-12".to_string(),
            authorized_date: None,
            amount_cents,
            currency: "USD".to_string(),
            raw_name: merchant.to_string(),
            merchant_name: merchant.to_string(),
            category_id: None,
            notes: String::new(),
            is_pending: false,
            is_reviewed: false,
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
            user_locked_category: locked,
            tag_ids: Vec::new(),
            created_at: "2026-12-12T00:00:00Z".to_string(),
            updated_at: "2026-12-12T00:00:00Z".to_string(),
        }
    }

    #[tokio::test]
    async fn categorization_respects_user_locked_and_rule_matched_guards() {
        let provider = MockDecisionProvider::default();
        let cats = sample_categories();

        let locked_tx = sample_tx("t1", "Blue Bottle Coffee", -650, true);
        let res = categorize_transaction(&provider, &locked_tx, &cats, false, 0.85)
            .await
            .unwrap();
        assert_eq!(res, CategorizationOutcome::SkippedUserLocked);

        let normal_tx = sample_tx("t2", "Blue Bottle Coffee", -650, false);
        let res_rule = categorize_transaction(&provider, &normal_tx, &cats, true, 0.85)
            .await
            .unwrap();
        assert_eq!(res_rule, CategorizationOutcome::SkippedRuleMatched);

        let res_auto = categorize_transaction(&provider, &normal_tx, &cats, false, 0.85)
            .await
            .unwrap();
        assert!(matches!(
            res_auto,
            CategorizationOutcome::AutoApplied { ref category_id, .. } if category_id == "cat-coffee"
        ));

        // Ambiguous merchant routes to Triage Queue.
        let ambig_tx = sample_tx("t3", "Mystery Corner Store 99", -2400, false);
        let res_triage = categorize_transaction(&provider, &ambig_tx, &cats, false, 0.85)
            .await
            .unwrap();
        assert!(matches!(
            res_triage,
            CategorizationOutcome::NeedsTriage { confidence, .. } if confidence < 0.85
        ));
    }

    #[tokio::test]
    async fn confirm_transfer_and_score_anomaly_tasks() {
        let provider = MockDecisionProvider::default();
        let tx_a = sample_tx("a", "Chase Autopay", -50000, false);
        let mut tx_b = sample_tx("b", "Payment Received", 50000, false);
        tx_b.account_id = "acct-2".to_string();

        let dup_resp = confirm_duplicate_or_transfer(&provider, &tx_a, &tx_b, "transfer")
            .await
            .unwrap();
        assert_eq!(dup_resp.label, "yes");
        assert!(dup_resp.confidence >= 0.85);

        let spike_tx = sample_tx("s", "PG&E Utility", -45000, false);
        let anom_resp = score_anomaly(&provider, &spike_tx, -12000, 12).await.unwrap();
        assert_eq!(anom_resp.label, "anomaly");
        assert!(anom_resp.confidence >= 0.85);
    }
}
