use anchor_lang::prelude::*;

use crate::constants::{
    BPS_DENOMINATOR, MAX_ENTRIES_PER_WALLET, MAX_LOCK_LEAD_SECS, MAX_ROUND_SECS,
    ROOT_DEADLINE_SECS, SETTLE_DEADLINE_SECS,
};
use crate::error::BracketOracleError;

/// Singleton settings of the program: who may do what, the currency and the limits.
#[account]
#[derive(InitSpace)]
pub struct Config {
    /// Squads multisig with a timelock: program upgrades and `update_config`.
    pub admin: Pubkey,
    /// Squads multisig 2 of 3: `settle`, `void` and `pause`.
    pub settler: Pubkey,
    /// Backend key: `create_pool`, `lock` and `close`. It never chooses where money goes: the
    /// creator share is capped below and no role key may be a creator.
    pub operator: Pubkey,
    /// Receives the rake through `withdraw_fees`.
    pub treasury: Pubkey,
    /// The only currency of every pool: classic SPL Token USDC.
    pub usdc_mint: Pubkey,
    /// Largest entry fee of a pool, in USDC base units.
    pub max_entry_amount: u64,
    /// Largest total of entries one pool may hold.
    pub max_pool_amount: u64,
    /// Largest sum of the limits of all open pools.
    pub max_open_amount: u64,
    /// Sum of the limits of the pools that are open now.
    pub open_amount: u64,
    /// Largest rake a pool may take, in bps.
    pub max_rake_bps: u16,
    /// While true no new pools or entries; claims, refunds, settle and void still work.
    pub paused: bool,
    pub bump: u8,
    /// Bump of the rake vault (`fees` + mint), created with the config.
    pub fee_vault_bump: u8,
    /// Largest part of a pool's rake its league creator may get, in bps: 3,000 at launch, as
    /// the rules give league creators 30% of the rake (review finding 2, December 2026).
    pub max_creator_share_bps: u16,
    /// Room for fields added by a reviewed upgrade, so the account never needs resizing.
    pub reserved: [u8; 61],
}

impl Config {
    pub const SPACE: usize = 8 + Config::INIT_SPACE;

    pub fn roles(&self) -> ConfigRoles {
        ConfigRoles {
            admin: self.admin,
            settler: self.settler,
            operator: self.operator,
            treasury: self.treasury,
        }
    }

    pub fn limits(&self) -> ConfigLimits {
        ConfigLimits {
            max_entry_amount: self.max_entry_amount,
            max_pool_amount: self.max_pool_amount,
            max_open_amount: self.max_open_amount,
            max_rake_bps: self.max_rake_bps,
            max_creator_share_bps: self.max_creator_share_bps,
        }
    }

    pub fn set_roles(&mut self, roles: &ConfigRoles) {
        self.admin = roles.admin;
        self.settler = roles.settler;
        self.operator = roles.operator;
        self.treasury = roles.treasury;
    }

    /// A pool that is settled or voided gives back its reservation in the open limit.
    pub fn release(&mut self, max_amount: u64) -> Result<()> {
        self.open_amount = self
            .open_amount
            .checked_sub(max_amount)
            .ok_or(BracketOracleError::MathOverflow)?;
        Ok(())
    }

    pub fn set_limits(&mut self, limits: &ConfigLimits) {
        self.max_entry_amount = limits.max_entry_amount;
        self.max_pool_amount = limits.max_pool_amount;
        self.max_open_amount = limits.max_open_amount;
        self.max_rake_bps = limits.max_rake_bps;
        self.max_creator_share_bps = limits.max_creator_share_bps;
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct ConfigRoles {
    pub admin: Pubkey,
    pub settler: Pubkey,
    pub operator: Pubkey,
    pub treasury: Pubkey,
}

impl ConfigRoles {
    /// Every role is a real address, and the operator key holds no other role: it is the only
    /// hot key, so it must never be able to settle, void, change the config or take the rake.
    /// The treasury may be the admin's vault (stage 3 decision 4).
    pub fn validate(&self) -> Result<()> {
        let roles = [self.admin, self.settler, self.operator, self.treasury];
        require!(
            roles.iter().all(|role| *role != Pubkey::default()),
            BracketOracleError::MissingRole
        );
        require!(
            self.operator != self.admin
                && self.operator != self.settler
                && self.operator != self.treasury,
            BracketOracleError::OperatorSharesRole
        );
        Ok(())
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct ConfigLimits {
    pub max_entry_amount: u64,
    pub max_pool_amount: u64,
    pub max_open_amount: u64,
    pub max_rake_bps: u16,
    pub max_creator_share_bps: u16,
}

impl ConfigLimits {
    pub fn validate(&self) -> Result<()> {
        require!(
            self.max_entry_amount > 0
                && self.max_entry_amount <= self.max_pool_amount
                && self.max_pool_amount <= self.max_open_amount,
            BracketOracleError::InvalidLimits
        );
        require!(
            self.max_rake_bps <= BPS_DENOMINATOR,
            BracketOracleError::InvalidRake
        );
        require!(
            self.max_creator_share_bps <= BPS_DENOMINATOR,
            BracketOracleError::InvalidCreatorShareLimit
        );
        Ok(())
    }
}

/// What `update_config` may change. The admin and the mint are fixed for the life of the config.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ConfigUpdate {
    pub settler: Option<Pubkey>,
    pub operator: Option<Pubkey>,
    pub treasury: Option<Pubkey>,
    pub max_entry_amount: Option<u64>,
    pub max_pool_amount: Option<u64>,
    pub max_open_amount: Option<u64>,
    pub max_rake_bps: Option<u16>,
    pub max_creator_share_bps: Option<u16>,
    pub paused: Option<bool>,
}

impl ConfigUpdate {
    pub fn is_empty(&self) -> bool {
        *self == ConfigUpdate::default()
    }

    /// The roles, limits and pause after this update, checked as a whole.
    pub fn apply(
        &self,
        roles: ConfigRoles,
        limits: ConfigLimits,
        paused: bool,
    ) -> Result<(ConfigRoles, ConfigLimits, bool)> {
        require!(!self.is_empty(), BracketOracleError::EmptyConfigUpdate);
        let roles = ConfigRoles {
            admin: roles.admin,
            settler: self.settler.unwrap_or(roles.settler),
            operator: self.operator.unwrap_or(roles.operator),
            treasury: self.treasury.unwrap_or(roles.treasury),
        };
        let limits = ConfigLimits {
            max_entry_amount: self.max_entry_amount.unwrap_or(limits.max_entry_amount),
            max_pool_amount: self.max_pool_amount.unwrap_or(limits.max_pool_amount),
            max_open_amount: self.max_open_amount.unwrap_or(limits.max_open_amount),
            max_rake_bps: self.max_rake_bps.unwrap_or(limits.max_rake_bps),
            max_creator_share_bps: self
                .max_creator_share_bps
                .unwrap_or(limits.max_creator_share_bps),
        };
        roles.validate()?;
        limits.validate()?;
        Ok((roles, limits, self.paused.unwrap_or(paused)))
    }
}

/// Where a pool is in its life. Statuses only move forward: Open → Locked → Settled → Closed,
/// and Open or Locked → Voided → Closed.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub enum PoolStatus {
    Open,
    Locked,
    Settled,
    Voided,
    /// Everything was paid out or refunded and the vault is closed. The pool account stays as
    /// the public record of its entries and payouts roots, and so its id can never be reused.
    Closed,
}

/// One USDC pool of one round. Parameters are fixed at creation; counters move with entries,
/// refunds and claims.
#[account]
#[derive(InitSpace)]
pub struct Pool {
    /// The pool's UUID in the platform database; also its seed.
    pub pool_id: [u8; 16],
    /// The round (contest) the pool belongs to.
    pub contest_id: [u8; 16],
    /// League creator who gets `creator_share_bps` of the rake; the default key for public pools.
    pub creator: Pubkey,
    /// Paid the rent for the pool and its vault. The vault's rent comes back when the pool
    /// closes; the pool account itself is never closed, so its rent stays.
    pub rent_payer: Pubkey,
    pub entry_amount: u64,
    /// Largest total of entries this pool may hold; counts toward the config's open limit.
    pub max_amount: u64,
    pub rake_bps: u16,
    pub creator_share_bps: u16,
    pub max_entries_per_wallet: u8,
    /// Fewer players at lock and the pool is voided with full refunds.
    pub min_players: u32,
    /// No entries from this moment.
    pub lock_at: i64,
    /// Scheduled final of the round, the base of the settlement deadline.
    pub final_at: i64,
    /// `lock_at` + 30 minutes: no entries root after this, and anyone may void.
    pub root_deadline: i64,
    /// `final_at` + 21 days: no settlement after this, and anyone may void.
    pub settle_deadline: i64,
    pub status: PoolStatus,
    pub entries_root: [u8; 32],
    pub entry_count: u32,
    /// Wallets with at least one entry.
    pub player_count: u32,
    pub total_entered: u64,
    pub refunded: u64,
    pub payouts_root: [u8; 32],
    pub payouts_total: u64,
    pub paid_out: u64,
    pub rake_amount: u64,
    pub bump: u8,
    pub vault_bump: u8,
    /// The league creator's share of the rake, set at settlement and kept in the vault until
    /// `claim_creator` pays it, so the creator can never stop a settlement (review finding 1,
    /// December 2026). Zero once paid, and for pools without a creator share.
    pub creator_owed: u64,
    pub reserved: [u8; 24],
}

impl Pool {
    pub const SPACE: usize = 8 + Pool::INIT_SPACE;

    /// True once nothing more can leave the vault: a settled pool whose payouts and creator
    /// share were all paid, or a voided pool whose entries were all refunded.
    pub fn is_finished(&self) -> bool {
        match self.status {
            PoolStatus::Settled => self.paid_out == self.payouts_total && self.creator_owed == 0,
            PoolStatus::Voided => self.refunded == self.total_entered,
            _ => false,
        }
    }
}

/// Why a pool was voided.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum VoidReason {
    /// Fewer players than the pool's minimum at lock.
    TooFewPlayers,
    /// The settler multisig voided it.
    Settler,
    /// No entries root 30 minutes after lock time; anyone may void.
    RootTimeout,
    /// No settlement 21 days after the scheduled final; anyone may void.
    SettleTimeout,
}

/// Who may void a pool, and why. The settler may void an open or locked pool at any time;
/// anyone else only after the pool missed a deadline. Returns `None` when the void is refused.
pub fn void_reason(
    status: PoolStatus,
    by_settler: bool,
    now: i64,
    root_deadline: i64,
    settle_deadline: i64,
) -> Option<VoidReason> {
    match status {
        PoolStatus::Open | PoolStatus::Locked if by_settler => Some(VoidReason::Settler),
        PoolStatus::Open if now >= root_deadline => Some(VoidReason::RootTimeout),
        PoolStatus::Locked if now >= settle_deadline => Some(VoidReason::SettleTimeout),
        _ => None,
    }
}

/// One paid entry: the record a refund pays back from.
#[account]
#[derive(InitSpace)]
pub struct Entry {
    pub pool: Pubkey,
    pub wallet: Pubkey,
    /// 0, 1 or 2: a wallet's entries are numbered in order.
    pub index: u8,
    pub amount: u64,
    /// Paid the rent for this account and gets it back when it closes.
    pub rent_payer: Pubkey,
    pub bump: u8,
}

impl Entry {
    pub const SPACE: usize = 8 + Entry::INIT_SPACE;
}

/// A wallet's paid claim in one pool. A second claim fails because this account already exists.
#[account]
#[derive(InitSpace)]
pub struct ClaimStatus {
    pub pool: Pubkey,
    pub wallet: Pubkey,
    pub amount: u64,
    /// Paid the rent for this account.
    pub rent_payer: Pubkey,
    pub bump: u8,
}

impl ClaimStatus {
    pub const SPACE: usize = 8 + ClaimStatus::INIT_SPACE;
}

/// The rake of a pool and the creator's part of it, both rounded down:
/// rake = ⌊entries × rake_bps / 10,000⌋, creator share = ⌊rake × creator_share_bps / 10,000⌋.
/// The payouts are exactly the entries minus the rake.
pub fn split_rake(total_entered: u64, rake_bps: u16, creator_share_bps: u16) -> Result<(u64, u64)> {
    let denominator = BPS_DENOMINATOR as u128;
    let rake = (total_entered as u128)
        .checked_mul(rake_bps as u128)
        .ok_or(BracketOracleError::MathOverflow)?
        / denominator;
    let creator_share = rake
        .checked_mul(creator_share_bps as u128)
        .ok_or(BracketOracleError::MathOverflow)?
        / denominator;
    Ok((
        u64::try_from(rake).map_err(|_| BracketOracleError::MathOverflow)?,
        u64::try_from(creator_share).map_err(|_| BracketOracleError::MathOverflow)?,
    ))
}

/// What the operator chooses when it creates a pool.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct CreatePoolParams {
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
}

impl CreatePoolParams {
    /// Checks the parameters against the config's roles and limits and the clock, and returns
    /// the deadlines: entries root by `lock_at` + 30 minutes, settlement by `final_at` + 21 days.
    pub fn validate(
        &self,
        roles: &ConfigRoles,
        limits: &ConfigLimits,
        now: i64,
    ) -> Result<(i64, i64)> {
        require!(
            self.entry_amount > 0 && self.entry_amount <= limits.max_entry_amount,
            BracketOracleError::InvalidEntryAmount
        );
        require!(
            self.max_amount >= self.entry_amount && self.max_amount <= limits.max_pool_amount,
            BracketOracleError::InvalidPoolLimit
        );
        require!(
            self.rake_bps <= limits.max_rake_bps,
            BracketOracleError::RakeAboveMax
        );
        require!(
            self.creator_share_bps <= BPS_DENOMINATOR
                && (self.creator != Pubkey::default() || self.creator_share_bps == 0),
            BracketOracleError::InvalidCreatorShare
        );
        require!(
            self.creator_share_bps <= limits.max_creator_share_bps,
            BracketOracleError::CreatorShareAboveMax
        );
        // The operator signs pools alone, so it must not be able to name itself, or any other
        // key of the platform, as the one who gets part of the rake.
        require!(
            ![roles.admin, roles.settler, roles.operator, roles.treasury].contains(&self.creator),
            BracketOracleError::CreatorIsRole
        );
        require!(
            (1..=MAX_ENTRIES_PER_WALLET).contains(&self.max_entries_per_wallet),
            BracketOracleError::InvalidEntriesPerWallet
        );
        let smallest_pool = (self.min_players as u64)
            .checked_mul(self.entry_amount)
            .ok_or(BracketOracleError::MathOverflow)?;
        require!(
            self.min_players >= 1 && smallest_pool <= self.max_amount,
            BracketOracleError::InvalidMinPlayers
        );
        require!(self.lock_at > now, BracketOracleError::LockInPast);
        require!(
            self.lock_at - now <= MAX_LOCK_LEAD_SECS,
            BracketOracleError::LockTooFar
        );
        require!(
            self.final_at >= self.lock_at,
            BracketOracleError::FinalBeforeLock
        );
        require!(
            self.final_at - self.lock_at <= MAX_ROUND_SECS,
            BracketOracleError::RoundTooLong
        );
        let root_deadline = self
            .lock_at
            .checked_add(ROOT_DEADLINE_SECS)
            .ok_or(BracketOracleError::MathOverflow)?;
        let settle_deadline = self
            .final_at
            .checked_add(SETTLE_DEADLINE_SECS)
            .ok_or(BracketOracleError::MathOverflow)?;
        Ok((root_deadline, settle_deadline))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const USDC: u64 = 1_000_000;

    fn roles() -> ConfigRoles {
        let admin = Pubkey::new_unique();
        ConfigRoles {
            admin,
            settler: Pubkey::new_unique(),
            operator: Pubkey::new_unique(),
            treasury: admin,
        }
    }

    fn limits() -> ConfigLimits {
        ConfigLimits {
            max_entry_amount: 25 * USDC,
            max_pool_amount: 5_000 * USDC,
            max_open_amount: 20_000 * USDC,
            max_rake_bps: 1_000,
            max_creator_share_bps: 3_000,
        }
    }

    fn code(result: Result<impl std::fmt::Debug>) -> u32 {
        match result.unwrap_err() {
            Error::AnchorError(error) => error.error_code_number,
            other => panic!("expected an Anchor error, got {other:?}"),
        }
    }

    fn expected(error: BracketOracleError) -> u32 {
        error as u32 + anchor_lang::error::ERROR_CODE_OFFSET
    }

    #[test]
    fn config_space_matches_layout() {
        let config = Config {
            admin: Pubkey::new_unique(),
            settler: Pubkey::new_unique(),
            operator: Pubkey::new_unique(),
            treasury: Pubkey::new_unique(),
            usdc_mint: Pubkey::new_unique(),
            max_entry_amount: u64::MAX,
            max_pool_amount: u64::MAX,
            max_open_amount: u64::MAX,
            open_amount: u64::MAX,
            max_rake_bps: u16::MAX,
            paused: true,
            bump: 255,
            fee_vault_bump: 254,
            max_creator_share_bps: u16::MAX,
            reserved: [0; 61],
        };
        let mut data = Vec::new();
        config.try_serialize(&mut data).unwrap();
        assert_eq!(data.len(), Config::SPACE);
        // The size never changes: new fields come out of `reserved`.
        assert_eq!(Config::SPACE, 268);
        assert_eq!(Config::SPACE, 8 + 5 * 32 + 4 * 8 + 2 + 1 + 1 + 1 + 2 + 61);
    }

    #[test]
    fn launch_roles_and_limits_are_valid() {
        roles().validate().unwrap();
        limits().validate().unwrap();
    }

    #[test]
    fn every_role_needs_an_address() {
        for blank in 0..4 {
            let mut roles = roles();
            let slot = match blank {
                0 => &mut roles.admin,
                1 => &mut roles.settler,
                2 => &mut roles.operator,
                _ => &mut roles.treasury,
            };
            *slot = Pubkey::default();
            assert_eq!(
                code(roles.validate()),
                expected(BracketOracleError::MissingRole)
            );
        }
    }

    #[test]
    fn the_operator_holds_no_other_role() {
        let base = roles();
        for other in [base.admin, base.settler, base.treasury] {
            let roles = ConfigRoles {
                operator: other,
                ..base
            };
            assert_eq!(
                code(roles.validate()),
                expected(BracketOracleError::OperatorSharesRole)
            );
        }
    }

    #[test]
    fn limits_must_be_positive_and_ordered() {
        let cases = [
            ConfigLimits {
                max_entry_amount: 0,
                ..limits()
            },
            ConfigLimits {
                max_entry_amount: 5_001 * USDC,
                ..limits()
            },
            ConfigLimits {
                max_pool_amount: 20_001 * USDC,
                ..limits()
            },
        ];
        for limits in cases {
            assert_eq!(
                code(limits.validate()),
                expected(BracketOracleError::InvalidLimits)
            );
        }
        let equal = ConfigLimits {
            max_entry_amount: 25 * USDC,
            max_pool_amount: 25 * USDC,
            max_open_amount: 25 * USDC,
            max_rake_bps: 0,
            max_creator_share_bps: 0,
        };
        equal.validate().unwrap();
    }

    #[test]
    fn rake_stays_within_one_whole() {
        let full = ConfigLimits {
            max_rake_bps: 10_000,
            ..limits()
        };
        full.validate().unwrap();
        let over = ConfigLimits {
            max_rake_bps: 10_001,
            ..limits()
        };
        assert_eq!(
            code(over.validate()),
            expected(BracketOracleError::InvalidRake)
        );
    }

    #[test]
    fn an_update_changes_only_what_it_names() {
        let (roles, limits) = (roles(), limits());
        let settler = Pubkey::new_unique();
        let update = ConfigUpdate {
            settler: Some(settler),
            max_pool_amount: Some(2_500 * USDC),
            ..ConfigUpdate::default()
        };
        let (new_roles, new_limits, paused) = update.apply(roles, limits, true).unwrap();
        assert_eq!(new_roles, ConfigRoles { settler, ..roles });
        assert_eq!(
            new_limits,
            ConfigLimits {
                max_pool_amount: 2_500 * USDC,
                ..limits
            }
        );
        assert!(paused);
    }

    #[test]
    fn an_update_can_lift_the_pause() {
        let update = ConfigUpdate {
            paused: Some(false),
            ..ConfigUpdate::default()
        };
        let (_, _, paused) = update.apply(roles(), limits(), true).unwrap();
        assert!(!paused);
    }

    #[test]
    fn an_empty_update_is_refused() {
        assert_eq!(
            code(ConfigUpdate::default().apply(roles(), limits(), false)),
            expected(BracketOracleError::EmptyConfigUpdate)
        );
    }

    #[test]
    fn an_update_is_checked_as_a_whole() {
        let roles = roles();
        let to_admin = ConfigUpdate {
            operator: Some(roles.admin),
            ..ConfigUpdate::default()
        };
        assert_eq!(
            code(to_admin.apply(roles, limits(), false)),
            expected(BracketOracleError::OperatorSharesRole)
        );
        let pool_above_open = ConfigUpdate {
            max_pool_amount: Some(30_000 * USDC),
            ..ConfigUpdate::default()
        };
        assert_eq!(
            code(pool_above_open.apply(roles, limits(), false)),
            expected(BracketOracleError::InvalidLimits)
        );
    }

    const NOW: i64 = 1_765_000_000;

    fn params() -> CreatePoolParams {
        CreatePoolParams {
            pool_id: [1; 16],
            contest_id: [2; 16],
            creator: Pubkey::default(),
            entry_amount: 5 * USDC,
            max_amount: 5_000 * USDC,
            rake_bps: 1_000,
            creator_share_bps: 0,
            max_entries_per_wallet: 3,
            min_players: 10,
            lock_at: NOW + 3_600,
            final_at: NOW + 3 * 86_400,
        }
    }

    #[test]
    fn pool_and_entry_spaces_match_layout() {
        assert_eq!(
            Pool::SPACE,
            8 + 16
                + 16
                + 32
                + 32
                + 8
                + 8
                + 2
                + 2
                + 1
                + 4
                + 4 * 8
                + 1
                + 32
                + 4
                + 4
                + 8
                + 8
                + 32
                + 8 * 3
                + 1
                + 1
                + 8
                + 24
        );
        // The size never changes: `creator_owed` came out of `reserved`.
        assert_eq!(Pool::SPACE, 308);
        assert_eq!(Entry::SPACE, 8 + 32 + 32 + 1 + 8 + 32 + 1);
    }

    #[test]
    fn a_public_pool_gets_both_deadlines() {
        let (root, settle) = params().validate(&roles(), &limits(), NOW).unwrap();
        assert_eq!(root, NOW + 3_600 + 30 * 60);
        assert_eq!(settle, NOW + 3 * 86_400 + 21 * 86_400);
    }

    #[test]
    fn a_league_may_give_its_creator_a_share() {
        let league = CreatePoolParams {
            creator: Pubkey::new_unique(),
            creator_share_bps: 3_000,
            max_entries_per_wallet: 1,
            min_players: 2,
            ..params()
        };
        league.validate(&roles(), &limits(), NOW).unwrap();
    }

    #[test]
    fn pool_parameters_stay_within_the_config() {
        let cases = [
            (
                CreatePoolParams {
                    entry_amount: 0,
                    ..params()
                },
                BracketOracleError::InvalidEntryAmount,
            ),
            (
                CreatePoolParams {
                    entry_amount: 26 * USDC,
                    ..params()
                },
                BracketOracleError::InvalidEntryAmount,
            ),
            (
                CreatePoolParams {
                    max_amount: 5_001 * USDC,
                    ..params()
                },
                BracketOracleError::InvalidPoolLimit,
            ),
            (
                CreatePoolParams {
                    max_amount: 4 * USDC,
                    min_players: 1,
                    ..params()
                },
                BracketOracleError::InvalidPoolLimit,
            ),
            (
                CreatePoolParams {
                    rake_bps: 1_001,
                    ..params()
                },
                BracketOracleError::RakeAboveMax,
            ),
            (
                CreatePoolParams {
                    creator_share_bps: 3_000,
                    ..params()
                },
                BracketOracleError::InvalidCreatorShare,
            ),
            (
                CreatePoolParams {
                    creator: Pubkey::new_unique(),
                    creator_share_bps: 10_001,
                    ..params()
                },
                BracketOracleError::InvalidCreatorShare,
            ),
            (
                CreatePoolParams {
                    max_entries_per_wallet: 0,
                    ..params()
                },
                BracketOracleError::InvalidEntriesPerWallet,
            ),
            (
                CreatePoolParams {
                    max_entries_per_wallet: 4,
                    ..params()
                },
                BracketOracleError::InvalidEntriesPerWallet,
            ),
            (
                CreatePoolParams {
                    min_players: 0,
                    ..params()
                },
                BracketOracleError::InvalidMinPlayers,
            ),
            (
                CreatePoolParams {
                    min_players: 1_001,
                    ..params()
                },
                BracketOracleError::InvalidMinPlayers,
            ),
            (
                CreatePoolParams {
                    lock_at: NOW,
                    ..params()
                },
                BracketOracleError::LockInPast,
            ),
            (
                CreatePoolParams {
                    final_at: NOW + 3_599,
                    ..params()
                },
                BracketOracleError::FinalBeforeLock,
            ),
        ];
        for (params, error) in cases {
            assert_eq!(
                code(params.validate(&roles(), &limits(), NOW)),
                expected(error)
            );
        }
    }

    #[test]
    fn a_pool_locks_within_sixty_days_and_ends_within_forty_five_more() {
        let longest = CreatePoolParams {
            lock_at: NOW + MAX_LOCK_LEAD_SECS,
            final_at: NOW + MAX_LOCK_LEAD_SECS + MAX_ROUND_SECS,
            ..params()
        };
        let (root, settle) = longest.validate(&roles(), &limits(), NOW).unwrap();
        assert_eq!(root, longest.lock_at + ROOT_DEADLINE_SECS);
        assert_eq!(settle, longest.final_at + SETTLE_DEADLINE_SECS);

        let lock_too_far = CreatePoolParams {
            lock_at: longest.lock_at + 1,
            final_at: longest.lock_at + 1,
            ..params()
        };
        assert_eq!(
            code(lock_too_far.validate(&roles(), &limits(), NOW)),
            expected(BracketOracleError::LockTooFar)
        );
        let round_too_long = CreatePoolParams {
            final_at: longest.final_at + 1,
            ..longest
        };
        assert_eq!(
            code(round_too_long.validate(&roles(), &limits(), NOW)),
            expected(BracketOracleError::RoundTooLong)
        );
        // A century ahead (review finding 4) is refused before any deadline is computed.
        let century = CreatePoolParams {
            lock_at: i64::MAX - 10,
            final_at: i64::MAX - 10,
            ..params()
        };
        assert_eq!(
            code(century.validate(&roles(), &limits(), NOW)),
            expected(BracketOracleError::LockTooFar)
        );
    }

    #[test]
    fn the_creator_share_is_capped_by_the_config() {
        let league = CreatePoolParams {
            creator: Pubkey::new_unique(),
            creator_share_bps: 3_001,
            ..params()
        };
        assert_eq!(
            code(league.validate(&roles(), &limits(), NOW)),
            expected(BracketOracleError::CreatorShareAboveMax)
        );
        let higher_cap = ConfigLimits {
            max_creator_share_bps: 10_000,
            ..limits()
        };
        league.validate(&roles(), &higher_cap, NOW).unwrap();
    }

    #[test]
    fn no_role_key_can_be_a_creator() {
        let roles = roles();
        for role in [roles.admin, roles.settler, roles.operator, roles.treasury] {
            for share in [0, 3_000] {
                let league = CreatePoolParams {
                    creator: role,
                    creator_share_bps: share,
                    ..params()
                };
                assert_eq!(
                    code(league.validate(&roles, &limits(), NOW)),
                    expected(BracketOracleError::CreatorIsRole)
                );
            }
        }
    }

    #[test]
    fn the_creator_share_limit_stays_within_one_whole() {
        let over = ConfigLimits {
            max_creator_share_bps: 10_001,
            ..limits()
        };
        assert_eq!(
            code(over.validate()),
            expected(BracketOracleError::InvalidCreatorShareLimit)
        );
        let update = ConfigUpdate {
            max_creator_share_bps: Some(2_000),
            ..ConfigUpdate::default()
        };
        let (_, limits, _) = update.apply(roles(), limits(), false).unwrap();
        assert_eq!(limits.max_creator_share_bps, 2_000);
    }

    #[test]
    fn the_settler_voids_open_and_locked_pools_at_any_time() {
        for status in [PoolStatus::Open, PoolStatus::Locked] {
            assert_eq!(
                void_reason(status, true, 0, 100, 200),
                Some(VoidReason::Settler)
            );
        }
    }

    #[test]
    fn anyone_voids_only_after_a_missed_deadline() {
        assert_eq!(void_reason(PoolStatus::Open, false, 99, 100, 200), None);
        assert_eq!(
            void_reason(PoolStatus::Open, false, 100, 100, 200),
            Some(VoidReason::RootTimeout)
        );
        assert_eq!(void_reason(PoolStatus::Locked, false, 199, 100, 200), None);
        assert_eq!(
            void_reason(PoolStatus::Locked, false, 200, 100, 200),
            Some(VoidReason::SettleTimeout)
        );
    }

    #[test]
    fn settled_and_voided_pools_stay_as_they_are() {
        for status in [PoolStatus::Settled, PoolStatus::Voided, PoolStatus::Closed] {
            for by_settler in [true, false] {
                assert_eq!(void_reason(status, by_settler, i64::MAX, 0, 0), None);
            }
        }
    }

    #[test]
    fn rake_is_ten_percent_rounded_down() {
        assert_eq!(split_rake(450 * USDC, 1_000, 0).unwrap(), (45 * USDC, 0));
        // 3 × $1.000003: 300,000.9 base units of rake, rounded down.
        assert_eq!(split_rake(3_000_009, 1_000, 0).unwrap(), (300_000, 0));
        assert_eq!(split_rake(0, 1_000, 0).unwrap(), (0, 0));
        assert_eq!(
            split_rake(u64::MAX, 10_000, 10_000).unwrap(),
            (u64::MAX, u64::MAX)
        );
    }

    #[test]
    fn a_league_creator_gets_thirty_percent_of_the_rake() {
        // A $10 league of 7: $70 in, $7 rake, $2.10 to the creator.
        assert_eq!(
            split_rake(70 * USDC, 1_000, 3_000).unwrap(),
            (7 * USDC, 2_100_000)
        );
        // Rounding down never gives the creator more than the rake.
        let (rake, share) = split_rake(1_234_567, 1_000, 3_333).unwrap();
        assert!(share <= rake);
        assert_eq!((rake, share), (123_456, 41_147));
    }

    fn pool(status: PoolStatus) -> Pool {
        Pool {
            pool_id: [1; 16],
            contest_id: [2; 16],
            creator: Pubkey::default(),
            rent_payer: Pubkey::new_unique(),
            entry_amount: 5 * USDC,
            max_amount: 5_000 * USDC,
            rake_bps: 1_000,
            creator_share_bps: 0,
            max_entries_per_wallet: 3,
            min_players: 10,
            lock_at: 0,
            final_at: 0,
            root_deadline: 0,
            settle_deadline: 0,
            status,
            entries_root: [0; 32],
            entry_count: 10,
            player_count: 10,
            total_entered: 50 * USDC,
            refunded: 0,
            payouts_root: [0; 32],
            payouts_total: 45 * USDC,
            paid_out: 0,
            rake_amount: 5 * USDC,
            bump: 255,
            vault_bump: 254,
            creator_owed: 0,
            reserved: [0; 24],
        }
    }

    #[test]
    fn a_pool_is_finished_only_when_nothing_more_can_leave_the_vault() {
        let mut settled = pool(PoolStatus::Settled);
        assert!(!settled.is_finished());
        settled.paid_out = 45 * USDC;
        assert!(settled.is_finished());
        // A creator share still in the vault keeps the pool open until `claim_creator`.
        settled.creator_owed = 1_500_000;
        assert!(!settled.is_finished());

        let mut voided = pool(PoolStatus::Voided);
        voided.refunded = 45 * USDC;
        assert!(!voided.is_finished());
        voided.refunded = 50 * USDC;
        assert!(voided.is_finished());

        for status in [PoolStatus::Open, PoolStatus::Locked, PoolStatus::Closed] {
            let mut other = pool(status);
            other.paid_out = other.payouts_total;
            other.refunded = other.total_entered;
            assert!(!other.is_finished());
        }
    }
}
