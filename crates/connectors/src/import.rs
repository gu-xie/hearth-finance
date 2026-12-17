//! Streaming file importers for CSV (Chase, Amex, Bank of America, Capital One,
//! Generic column mapper), OFX/QFX (SGML v1 & XML v2), and QIF.

use crate::{parse_amount_to_cents, parse_flexible_date, ConnectorAccount, ConnectorError, ConnectorTransaction};
use hearth_core::types::AccountType;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};

/// Detected or requested import file format.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImportFormat {
    Csv,
    Ofx,
    Qif,
    MonarchTransactions,
    MonarchBalances,
}

/// Custom column mapping for generic CSV bank exports.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GenericCsvMapping {
    pub date_column: String,
    pub description_column: String,
    /// Single signed amount column (mutually exclusive with `debit_column`/`credit_column`).
    pub amount_column: Option<String>,
    /// Separate debit column (outflow).
    pub debit_column: Option<String>,
    /// Separate credit column (inflow).
    pub credit_column: Option<String>,
    pub merchant_column: Option<String>,
    pub category_column: Option<String>,
    pub notes_column: Option<String>,
    pub account_column: Option<String>,
    /// When `true`, positive CSV numbers represent outflows (e.g. Amex exports).
    #[serde(default)]
    pub invert_sign: bool,
    /// Default currency if none is present in the CSV.
    #[serde(default = "default_usd")]
    pub currency: String,
}

fn default_usd() -> String {
    "USD".to_string()
}

/// Supported bank CSV export presets.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "preset", rename_all = "snake_case")]
pub enum CsvPreset {
    Auto,
    Chase,
    Amex,
    BankOfAmerica,
    CapitalOne,
    Generic(Box<GenericCsvMapping>),
}

/// Normalized result of parsing a CSV, OFX/QFX, or QIF file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportParseResult {
    pub format: ImportFormat,
    pub detected_preset: Option<String>,
    pub accounts: Vec<ConnectorAccount>,
    pub transactions: Vec<ConnectorTransaction>,
    pub warnings: Vec<String>,
}

/// Detects the most likely CSV preset from a header row.
pub fn detect_csv_preset(headers: &[String]) -> Option<CsvPreset> {
    let lower: Vec<String> = headers
        .iter()
        .map(|h| h.trim().trim_start_matches('\u{feff}').to_ascii_lowercase())
        .collect();
    let has = |name: &str| lower.iter().any(|h| h == name);

    if has("transaction date") && has("post date") && has("description") && has("amount") {
        return Some(CsvPreset::Chase);
    }
    if has("transaction date") && has("posted date") && has("debit") && has("credit") {
        return Some(CsvPreset::CapitalOne);
    }
    if has("date") && has("description") && has("amount") && has("running bal.") {
        return Some(CsvPreset::BankOfAmerica);
    }
    if has("date") && has("description") && has("amount") && (has("extended details") || has("appears on your statement as") || lower.len() == 3) {
        return Some(CsvPreset::Amex);
    }
    None
}

fn preset_to_mapping(preset: &CsvPreset, headers: &[String]) -> Result<(GenericCsvMapping, String), ConnectorError> {
    let resolved = match preset {
        CsvPreset::Auto => detect_csv_preset(headers).ok_or_else(|| {
            ConnectorError::Parse(
                "could not auto-detect CSV bank preset; provide a GenericCsvMapping".to_string(),
            )
        })?,
        other => other.clone(),
    };

    match resolved {
        CsvPreset::Chase => Ok((
            GenericCsvMapping {
                date_column: "post date".to_string(),
                description_column: "description".to_string(),
                amount_column: Some("amount".to_string()),
                debit_column: None,
                credit_column: None,
                merchant_column: None,
                category_column: Some("category".to_string()),
                notes_column: Some("memo".to_string()),
                account_column: None,
                invert_sign: false,
                currency: "USD".to_string(),
            },
            "chase".to_string(),
        )),
        CsvPreset::Amex => Ok((
            GenericCsvMapping {
                date_column: "date".to_string(),
                description_column: "description".to_string(),
                amount_column: Some("amount".to_string()),
                debit_column: None,
                credit_column: None,
                merchant_column: None,
                category_column: Some("category".to_string()),
                notes_column: Some("extended details".to_string()),
                account_column: None,
                invert_sign: true, // Amex exports charges as positive numbers
                currency: "USD".to_string(),
            },
            "amex".to_string(),
        )),
        CsvPreset::BankOfAmerica => Ok((
            GenericCsvMapping {
                date_column: "date".to_string(),
                description_column: "description".to_string(),
                amount_column: Some("amount".to_string()),
                debit_column: None,
                credit_column: None,
                merchant_column: None,
                category_column: None,
                notes_column: None,
                account_column: None,
                invert_sign: false,
                currency: "USD".to_string(),
            },
            "bank_of_america".to_string(),
        )),
        CsvPreset::CapitalOne => Ok((
            GenericCsvMapping {
                date_column: "posted date".to_string(),
                description_column: "description".to_string(),
                amount_column: None,
                debit_column: Some("debit".to_string()),
                credit_column: Some("credit".to_string()),
                merchant_column: None,
                category_column: Some("category".to_string()),
                notes_column: None,
                account_column: Some("card no.".to_string()),
                invert_sign: false,
                currency: "USD".to_string(),
            },
            "capital_one".to_string(),
        )),
        CsvPreset::Generic(m) => Ok((*m, "generic".to_string())),
        CsvPreset::Auto => unreachable!(),
    }
}

/// Streams and parses a CSV export using a bank preset or custom column mapping.
pub fn parse_csv<R: Read>(
    reader: R,
    preset: &CsvPreset,
    default_account_external_id: &str,
) -> Result<ImportParseResult, ConnectorError> {
    let mut rdr = csv::ReaderBuilder::new()
        .flexible(true)
        .trim(csv::Trim::All)
        .from_reader(reader);

    let raw_headers: Vec<String> = rdr
        .headers()
        .map_err(|e| ConnectorError::Parse(format!("failed to read CSV headers: {e}")))?
        .iter()
        .map(|h| h.trim().trim_start_matches('\u{feff}').to_string())
        .collect();

    let (mapping, preset_name) = preset_to_mapping(preset, &raw_headers)?;

    let header_idx: HashMap<String, usize> = raw_headers
        .iter()
        .enumerate()
        .map(|(i, h)| (h.to_ascii_lowercase(), i))
        .collect();

    let col_idx = |name: &str| -> Option<usize> { header_idx.get(&name.to_ascii_lowercase()).copied() };

    let date_i = col_idx(&mapping.date_column)
        .or_else(|| col_idx("transaction date"))
        .or_else(|| col_idx("date"))
        .ok_or_else(|| {
            ConnectorError::Parse(format!(
                "CSV missing required date column '{}'",
                mapping.date_column
            ))
        })?;
    let desc_i = col_idx(&mapping.description_column).ok_or_else(|| {
        ConnectorError::Parse(format!(
            "CSV missing required description column '{}'",
            mapping.description_column
        ))
    })?;
    let amount_i = mapping.amount_column.as_deref().and_then(col_idx);
    let debit_i = mapping.debit_column.as_deref().and_then(col_idx);
    let credit_i = mapping.credit_column.as_deref().and_then(col_idx);

    if amount_i.is_none() && debit_i.is_none() && credit_i.is_none() {
        return Err(ConnectorError::Parse(
            "CSV mapping must match an amount column or debit/credit columns".to_string(),
        ));
    }

    let merchant_i = mapping.merchant_column.as_deref().and_then(col_idx);
    let category_i = mapping.category_column.as_deref().and_then(col_idx);
    let notes_i = mapping.notes_column.as_deref().and_then(col_idx);
    let account_i = mapping.account_column.as_deref().and_then(col_idx);
    let auth_date_i = col_idx("transaction date").filter(|&i| i != date_i);

    let mut transactions = Vec::new();
    let mut warnings = Vec::new();

    for (row_num, rec_res) in rdr.records().enumerate() {
        let record = match rec_res {
            Ok(r) => r,
            Err(e) => {
                warnings.push(format!("row {}: CSV read error: {e}", row_num + 2));
                continue;
            }
        };

        let date_raw = record.get(date_i).unwrap_or("").trim();
        let desc_raw = record.get(desc_i).unwrap_or("").trim();
        if date_raw.is_empty() && desc_raw.is_empty() {
            continue;
        }
        // Skip BofA summary header lines like "Beginning balance as of ..."
        if desc_raw.to_ascii_lowercase().starts_with("beginning balance") {
            continue;
        }

        let posted_date = match parse_flexible_date(date_raw) {
            Ok(d) => d,
            Err(e) => {
                warnings.push(format!("row {}: skipped ({e})", row_num + 2));
                continue;
            }
        };

        let authorized_date = auth_date_i
            .and_then(|i| record.get(i))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .and_then(|s| parse_flexible_date(s).ok());

        let amount_cents = if let Some(ai) = amount_i {
            let amt_raw = record.get(ai).unwrap_or("").trim();
            if amt_raw.is_empty() {
                warnings.push(format!("row {}: skipped empty amount", row_num + 2));
                continue;
            }
            let parsed = match parse_amount_to_cents(amt_raw) {
                Ok(v) => v,
                Err(e) => {
                    warnings.push(format!("row {}: skipped ({e})", row_num + 2));
                    continue;
                }
            };
            if mapping.invert_sign {
                -parsed
            } else {
                parsed
            }
        } else {
            let debit_raw = debit_i.and_then(|i| record.get(i)).unwrap_or("").trim();
            let credit_raw = credit_i.and_then(|i| record.get(i)).unwrap_or("").trim();
            if !debit_raw.is_empty() {
                let d = match parse_amount_to_cents(debit_raw) {
                    Ok(v) => v.abs(),
                    Err(e) => {
                        warnings.push(format!("row {}: skipped debit ({e})", row_num + 2));
                        continue;
                    }
                };
                -d
            } else if !credit_raw.is_empty() {
                match parse_amount_to_cents(credit_raw) {
                    Ok(v) => v.abs(),
                    Err(e) => {
                        warnings.push(format!("row {}: skipped credit ({e})", row_num + 2));
                        continue;
                    }
                }
            } else {
                warnings.push(format!("row {}: skipped empty debit/credit", row_num + 2));
                continue;
            }
        };

        let merchant_name = merchant_i
            .and_then(|i| record.get(i))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(desc_raw)
            .to_string();

        let category_hint = category_i
            .and_then(|i| record.get(i))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);

        let notes = notes_i
            .and_then(|i| record.get(i))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);

        let account_external_id = account_i
            .and_then(|i| record.get(i))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(default_account_external_id)
            .to_string();

        transactions.push(ConnectorTransaction {
            external_id: None,
            account_external_id,
            posted_date,
            authorized_date,
            amount_cents,
            currency: mapping.currency.to_ascii_uppercase(),
            raw_name: desc_raw.to_string(),
            merchant_name,
            is_pending: false,
            category_hint,
            notes,
            tags: Vec::new(),
        });
    }

    Ok(ImportParseResult {
        format: ImportFormat::Csv,
        detected_preset: Some(preset_name),
        accounts: Vec::new(),
        transactions,
        warnings,
    })
}

// ============================================================================
// OFX / QFX Parser (SGML v1 & XML v2)
// ============================================================================

/// Parses an OFX or QFX stream (supporting both OFX v1 SGML and OFX v2 XML).
pub fn parse_ofx<R: Read>(
    reader: R,
    default_account_external_id: &str,
) -> Result<ImportParseResult, ConnectorError> {
    let buf = BufReader::new(reader);
    let mut content = String::new();
    for line in buf.lines() {
        let l = line.map_err(|e| ConnectorError::Parse(format!("OFX I/O error: {e}")))?;
        content.push_str(&l);
        content.push('\n');
    }

    let currency = extract_ofx_tag(&content, "CURDEF").unwrap_or_else(|| "USD".to_string());
    let acct_id = extract_ofx_tag(&content, "ACCTID")
        .unwrap_or_else(|| default_account_external_id.to_string());
    let acct_type_str = extract_ofx_tag(&content, "ACCTTYPE");
    let is_credit_stmt = content.to_ascii_uppercase().contains("<CCSTMTRS>");
    let org_name = extract_ofx_tag(&content, "ORG").unwrap_or_else(|| "OFX Import".to_string());

    let account_type = if is_credit_stmt {
        AccountType::Credit
    } else {
        match acct_type_str.as_deref().map(str::to_ascii_uppercase).as_deref() {
            Some("SAVINGS" | "MONEYMRKT") => AccountType::Savings,
            Some("CREDITLINE") => AccountType::Credit,
            _ => AccountType::Checking,
        }
    };

    let ledger_bal = extract_ofx_block(&content, "LEDGERBAL")
        .and_then(|b| extract_ofx_tag(b, "BALAMT"))
        .and_then(|s| parse_amount_to_cents(&s).ok())
        .unwrap_or(0);
    let avail_bal = extract_ofx_block(&content, "AVAILBAL")
        .and_then(|b| extract_ofx_tag(b, "BALAMT"))
        .and_then(|s| parse_amount_to_cents(&s).ok());

    let mask = if acct_id.len() >= 4 {
        Some(acct_id[acct_id.len() - 4..].to_string())
    } else {
        None
    };

    let account = ConnectorAccount {
        external_id: acct_id.clone(),
        name: format!("{org_name} ({})", mask.as_deref().unwrap_or(&acct_id)),
        mask,
        institution_name: org_name,
        account_type,
        account_subtype: acct_type_str,
        currency: currency.to_ascii_uppercase(),
        current_balance_cents: ledger_bal,
        available_balance_cents: avail_bal,
    };

    let mut transactions = Vec::new();
    let mut warnings = Vec::new();

    for (idx, block) in extract_ofx_blocks(&content, "STMTTRN").into_iter().enumerate() {
        let Some(date_raw) = extract_ofx_tag(block, "DTPOSTED") else {
            warnings.push(format!("STMTTRN #{}: missing DTPOSTED", idx + 1));
            continue;
        };
        let posted_date = match parse_flexible_date(&date_raw) {
            Ok(d) => d,
            Err(e) => {
                warnings.push(format!("STMTTRN #{}: invalid date ({e})", idx + 1));
                continue;
            }
        };
        let authorized_date = extract_ofx_tag(block, "DTUSER")
            .and_then(|d| parse_flexible_date(&d).ok());

        let Some(amt_raw) = extract_ofx_tag(block, "TRNAMT") else {
            warnings.push(format!("STMTTRN #{}: missing TRNAMT", idx + 1));
            continue;
        };
        let amount_cents = match parse_amount_to_cents(&amt_raw) {
            Ok(v) => v,
            Err(e) => {
                warnings.push(format!("STMTTRN #{}: invalid amount ({e})", idx + 1));
                continue;
            }
        };

        let fitid = extract_ofx_tag(block, "FITID");
        let name = extract_ofx_tag(block, "NAME").unwrap_or_default();
        let memo = extract_ofx_tag(block, "MEMO");
        let raw_name = if !name.is_empty() {
            name.clone()
        } else {
            memo.clone().unwrap_or_else(|| "OFX Transaction".to_string())
        };
        let notes = memo.filter(|m| m != &raw_name);

        transactions.push(ConnectorTransaction {
            external_id: fitid,
            account_external_id: acct_id.clone(),
            posted_date,
            authorized_date,
            amount_cents,
            currency: currency.to_ascii_uppercase(),
            raw_name: raw_name.clone(),
            merchant_name: raw_name,
            is_pending: false,
            category_hint: None,
            notes,
            tags: Vec::new(),
        });
    }

    Ok(ImportParseResult {
        format: ImportFormat::Ofx,
        detected_preset: None,
        accounts: vec![account],
        transactions,
        warnings,
    })
}

fn extract_ofx_tag(text: &str, tag: &str) -> Option<String> {
    let upper = text.to_ascii_uppercase();
    let open = format!("<{}>", tag.to_ascii_uppercase());
    let start = upper.find(&open)? + open.len();
    let rest = &text[start..];

    // Value ends at next `<` (XML closing tag or next SGML tag) or newline.
    let end = rest
        .find(['<', '\n', '\r'])
        .unwrap_or(rest.len());
    let val = rest[..end].trim();
    if val.is_empty() {
        None
    } else {
        Some(decode_xml_entities(val))
    }
}

fn extract_ofx_block<'a>(text: &'a str, tag: &str) -> Option<&'a str> {
    extract_ofx_blocks(text, tag).into_iter().next()
}

fn extract_ofx_blocks<'a>(text: &'a str, tag: &str) -> Vec<&'a str> {
    let upper = text.to_ascii_uppercase();
    let open = format!("<{}>", tag.to_ascii_uppercase());
    let close = format!("</{}>", tag.to_ascii_uppercase());
    let mut blocks = Vec::new();
    let mut pos = 0;

    while let Some(rel_start) = upper[pos..].find(&open) {
        let body_start = pos + rel_start + open.len();
        if let Some(rel_end) = upper[body_start..].find(&close) {
            let body_end = body_start + rel_end;
            blocks.push(&text[body_start..body_end]);
            pos = body_end + close.len();
        } else if let Some(next_open) = upper[body_start..].find(&open) {
            let body_end = body_start + next_open;
            blocks.push(&text[body_start..body_end]);
            pos = body_end;
        } else {
            blocks.push(&text[body_start..]);
            break;
        }
    }
    blocks
}

fn decode_xml_entities(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
}

// ============================================================================
// QIF Parser
// ============================================================================

/// Streams and parses a Quicken Interchange Format (`.qif`) file.
pub fn parse_qif<R: Read>(
    reader: R,
    default_account_external_id: &str,
) -> Result<ImportParseResult, ConnectorError> {
    let buf = BufReader::new(reader);
    let mut transactions = Vec::new();
    let mut warnings = Vec::new();
    let mut account_type = AccountType::Checking;
    let mut current_account = default_account_external_id.to_string();

    let mut date: Option<String> = None;
    let mut amount: Option<i64> = None;
    let mut payee: Option<String> = None;
    let mut memo: Option<String> = None;
    let mut category: Option<String> = None;
    let mut ref_num: Option<String> = None;
    let mut record_idx = 0usize;

    let flush_record = |date: &mut Option<String>,
                        amount: &mut Option<i64>,
                        payee: &mut Option<String>,
                        memo: &mut Option<String>,
                        category: &mut Option<String>,
                        ref_num: &mut Option<String>,
                        current_account: &str,
                        record_idx: usize,
                        transactions: &mut Vec<ConnectorTransaction>,
                        warnings: &mut Vec<String>| {
        let d = date.take();
        let a = amount.take();
        let p = payee.take();
        let m = memo.take();
        let c = category.take();
        let n = ref_num.take();

        if d.is_none() && a.is_none() && p.is_none() {
            return;
        }
        match (d, a) {
            (Some(posted_date), Some(amount_cents)) => {
                let raw_name = p
                    .clone()
                    .or_else(|| m.clone())
                    .unwrap_or_else(|| "QIF Transaction".to_string());
                let notes = match (m, n) {
                    (Some(mv), Some(nv)) => Some(format!("{mv} (Ref: {nv})")),
                    (Some(mv), None) if mv != raw_name => Some(mv),
                    (None, Some(nv)) => Some(format!("Ref: {nv}")),
                    _ => None,
                };
                transactions.push(ConnectorTransaction {
                    external_id: None,
                    account_external_id: current_account.to_string(),
                    posted_date,
                    authorized_date: None,
                    amount_cents,
                    currency: "USD".to_string(),
                    raw_name: raw_name.clone(),
                    merchant_name: raw_name,
                    is_pending: false,
                    category_hint: c,
                    notes,
                    tags: Vec::new(),
                });
            }
            _ => {
                warnings.push(format!("QIF record #{record_idx}: missing date or amount"));
            }
        }
    };

    for line_res in buf.lines() {
        let line = line_res.map_err(|e| ConnectorError::Parse(format!("QIF I/O error: {e}")))?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(header) = trimmed.strip_prefix('!') {
            let lower = header.trim().to_ascii_lowercase();
            if lower.starts_with("type:ccard") {
                account_type = AccountType::Credit;
            } else if lower.starts_with("type:cash") {
                account_type = AccountType::Cash;
            } else if lower.starts_with("type:invst") {
                account_type = AccountType::Investment;
            } else if lower.starts_with("type:oth l") {
                account_type = AccountType::Loan;
            } else if lower.starts_with("type:bank") {
                account_type = AccountType::Checking;
            }
            continue;
        }
        if trimmed == "^" {
            record_idx += 1;
            flush_record(
                &mut date,
                &mut amount,
                &mut payee,
                &mut memo,
                &mut category,
                &mut ref_num,
                &current_account,
                record_idx,
                &mut transactions,
                &mut warnings,
            );
            continue;
        }

        let mut chars = trimmed.chars();
        let Some(code) = chars.next() else { continue };
        let val = chars.as_str().trim();
        match code {
            'D' => match parse_flexible_date(val) {
                Ok(d) => date = Some(d),
                Err(e) => warnings.push(format!("QIF invalid date '{val}': {e}")),
            },
            'T' | 'U' => match parse_amount_to_cents(val) {
                Ok(a) => amount = Some(a),
                Err(e) => warnings.push(format!("QIF invalid amount '{val}': {e}")),
            },
            'P' => payee = Some(val.to_string()),
            'M' => memo = Some(val.to_string()),
            'L' => category = Some(val.to_string()),
            'N' => {
                // Inside `!Account` headers, `N` sets the account name.
                if date.is_none() && amount.is_none() && payee.is_none() && !val.is_empty() {
                    current_account = val.to_string();
                } else {
                    ref_num = Some(val.to_string());
                }
            }
            _ => {}
        }
    }

    let account = ConnectorAccount {
        external_id: current_account.clone(),
        name: current_account,
        mask: None,
        institution_name: "QIF Import".to_string(),
        account_type,
        account_subtype: None,
        currency: "USD".to_string(),
        current_balance_cents: 0,
        available_balance_cents: None,
    };

    Ok(ImportParseResult {
        format: ImportFormat::Qif,
        detected_preset: None,
        accounts: vec![account],
        transactions,
        warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_chase_amex_capital_one_and_bofa_csvs() {
        let chase_csv = "\
Transaction Date,Post Date,Description,Category,Type,Amount,Memo
12/14/2026,12/15/2026,BLUE BOTTLE COFFEE,Food & Drink,Sale,-6.75,Morning latte
12/15/2026,12/16/2026,PAYMENT THANK YOU,,Payment,500.00,
";
        let res = parse_csv(chase_csv.as_bytes(), &CsvPreset::Auto, "acct-chase").unwrap();
        assert_eq!(res.detected_preset.as_deref(), Some("chase"));
        assert_eq!(res.transactions.len(), 2);
        assert_eq!(res.transactions[0].posted_date, "2026-12-15");
        assert_eq!(res.transactions[0].authorized_date.as_deref(), Some("2026-12-14"));
        assert_eq!(res.transactions[0].amount_cents, -675);
        assert_eq!(res.transactions[1].amount_cents, 50_000);

        let amex_csv = "\
Date,Description,Amount
12/14/2026,WHOLE FOODS MARKET,84.20
12/15/2026,AUTOPAY PAYMENT - THANK YOU,-250.00
";
        let amex = parse_csv(amex_csv.as_bytes(), &CsvPreset::Auto, "acct-amex").unwrap();
        assert_eq!(amex.detected_preset.as_deref(), Some("amex"));
        assert_eq!(amex.transactions[0].amount_cents, -8420); // inverted from Amex positive charge
        assert_eq!(amex.transactions[1].amount_cents, 25_000); // inverted from Amex negative payment

        let cap1_csv = "\
Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit
2026-12-10,2026-12-11,4421,TRADER JOES,Merchandise,52.40,
2026-12-12,2026-12-12,4421,CAPITAL ONE REWARD,, ,25.00
";
        let cap1 = parse_csv(cap1_csv.as_bytes(), &CsvPreset::Auto, "acct-cap1").unwrap();
        assert_eq!(cap1.detected_preset.as_deref(), Some("capital_one"));
        assert_eq!(cap1.transactions[0].amount_cents, -5240);
        assert_eq!(cap1.transactions[1].amount_cents, 2500);

        let bofa_csv = "\
Date,Description,Amount,Running Bal.
12/01/2026,Beginning balance as of 12/01/2026,,1000.00
12/05/2026,PG&E ELECTRIC,-142.55,857.45
";
        let bofa = parse_csv(bofa_csv.as_bytes(), &CsvPreset::Auto, "acct-bofa").unwrap();
        assert_eq!(bofa.detected_preset.as_deref(), Some("bank_of_america"));
        assert_eq!(bofa.transactions.len(), 1);
        assert_eq!(bofa.transactions[0].amount_cents, -14_255);
    }

    #[test]
    fn parses_ofx_v1_sgml_and_v2_xml() {
        let ofx_sgml = "\
OFXHEADER:100
DATA:OFXSGML
<OFX>
<SIGNONMSGSRSV1><SONRS><FI><ORG>Chase</FI></SONRS></SIGNONMSGSRSV1>
<CREDITCARDMSGSRSV1>
<CCSTMTTRNRS><CCSTMTRS>
<CURDEF>USD
<CCACCTFROM><ACCTID>9999888877779012</CCACCTFROM>
<BANKTRANLIST>
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20261215120000[-5:EST]
<TRNAMT>-45.99
<FITID>FIT-1001
<NAME>BLUE BOTTLE &amp; CO
<MEMO>Coffee beans
</STMTTRN>
</BANKTRANLIST>
<LEDGERBAL><BALAMT>-1200.50</LEDGERBAL>
</CCSTMTRS></CCSTMTTRNRS>
</CREDITCARDMSGSRSV1>
</OFX>";

        let res = parse_ofx(ofx_sgml.as_bytes(), "fallback").unwrap();
        assert_eq!(res.accounts.len(), 1);
        assert_eq!(res.accounts[0].account_type, AccountType::Credit);
        assert_eq!(res.accounts[0].mask.as_deref(), Some("9012"));
        assert_eq!(res.accounts[0].current_balance_cents, -120_050);
        assert_eq!(res.transactions.len(), 1);
        assert_eq!(res.transactions[0].external_id.as_deref(), Some("FIT-1001"));
        assert_eq!(res.transactions[0].amount_cents, -4599);
        assert_eq!(res.transactions[0].merchant_name, "BLUE BOTTLE & CO");
        assert_eq!(res.transactions[0].notes.as_deref(), Some("Coffee beans"));
    }

    #[test]
    fn parses_qif_transactions() {
        let qif = "\
!Type:CCard
D12/14'26
T-34.50
PTrader Joe's
LGroceries
MWeekly produce
^
D12/15/2026
T100.00
PPayment Received
^";
        let res = parse_qif(qif.as_bytes(), "acct-qif").unwrap();
        assert_eq!(res.accounts[0].account_type, AccountType::Credit);
        assert_eq!(res.transactions.len(), 2);
        assert_eq!(res.transactions[0].posted_date, "2026-12-14");
        assert_eq!(res.transactions[0].amount_cents, -3450);
        assert_eq!(res.transactions[0].category_hint.as_deref(), Some("Groceries"));
        assert_eq!(res.transactions[1].amount_cents, 10_000);
    }

    #[test]
    fn parses_ofx_v2_xml_and_generic_csv_mapper() {
        let ofx_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<OFX>
  <BANKMSGSRSV1>
    <STMTTRNRS>
      <STMTRS>
        <CURDEF>USD</CURDEF>
        <BANKACCTFROM><ACCTID>1122334455</ACCTID><ACCTTYPE>CHECKING</ACCTTYPE></BANKACCTFROM>
        <BANKTRANLIST>
          <STMTTRN>
            <TRNTYPE>CREDIT</TRNTYPE>
            <DTPOSTED>20261201</DTPOSTED>
            <TRNAMT>4250.00</TRNAMT>
            <FITID>XML-FIT-1</FITID>
            <NAME>ACME PAYROLL</NAME>
          </STMTTRN>
        </BANKTRANLIST>
        <LEDGERBAL><BALAMT>14250.00</BALAMT></LEDGERBAL>
      </STMTRS>
    </STMTTRNRS>
  </BANKMSGSRSV1>
</OFX>"#;

        let res = parse_ofx(ofx_xml.as_bytes(), "fallback").unwrap();
        assert_eq!(res.accounts[0].account_type, AccountType::Checking);
        assert_eq!(res.accounts[0].current_balance_cents, 1_425_000);
        assert_eq!(res.transactions.len(), 1);
        assert_eq!(res.transactions[0].external_id.as_deref(), Some("XML-FIT-1"));
        assert_eq!(res.transactions[0].amount_cents, 425_000);

        let generic_csv = "\
Posted,Payee,Details,Outflow,Inflow,TagCat
2026-12-03,Local Bakery,Sourdough loaf,12.50,,Groceries
2026-12-04,Friend Venmo,Split dinner,,45.00,Dining
";
        let mapping = GenericCsvMapping {
            date_column: "Posted".to_string(),
            description_column: "Details".to_string(),
            amount_column: None,
            debit_column: Some("Outflow".to_string()),
            credit_column: Some("Inflow".to_string()),
            merchant_column: Some("Payee".to_string()),
            category_column: Some("TagCat".to_string()),
            notes_column: None,
            account_column: None,
            invert_sign: false,
            currency: "USD".to_string(),
        };
        let gen_res = parse_csv(
            generic_csv.as_bytes(),
            &CsvPreset::Generic(Box::new(mapping)),
            "acct-custom",
        )
        .unwrap();
        assert_eq!(gen_res.detected_preset.as_deref(), Some("generic"));
        assert_eq!(gen_res.transactions.len(), 2);
        assert_eq!(gen_res.transactions[0].merchant_name, "Local Bakery");
        assert_eq!(gen_res.transactions[0].amount_cents, -1250);
        assert_eq!(gen_res.transactions[1].amount_cents, 4500);
    }
}
