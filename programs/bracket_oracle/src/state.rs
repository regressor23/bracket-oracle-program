use anchor_lang::prelude::*;

use crate::constants::BPS_DENOMINATOR;
use crate::error::BracketOracleError;

/// Singleton settings of the program: who may do what, the currency and the limits.
#[account]
#[derive(InitSpace)]
pub struct Config {
    /// Squads multisig with a timelock: program upgrades and `update_config`.
    pub admin: Pubkey,
    /// Squads multisig 2 of 3: `settle`, `void` and `pause`.
    pub settler: Pubkey,
    /// Backend key: `create_pool`, `lock` and `close`. It never moves money.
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
    /// Room for fields added by a reviewed upgrade, so the account never needs resizing.
    pub reserved: [u8; 64],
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
        }
    }

    pub fn set_roles(&mut self, roles: &ConfigRoles) {
        self.admin = roles.admin;
        self.settler = roles.settler;
        self.operator = roles.operator;
        self.treasury = roles.treasury;
    }

    pub fn set_limits(&mut self, limits: &ConfigLimits) {
        self.max_entry_amount = limits.max_entry_amount;
        self.max_pool_amount = limits.max_pool_amount;
        self.max_open_amount = limits.max_open_amount;
        self.max_rake_bps = limits.max_rake_bps;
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
        };
        roles.validate()?;
        limits.validate()?;
        Ok((roles, limits, self.paused.unwrap_or(paused)))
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
            reserved: [0; 64],
        };
        let mut data = Vec::new();
        config.try_serialize(&mut data).unwrap();
        assert_eq!(data.len(), Config::SPACE);
        assert_eq!(Config::SPACE, 8 + 5 * 32 + 4 * 8 + 2 + 1 + 1 + 64);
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
}
