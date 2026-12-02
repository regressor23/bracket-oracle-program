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

/// A pool opened for entries; every parameter is fixed from now on.
#[event]
pub struct PoolCreated {
    pub pool: Pubkey,
    pub pool_id: [u8; 16],
    pub contest_id: [u8; 16],
    pub creator: Pubkey,
    pub entry_amount: u64,
    pub max_amount: u64,
    pub rake_bps: u16,
    pub creator_share_bps: u16,
    pub max_entries_per_wallet: u8,
    pub min_players: u32,
    pub lock_at: i64,
    pub final_at: i64,
    pub root_deadline: i64,
    pub settle_deadline: i64,
}

/// A wallet paid an entry into a pool.
#[event]
pub struct Entered {
    pub pool: Pubkey,
    pub wallet: Pubkey,
    pub index: u8,
    pub amount: u64,
    pub entry_count: u32,
    pub player_count: u32,
    pub total_entered: u64,
}
