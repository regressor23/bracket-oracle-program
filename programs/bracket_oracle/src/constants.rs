//! Seeds, fixed limits and the deadlines from the rules.

/// Seed of the singleton config account.
pub const CONFIG_SEED: &[u8] = b"config";

/// Seed of a pool: `pool` + the pool's 16-byte UUID.
pub const POOL_SEED: &[u8] = b"pool";

/// Seed of a pool's USDC vault: `vault` + the pool address. The pool PDA owns the vault.
pub const VAULT_SEED: &[u8] = b"vault";

/// Seed of an entry: `entry` + pool + wallet + the entry's number (0, 1 or 2).
pub const ENTRY_SEED: &[u8] = b"entry";

/// Seed of the rake vault: `fees` + the USDC mint. The config PDA owns it.
pub const FEES_SEED: &[u8] = b"fees";

/// Seed of a claim record: `claim` + pool + wallet. Its existence means the wallet was paid.
pub const CLAIM_SEED: &[u8] = b"claim";

/// USDC has 6 decimals on every cluster; the config refuses any other mint layout.
pub const USDC_DECIMALS: u8 = 6;

/// Basis points in one whole: rake and the league creator's share are counted in bps.
pub const BPS_DENOMINATOR: u16 = 10_000;

/// The entries root must reach the program within 30 minutes of `lock_at`. Later `lock` is
/// refused and anyone may void the pool, so a root can never be written once results are known
/// (rules decision of 2 December 2026).
pub const ROOT_DEADLINE_SECS: i64 = 30 * 60;

/// Settlement must happen within 21 days of the scheduled final, or anyone may void the pool:
/// 14 days for postponed series, up to 2 days for results, the dispute window and the ruling,
/// and 5 days for multisig signatures (rules decision of 2 December 2026).
pub const SETTLE_DEADLINE_SECS: i64 = 21 * 24 * 60 * 60;

/// A pool may open at most 60 days before its lock. Together with the next limit this keeps the
/// "anyone may void" deadlines within months, whatever times the operator key sends
/// (review finding 4, December 2026).
pub const MAX_LOCK_LEAD_SECS: i64 = 60 * 24 * 60 * 60;

/// The scheduled final may be at most 45 days after the lock: a whole tournament round fits.
pub const MAX_ROUND_SECS: i64 = 45 * 24 * 60 * 60;

/// A wallet may hold at most three entries in one public pool.
pub const MAX_ENTRIES_PER_WALLET: u8 = 3;

/// Payout proofs are at most 20 levels deep: about a million leaves.
pub const MAX_PROOF_DEPTH: usize = 20;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deadlines_match_the_rules() {
        assert_eq!(ROOT_DEADLINE_SECS, 1_800);
        assert_eq!(SETTLE_DEADLINE_SECS, 1_814_400);
    }

    #[test]
    fn schedule_limits_are_sixty_and_forty_five_days() {
        assert_eq!(MAX_LOCK_LEAD_SECS, 5_184_000);
        assert_eq!(MAX_ROUND_SECS, 3_888_000);
    }
}
