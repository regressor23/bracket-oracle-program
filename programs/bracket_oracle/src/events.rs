use anchor_lang::prelude::*;

use crate::state::VoidReason;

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
    pub max_creator_share_bps: u16,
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
    pub max_creator_share_bps: u16,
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

/// The operator recorded the entries root; the pool takes no more entries.
#[event]
pub struct PoolLocked {
    pub pool: Pubkey,
    pub entries_root: [u8; 32],
    pub entry_count: u32,
    pub player_count: u32,
    pub total_entered: u64,
    pub unix_timestamp: i64,
}

/// The pool was voided; every entry can now be refunded in full.
#[event]
pub struct PoolVoided {
    pub pool: Pubkey,
    pub reason: VoidReason,
    pub by: Pubkey,
    pub total_entered: u64,
    pub unix_timestamp: i64,
}

/// One entry went back to its wallet.
#[event]
pub struct Refunded {
    pub pool: Pubkey,
    pub wallet: Pubkey,
    pub index: u8,
    pub amount: u64,
    pub refunded: u64,
}

/// The settler recorded the payouts root; the treasury's part of the rake left the vault, and a
/// league creator's part stays in it until `claim_creator`.
#[event]
pub struct PoolSettled {
    pub pool: Pubkey,
    pub payouts_root: [u8; 32],
    pub payouts_total: u64,
    pub rake: u64,
    pub creator_share: u64,
    pub treasury_share: u64,
    pub unix_timestamp: i64,
}

/// A wallet took its payout.
#[event]
pub struct Claimed {
    pub pool: Pubkey,
    pub wallet: Pubkey,
    pub amount: u64,
    pub paid_out: u64,
}

/// A league creator took its share of the rake.
#[event]
pub struct CreatorPaid {
    pub pool: Pubkey,
    pub creator: Pubkey,
    pub amount: u64,
}

/// The treasury took rake out of the rake vault.
#[event]
pub struct FeesWithdrawn {
    pub treasury: Pubkey,
    pub amount: u64,
    pub remaining: u64,
}

/// A finished pool closed its vault; anything left in it went to the rake vault.
#[event]
pub struct PoolClosed {
    pub pool: Pubkey,
    pub leftover: u64,
    pub unix_timestamp: i64,
}

/// An entry of a settled or closed pool, or a claim record of a closed pool, was closed; its rent
/// went back to its payer.
#[event]
pub struct RentReclaimed {
    pub pool: Pubkey,
    pub account: Pubkey,
    pub rent_payer: Pubkey,
    pub lamports: u64,
}
