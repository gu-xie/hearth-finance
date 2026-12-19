//! High-precision deterministic pre-AI transaction classification and rich
//! per-category decision criteria for `DecisionProvider` models.

use hearth_core::types::{AccountType, Category, Transaction};
use std::collections::BTreeMap;

/// Account metadata passed alongside a transaction for accurate classification.
#[derive(Debug, Clone, Default)]
pub struct TransactionAccountContext {
    pub account_type: Option<AccountType>,
    pub institution_name: Option<String>,
    pub account_name: Option<String>,
}

/// High-confidence deterministic match resolved without invoking an AI model.
#[derive(Debug, Clone, PartialEq)]
pub struct DeterministicMatch {
    pub category_id: String,
    pub mark_transfer: bool,
    pub confidence: f64,
    pub provider_id: &'static str,
}

fn find_category_by_ids_or_names<'a>(
    categories: &'a [Category],
    preferred_ids: &[&str],
    name_needles: &[&str],
) -> Option<&'a Category> {
    for id in preferred_ids {
        if let Some(c) = categories.iter().find(|c| c.id == *id) {
            return Some(c);
        }
    }
    for needle in name_needles {
        let needle_lc = needle.to_ascii_lowercase();
        if let Some(c) = categories
            .iter()
            .find(|c| c.name.to_ascii_lowercase() == needle_lc)
        {
            return Some(c);
        }
    }
    for needle in name_needles {
        let needle_lc = needle.to_ascii_lowercase();
        if let Some(c) = categories
            .iter()
            .find(|c| c.name.to_ascii_lowercase().contains(&needle_lc))
        {
            return Some(c);
        }
    }
    None
}

fn is_options_trade(text: &str) -> bool {
    let trimmed = text.trim();
    let starts_trade = trimmed.starts_with("buy ") || trimmed.starts_with("sell ");
    starts_trade
        && (trimmed.contains(" call ") || trimmed.contains(" put "))
        && trimmed.contains("strike")
}

fn is_share_trade(text: &str) -> bool {
    let trimmed = text.trim();
    let starts_trade = trimmed.starts_with("buy ") || trimmed.starts_with("sell ");
    starts_trade && trimmed.contains("shares of ")
}

fn is_brokerage_institution(inst: &str) -> bool {
    let l = inst.to_ascii_lowercase();
    l.contains("robinhood")
        || l.contains("schwab")
        || l.contains("vanguard")
        || l.contains("fidelity")
        || l.contains("etrade")
        || l.contains("e*trade")
        || l.contains("webull")
        || l.contains("interactive brokers")
        || l.contains("ibkr")
        || l.contains("merrill")
}

fn looks_like_security_name(raw_lc: &str) -> bool {
    raw_lc.contains(" etf")
        || raw_lc.ends_with("etf")
        || raw_lc.contains("index adm")
        || raw_lc.contains("index fund")
        || raw_lc.contains("yield index")
        || raw_lc.contains("mutual fund")
        || raw_lc.contains("class a")
        || raw_lc.contains("class b")
        || raw_lc.contains("pbc class")
        || raw_lc.contains("ultrapro")
        || raw_lc.contains("hldgs ltd")
        || raw_lc.contains("trust etf")
}

/// Runs high-precision deterministic classification for unambiguous financial
/// mechanics (brokerage/options trades, credit card payments, bank transfers,
/// payroll, bank interest/dividends, fee reimbursements, and explicit Plaid/Teller
/// upstream category hints).
pub fn classify_deterministic(
    tx: &Transaction,
    acct: Option<&TransactionAccountContext>,
    categories: &[Category],
) -> Option<DeterministicMatch> {
    let merchant_lc = tx.merchant_name.trim().to_ascii_lowercase();
    let raw_lc = tx.raw_name.trim().to_ascii_lowercase();
    let combined = format!("{merchant_lc} {raw_lc}");
    let acct_type = acct.and_then(|a| a.account_type);
    let inst_lc = acct
        .and_then(|a| a.institution_name.as_deref())
        .unwrap_or("")
        .to_ascii_lowercase();

    // 1. Options & equity share trades -> Investments (excluded from Spend/Income via is_transfer).
    if is_options_trade(&merchant_lc)
        || is_options_trade(&raw_lc)
        || is_share_trade(&merchant_lc)
        || is_share_trade(&raw_lc)
    {
        if let Some(cat) = find_category_by_ids_or_names(
            categories,
            &["cat-investments", "cat-transfer"],
            &["investments", "investment", "transfer"],
        ) {
            return Some(DeterministicMatch {
                category_id: cat.id.clone(),
                mark_transfer: true,
                confidence: 0.99,
                provider_id: "deterministic:investment-trade",
            });
        }
    }

    // 2. Explicit interest, dividends, and stock lending inflows -> Interest & Dividends.
    // Guard against ETF/fund names containing "dividend" (e.g. "SCHWAB U.S. DIVIDEND EQUITY ETF")
    // unless an explicit dividend payout phrase is present.
    if tx.amount_cents > 0 {
        let is_explicit_div_payout = combined.contains("cash dividend")
            || combined.contains("qualified dividend")
            || combined.contains("ordinary dividend")
            || combined.contains("dividend paid")
            || combined.contains("dividend credit")
            || combined.contains("div reinvest");
        let is_security_etf_name = looks_like_security_name(&raw_lc) && !is_explicit_div_payout;
        let is_interest_or_div = !is_security_etf_name
            && (combined.contains("monthly interest paid")
                || combined.contains("interest earned")
                || combined.contains("interest paid")
                || combined.contains("interest income")
                || combined.contains("interest from ")
                || combined.contains("bank int ")
                || combined.contains("apy interest")
                || combined.contains("stock lending")
                || is_explicit_div_payout
                || merchant_lc == "dividend"
                || merchant_lc.contains("dividend")
                || raw_lc.contains("dividend"));
        if is_interest_or_div {
            if let Some(cat) = find_category_by_ids_or_names(
                categories,
                &["cat-interest"],
                &["interest & dividends", "dividends", "interest"],
            ) {
                return Some(DeterministicMatch {
                    category_id: cat.id.clone(),
                    mark_transfer: false,
                    confidence: 0.98,
                    provider_id: "deterministic:interest-dividend",
                });
            }
        }
    }

    // 3. Explicit bank/brokerage transfers & ATM cash movements -> Transfer.
    let is_explicit_transfer = combined.contains("transfer from ")
        || combined.contains("transfer to ")
        || combined.contains("online transfer")
        || combined.contains("internal transfer")
        || combined.contains("ach transfer")
        || combined.contains("wire transfer")
        || combined.contains("betterment transfer")
        || combined.contains("external withdrawal")
        || combined.contains("external deposit")
        || combined.contains("atm withdrawal")
        || combined.contains("atm cash deposit")
        || merchant_lc == "cash deposit"
        || merchant_lc == "atm"
        || merchant_lc == "withdrawal"
        || raw_lc.starts_with("withdrawal ");
    if is_explicit_transfer {
        if let Some(cat) = find_category_by_ids_or_names(
            categories,
            &["cat-transfer"],
            &["transfer", "internal transfer"],
        ) {
            return Some(DeterministicMatch {
                category_id: cat.id.clone(),
                mark_transfer: true,
                confidence: 0.97,
                provider_id: "deterministic:transfer",
            });
        }
    }

    // 4. Credit card payments (both card-side inflows/reversals and checking-side outflows).
    let is_credit_account = acct_type == Some(AccountType::Credit);
    let is_cc_payment_on_card = is_credit_account
        && (combined.contains("automatic payment")
            || combined.contains("autopay pymt")
            || combined.contains("autopay payment")
            || combined.contains("mobile pymt")
            || combined.contains("online payment")
            || combined.contains("payment - thank")
            || combined.contains("payment thank you")
            || combined.contains("returned mobile ach payment")
            || combined.contains("returned payment")
            || (tx.amount_cents > 0 && merchant_lc == "payment"));

    let is_cc_payment_from_bank = !is_credit_account
        && tx.amount_cents < 0
        && (combined.contains("crcardpmt")
            || combined.contains("credit card")
            || combined.contains("card ending in")
            || combined.contains("card online payment")
            || combined.contains("amz_storecrd_pmt")
            || combined.contains("applecard gsbank")
            || combined.contains("nordstrom pymt")
            || combined.contains("ccb payment")
            || combined.contains("american express ach pmt")
            || combined.contains("wf consumer auto pay")
            || combined.contains("paypal_credit")
            || combined.contains("citi card online payment")
            || combined.contains("capital one autopay")
            || combined.contains("discover e-payment"));

    if is_cc_payment_on_card || is_cc_payment_from_bank {
        if let Some(cat) = find_category_by_ids_or_names(
            categories,
            &["cat-cc-payment", "cat-transfer"],
            &["credit card payment", "transfer"],
        ) {
            return Some(DeterministicMatch {
                category_id: cat.id.clone(),
                mark_transfer: true,
                confidence: 0.98,
                provider_id: "deterministic:cc-payment",
            });
        }
    }

    // 5. Securities/ETF activity on brokerage accounts (e.g. Schwab/Robinhood equity fills).
    let is_non_card_brokerage = acct_type == Some(AccountType::Investment)
        || (acct_type != Some(AccountType::Credit)
            && is_brokerage_institution(&inst_lc)
            && (looks_like_security_name(&raw_lc)
                || raw_lc.ends_with(" inc")
                || raw_lc.ends_with(" corp")
                || raw_lc.ends_with(" ltd f")));
    if is_non_card_brokerage && !combined.contains("fee") && !combined.contains("surcharge") {
        if let Some(cat) = find_category_by_ids_or_names(
            categories,
            &["cat-investments", "cat-transfer"],
            &["investments", "investment", "transfer"],
        ) {
            return Some(DeterministicMatch {
                category_id: cat.id.clone(),
                mark_transfer: true,
                confidence: 0.96,
                provider_id: "deterministic:brokerage-security",
            });
        }
    }

    // 6. Bank fee reimbursements (ATM / international fee credits should not inflate income).
    if tx.amount_cents > 0
        && (combined.contains("atm fee reimbursement")
            || (merchant_lc.contains("international fee") && raw_lc == "credit")
            || combined.contains("fee reimbursement"))
    {
        if let Some(cat) = find_category_by_ids_or_names(
            categories,
            &["cat-transfer"],
            &["transfer", "internal transfer"],
        ) {
            return Some(DeterministicMatch {
                category_id: cat.id.clone(),
                mark_transfer: true,
                confidence: 0.94,
                provider_id: "deterministic:fee-reimbursement",
            });
        }
    }

    // 7. Payroll & direct deposit inflows on depository accounts -> Paycheck.
    if tx.amount_cents > 0 && !is_credit_account {
        let is_payroll = combined.contains("payroll")
            || combined.contains("direct-pay")
            || combined.contains("direct deposit")
            || combined.contains("dir dep")
            || combined.contains("salary");
        if is_payroll {
            if let Some(cat) = find_category_by_ids_or_names(
                categories,
                &["cat-paycheck"],
                &["paycheck", "salary", "income"],
            ) {
                return Some(DeterministicMatch {
                    category_id: cat.id.clone(),
                    mark_transfer: false,
                    confidence: 0.97,
                    provider_id: "deterministic:payroll",
                });
            }
        }
    }

    // 8. Upstream Plaid/Teller category hint mapping when available.
    if let Some(hint) = tx
        .provider_category
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if let Some(matched) = map_provider_category_hint(hint, tx.amount_cents, categories) {
            return Some(matched);
        }
    }

    None
}

fn map_provider_category_hint(
    hint: &str,
    amount_cents: i64,
    categories: &[Category],
) -> Option<DeterministicMatch> {
    let upper = hint.to_ascii_uppercase();
    let (ids, names, mark_transfer): (&[&str], &[&str], bool) = if upper.contains("CREDIT_CARD_PAYMENT") {
        (&["cat-cc-payment", "cat-transfer"], &["credit card payment", "transfer"], true)
    } else if upper.starts_with("TRANSFER_IN") || upper.starts_with("TRANSFER_OUT") {
        (&["cat-transfer"], &["transfer"], true)
    } else if upper.contains("INCOME_WAGES") && amount_cents > 0 {
        (&["cat-paycheck"], &["paycheck", "salary"], false)
    } else if (upper.contains("INCOME_DIVIDENDS") || upper.contains("INCOME_INTEREST")) && amount_cents > 0 {
        (&["cat-interest"], &["interest & dividends"], false)
    } else if upper.contains("GROCERIES") || upper == "GROCERIES" {
        (&["cat-groceries"], &["groceries"], false)
    } else if upper.contains("COFFEE") {
        (&["cat-coffee", "cat-dining"], &["coffee & cafes", "dining"], false)
    } else if upper.contains("RESTAURANT") || upper.contains("FAST_FOOD") || upper == "DINING" {
        (&["cat-dining"], &["dining", "restaurants"], false)
    } else if upper.contains("MORTGAGE") || upper.contains("RENT_AND_UTILITIES_RENT") {
        (&["cat-housing", "cat-mortgage"], &["housing & mortgage", "mortgage"], false)
    } else if upper.contains("GAS_AND_ELECTRICITY")
        || upper.contains("WATER")
        || upper.contains("SEWAGE")
        || upper == "UTILITIES"
    {
        (&["cat-utilities"], &["utilities"], false)
    } else if upper.contains("INTERNET_AND_CABLE") || upper.contains("TELEPHONE") {
        (&["cat-internet", "cat-utilities"], &["internet & phone", "utilities"], false)
    } else if upper.contains("FLIGHTS") || upper.contains("LODGING") || upper.starts_with("TRAVEL") {
        (&["cat-travel"], &["travel"], false)
    } else if upper.contains("GAS")
        || upper.contains("TOLLS")
        || upper.contains("TAXIS")
        || upper.contains("RIDE_SHARES")
        || upper.contains("PUBLIC_TRANSIT")
        || upper.contains("PARKING")
        || upper.starts_with("TRANSPORTATION")
    {
        (&["cat-transport", "cat-transit"], &["auto & transit", "gas & transit"], false)
    } else if upper.contains("GYMS_AND_FITNESS") || upper.starts_with("MEDICAL") {
        (&["cat-health", "cat-fitness"], &["health & fitness", "fitness"], false)
    } else if upper.starts_with("ENTERTAINMENT") {
        (&["cat-entertainment"], &["entertainment"], false)
    } else {
        return None;
    };

    let cat = find_category_by_ids_or_names(categories, ids, names)?;
    Some(DeterministicMatch {
        category_id: cat.id.clone(),
        mark_transfer: mark_transfer || cat.is_transfer,
        confidence: 0.92,
        provider_id: "deterministic:provider-category",
    })
}

/// Filters and deduplicates candidate categories for AI classification so:
/// - Outflows never compete with income categories (`Paycheck`, `Interest & Dividends`).
/// - Credit-card inflows exclude `Paycheck` (only refunds or `Credit Card Payment`).
/// - Transfer categories (`Transfer`, `Credit Card Payment`, `Investments`) are included
///   when relevant instead of being stripped out unconditionally.
/// - Duplicate legacy system category pairs (`cat-transport` vs `cat-transit`,
///   `cat-health` vs `cat-fitness`, `cat-housing` vs `cat-mortgage`) don't split
///   probability mass in half.
pub fn select_candidate_categories<'a>(
    tx: &Transaction,
    acct: Option<&TransactionAccountContext>,
    categories: &'a [Category],
) -> Vec<&'a Category> {
    let acct_type = acct.and_then(|a| a.account_type);
    let is_outflow = tx.amount_cents < 0;
    let is_credit = acct_type == Some(AccountType::Credit);

    let has_cat_transport = categories.iter().any(|c| c.id == "cat-transport");
    let has_cat_health = categories.iter().any(|c| c.id == "cat-health");
    let has_cat_housing = categories.iter().any(|c| c.id == "cat-housing");

    let filtered: Vec<&Category> = categories
        .iter()
        .filter(|c| {
            // Suppress duplicate legacy demo aliases when the canonical default exists.
            if c.id == "cat-transit" && has_cat_transport {
                return false;
            }
            if c.id == "cat-fitness" && has_cat_health {
                return false;
            }
            if c.id == "cat-mortgage" && has_cat_housing {
                return false;
            }

            if is_outflow {
                // Expenses/outflows are never Paycheck or Interest & Dividends.
                if c.is_income {
                    return false;
                }
                // On credit cards, outflows are spending (not CC payments or brokerage investments).
                if is_credit && c.is_transfer {
                    return false;
                }
                true
            } else {
                // Inflows on a credit card are either a CC payment or a refund to an expense category,
                // never a Paycheck.
                !(is_credit && c.id == "cat-paycheck")
            }
        })
        .collect();

    if filtered.len() >= 2 {
        filtered
    } else {
        categories.iter().collect()
    }
}

/// Builds concise, non-overlapping semantic criteria for each category label so
/// decision models (`gemini-decision-2`, `jev-latest`, logprob) calibrate cleanly.
pub fn build_category_criteria(candidates: &[&Category]) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    for cat in candidates {
        map.insert(cat.name.clone(), criterion_for_category(cat));
    }
    map
}

fn criterion_for_category(cat: &Category) -> String {
    let name_lc = cat.name.to_ascii_lowercase();
    let desc = match name_lc.as_str() {
        "subscriptions" => {
            "Recurring software, SaaS, cloud hosting, developer/AI tools, domains, streaming, digital apps, and online memberships (e.g. Cloudflare, OpenAI, Grok, Google One, Google Cloud, Zoom, 1Password, Apple.com/bill, Netflix, Spotify, Monarch, Whop, LuxAlgo, Unusual Whales). Not residential ISP/cell carrier bills or gym memberships."
        }
        "internet & phone" => {
            "Residential home internet/cable ISP and mobile phone carrier bills only (e.g. Comcast, Xfinity, AT&T, Verizon, T-Mobile, Fiber ISP). Not cloud hosting, SaaS, or software subscriptions."
        }
        "dining" | "dining & restaurants" => {
            "Restaurants, fast food, takeout, diners, bakeries, pastry/dessert shops, food courts, and food delivery apps (e.g. DoorDash, Uber Eats, tacos, sushi, noodles, dumplings, deli, kitchen, grill, pretzels). Includes restaurant refunds."
        }
        "coffee & cafes" => {
            "Coffee shops, espresso bars, cafes, and tea/boba/matcha shops (e.g. Starbucks, Blue Bottle, Highlands Coffee, Chagee, boba tea)."
        }
        "groceries" => {
            "Supermarkets, grocery stores, warehouse clubs, and specialty/Asian food markets (e.g. Whole Foods, Trader Joe's, Costco, Kroger, Safeway, H Mart, supermarket, market, gourmet grocery)."
        }
        "auto & transit" | "gas & transit" | "transit & fuel" => {
            "Gas stations, highway tolls (EZ Tag, FasTrak, E-ZPass), rideshare and taxis (Uber, Lyft, Grab), public transit, parking, auto parts/repair (AutoZone), and auto loan payments."
        }
        "travel" => {
            "Airlines, flights, baggage fees, hotels, resorts, Airbnb, travel eSIMs, airport lounges, TSA PreCheck/Global Entry/Trusted Traveler, car rentals, and international travel services."
        }
        "health & fitness" => {
            "Gyms, fitness memberships and equipment subscriptions (Peloton, Equinox, ClassPass), doctors, dentists, pharmacies, medical clinics, and wellness."
        }
        "fitness" => "Gyms, workout studios, and fitness memberships (Peloton, Equinox).",
        "personal care" => "Spas, salons, haircuts, massages, skincare, cosmetics, and grooming.",
        "housing & mortgage" | "mortgage" => {
            "Rent, mortgage payments (Truist, Wells Fargo Home Mortgage), HOA dues, property taxes, and home insurance."
        }
        "utilities" => {
            "Electricity, natural gas, water, sewer, municipal utility districts (MUD), trash, and home energy utilities (e.g. Reliant Energy, SiEnergy, PG&E)."
        }
        "home & household" => {
            "Home improvement, hardware stores (Home Depot, Lowe's), furniture, appliances, garden, and household supplies."
        }
        "shopping" => {
            "General retail, department stores, clothing/apparel, footwear, sporting goods, electronics, online retail, and shipping/postal services (Target, Amazon, Apple Store, Under Armour, Dick's Sporting Goods, Muji, UPS, PostalAnnex)."
        }
        "entertainment" => {
            "Movies, concerts, arcades, video games (Nintendo, Steam), amusement/entertainment networks, museums, hobbies, and live events."
        }
        "paycheck" => "Employer payroll, salary, wages, direct deposit compensation, and bonuses.",
        "interest & dividends" => {
            "Bank savings interest, stock dividends, ETF distributions, and stock lending income."
        }
        "credit card payment" => {
            "Payments toward a credit card balance, autopay, mobile payment, or returned credit card payment."
        }
        "transfer" | "internal transfer" => {
            "Account-to-account transfers, brokerage cash transfers, Zelle/Venmo peer transfers, ATM withdrawals/deposits, and bank fee reimbursements."
        }
        "investments" => {
            "Stock, ETF, options (calls/puts), mutual fund, or crypto buys and sells in brokerage accounts."
        }
        _ => "",
    };

    if desc.is_empty() {
        format!(
            "Transactions belonging to category '{}' under group '{}'.",
            cat.name, cat.group_name
        )
    } else {
        desc.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_categories() -> Vec<Category> {
        vec![
            Category {
                id: "cat-paycheck".into(),
                group_name: "Income".into(),
                name: "Paycheck".into(),
                icon: "briefcase".into(),
                color: "#22c55e".into(),
                is_income: true,
                is_transfer: false,
                is_system: true,
                sort_order: 1,
            },
            Category {
                id: "cat-interest".into(),
                group_name: "Income".into(),
                name: "Interest & Dividends".into(),
                icon: "trending-up".into(),
                color: "#10b981".into(),
                is_income: true,
                is_transfer: false,
                is_system: true,
                sort_order: 2,
            },
            Category {
                id: "cat-transfer".into(),
                group_name: "Transfers".into(),
                name: "Transfer".into(),
                icon: "repeat".into(),
                color: "#64748b".into(),
                is_income: false,
                is_transfer: true,
                is_system: true,
                sort_order: 5,
            },
            Category {
                id: "cat-cc-payment".into(),
                group_name: "Transfers".into(),
                name: "Credit Card Payment".into(),
                icon: "credit-card".into(),
                color: "#64748b".into(),
                is_income: false,
                is_transfer: true,
                is_system: true,
                sort_order: 6,
            },
            Category {
                id: "cat-investments".into(),
                group_name: "Transfers".into(),
                name: "Investments".into(),
                icon: "trending-up".into(),
                color: "#6366f1".into(),
                is_income: false,
                is_transfer: true,
                is_system: true,
                sort_order: 7,
            },
            Category {
                id: "cat-dining".into(),
                group_name: "Food & Dining".into(),
                name: "Dining".into(),
                icon: "utensils".into(),
                color: "#fb923c".into(),
                is_income: false,
                is_transfer: false,
                is_system: true,
                sort_order: 11,
            },
            Category {
                id: "cat-transport".into(),
                group_name: "Transportation".into(),
                name: "Auto & Transit".into(),
                icon: "car".into(),
                color: "#818cf8".into(),
                is_income: false,
                is_transfer: false,
                is_system: true,
                sort_order: 51,
            },
            Category {
                id: "cat-transit".into(),
                group_name: "Transportation".into(),
                name: "Gas & Transit".into(),
                icon: "car".into(),
                color: "#6cc0f5".into(),
                is_income: false,
                is_transfer: false,
                is_system: true,
                sort_order: 30,
            },
            Category {
                id: "cat-health".into(),
                group_name: "Health".into(),
                name: "Health & Fitness".into(),
                icon: "heart".into(),
                color: "#fb7185".into(),
                is_income: false,
                is_transfer: false,
                is_system: true,
                sort_order: 60,
            },
            Category {
                id: "cat-fitness".into(),
                group_name: "Health".into(),
                name: "Fitness".into(),
                icon: "activity".into(),
                color: "#6cc0f5".into(),
                is_income: false,
                is_transfer: false,
                is_system: true,
                sort_order: 61,
            },
        ]
    }

    fn make_tx(merchant: &str, raw: &str, amount_cents: i64) -> Transaction {
        Transaction {
            id: "tx-1".into(),
            account_id: "acct-1".into(),
            external_id: None,
            fingerprint: "fp-1".into(),
            posted_date: "2026-12-18".into(),
            authorized_date: None,
            amount_cents,
            currency: "USD".into(),
            raw_name: raw.into(),
            merchant_name: merchant.into(),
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
            user_locked_category: false,
            tag_ids: Vec::new(),
            created_at: "2026-12-18T00:00:00Z".into(),
            updated_at: "2026-12-18T00:00:00Z".into(),
        }
    }

    #[test]
    fn classifies_options_cc_payments_transfers_and_dividends_deterministically() {
        let cats = test_categories();
        let credit_ctx = TransactionAccountContext {
            account_type: Some(AccountType::Credit),
            institution_name: Some("Capital One".into()),
            account_name: Some("Venture".into()),
        };
        let checking_ctx = TransactionAccountContext {
            account_type: Some(AccountType::Checking),
            institution_name: Some("Chase Bank".into()),
            account_name: Some("Checking".into()),
        };

        let opt = make_tx(
            "Buy Spy Call With Strike of for Each",
            "buy 5.000 SPY call with strike of $600",
            -250_000,
        );
        let m = classify_deterministic(&opt, None, &cats).unwrap();
        assert_eq!(m.category_id, "cat-investments");
        assert!(m.mark_transfer);

        let cc_in = make_tx("Capital One Credit Card", "CAPITAL ONE AUTOPAY PYMT", 120_000);
        let m = classify_deterministic(&cc_in, Some(&credit_ctx), &cats).unwrap();
        assert_eq!(m.category_id, "cat-cc-payment");
        assert!(m.mark_transfer);

        let cc_out = make_tx("Chase Credit Card", "Payment to Chase card ending in 4493", -85_000);
        let m = classify_deterministic(&cc_out, Some(&checking_ctx), &cats).unwrap();
        assert_eq!(m.category_id, "cat-cc-payment");
        assert!(m.mark_transfer);

        let div = make_tx("Stock Lending", "Stock Lending", 150);
        let m = classify_deterministic(&div, None, &cats).unwrap();
        assert_eq!(m.category_id, "cat-interest");
        assert!(!m.mark_transfer);

        let pay = make_tx("Acme Payroll", "ACME CORP PAYROLL PPD", 450_000);
        let m = classify_deterministic(&pay, Some(&checking_ctx), &cats).unwrap();
        assert_eq!(m.category_id, "cat-paycheck");
        assert!(!m.mark_transfer);

        let inv_ctx = TransactionAccountContext {
            account_type: Some(AccountType::Investment),
            institution_name: Some("Charles Schwab US".into()),
            account_name: Some("Brokerage".into()),
        };
        let etf_sale = make_tx("Dividend", "SCHWAB U.S. DIVIDEND EQUITY ETF", 6_000_000);
        let m = classify_deterministic(&etf_sale, Some(&inv_ctx), &cats).unwrap();
        assert_eq!(m.category_id, "cat-investments");
        assert!(m.mark_transfer);
    }

    #[test]
    fn candidate_selection_deduplicates_aliases_and_filters_by_direction() {
        let cats = test_categories();
        let credit_ctx = TransactionAccountContext {
            account_type: Some(AccountType::Credit),
            institution_name: Some("Chase".into()),
            account_name: Some("Sapphire".into()),
        };

        let outflow = make_tx("Peloton", "PELOTON* MEMBERSHIP", -4400);
        let cands = select_candidate_categories(&outflow, Some(&credit_ctx), &cats);
        let ids: Vec<&str> = cands.iter().map(|c| c.id.as_str()).collect();
        assert!(ids.contains(&"cat-transport"));
        assert!(!ids.contains(&"cat-transit"), "duplicate transit alias suppressed");
        assert!(ids.contains(&"cat-health"));
        assert!(!ids.contains(&"cat-fitness"), "duplicate fitness alias suppressed");
        assert!(!ids.contains(&"cat-paycheck"), "income excluded on outflow");
        assert!(!ids.contains(&"cat-cc-payment"), "transfer excluded on credit outflow");

        let credit_inflow = make_tx("DoorDash", "DOORDASH REFUND", 2200);
        let cands_in = select_candidate_categories(&credit_inflow, Some(&credit_ctx), &cats);
        let ids_in: Vec<&str> = cands_in.iter().map(|c| c.id.as_str()).collect();
        assert!(!ids_in.contains(&"cat-paycheck"), "paycheck excluded on credit card inflow");
        assert!(ids_in.contains(&"cat-cc-payment"), "cc payment allowed on credit card inflow");
        assert!(ids_in.contains(&"cat-dining"), "refund category allowed on credit card inflow");
    }
}
