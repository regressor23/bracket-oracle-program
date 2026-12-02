use anchor_lang::prelude::*;

/// The config was created; the full state, so indexers need nothing else.
#[event]
pub struct ConfigInitialized {
    pub admin: Pubkey,
    pub settler: Pubkey,
    pub operator: Pubkey,
    pub treasury: Pubkey,
    pub usdc_mint: Pubkey,
    pub max_entry_amount: u64,
    pub max_pool_amount: u64,
    pub max_open_amount: u64,
    pub max_rake_bps: u16,
}

/// The admin changed roles, limits or the pause; the state after the change.
#[event]
pub struct ConfigUpdated {
    pub settler: Pubkey,
    pub operator: Pubkey,
    pub treasury: Pubkey,
    pub max_entry_amount: u64,
    pub max_pool_amount: u64,
    pub max_open_amount: u64,
    pub max_rake_bps: u16,
    pub paused: bool,
}

/// The settler stopped new pools and entries.
#[event]
pub struct Paused {
    pub settler: Pubkey,
    pub unix_timestamp: i64,
}
