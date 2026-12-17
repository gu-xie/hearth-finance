//! Deterministic rules engine, Spend Pulse consumption & variance analytics,
//! internal transfer pair detection, and recurring bill/subscription detection.

pub mod engine;
pub mod recurring;
pub mod spend_pulse;
pub mod transfers;

pub use engine::{
    apply_rules, compute_splits, dry_run, dry_run_single_rule, matches_conditions,
    RuleApplication, RuleError,
};
pub use recurring::{detect_recurring_series, normalize_merchant_key};
pub use spend_pulse::{
    compute_spend_pulse, compute_spend_pulse_from_db, SpendPulseError, SpendPulseOptions,
};
pub use transfers::{detect_transfer_pairs, link_transfer_pairs, TransferCandidate};
