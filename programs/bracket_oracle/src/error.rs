use anchor_lang::prelude::*;

/// Every refusal has its own code, so tests and clients can tell them apart.
#[error_code]
pub enum BracketOracleError {
    #[msg("Only the program's upgrade authority can initialize the config")]
    NotUpgradeAuthority,
    #[msg("Only the admin can update the config")]
    NotAdmin,
    #[msg("Only the settler can pause the program")]
    NotSettler,
    #[msg("Every role needs a real address")]
    MissingRole,
    #[msg("The operator key cannot hold another role")]
    OperatorSharesRole,
    #[msg("Limits must be positive and ordered: entry ≤ pool ≤ all open pools")]
    InvalidLimits,
    #[msg("Rake cannot exceed 10,000 bps")]
    InvalidRake,
    #[msg("The config update changes nothing")]
    EmptyConfigUpdate,
    #[msg("The pool currency must have 6 decimals like USDC")]
    MintDecimals,
}
