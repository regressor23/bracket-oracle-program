//! Bracket Oracle on-chain program: an escrow for USDC bracket pools.
//!
//! Stage 3 builds it task by task (see `SECURITY.md` and the README). So far: the config (who
//! may do what, the only currency, the limits and the pause), pools and paid entries.

use anchor_lang::prelude::*;

pub mod constants;
pub mod error;
pub mod events;
pub mod instructions;
pub mod state;

pub use constants::*;
pub use instructions::*;
pub use state::*;

declare_id!("8RDMewh6hyF8dhHxsKDZZrhjnqkymtxLyHnHZaADciLv");

#[program]
pub mod bracket_oracle {
    use super::*;

    /// Creates the config once. Only the program's upgrade authority may call it.
    pub fn initialize_config(
        ctx: Context<InitializeConfig>,
        roles: ConfigRoles,
        limits: ConfigLimits,
    ) -> Result<()> {
        initialize_config_handler(ctx, roles, limits)
    }

    /// Changes roles, limits or the pause. Signed by the admin multisig after its timelock.
    pub fn update_config(ctx: Context<UpdateConfig>, update: ConfigUpdate) -> Result<()> {
        update_config_handler(ctx, update)
    }

    /// Stops new pools and entries at once. Signed by the settler multisig, no timelock.
    pub fn pause(ctx: Context<Pause>) -> Result<()> {
        pause_handler(ctx)
    }

    /// Opens a USDC pool with its vault. Signed by the operator; parameters never change.
    pub fn create_pool(ctx: Context<CreatePool>, params: CreatePoolParams) -> Result<()> {
        create_pool_handler(ctx, params)
    }

    /// Pays one entry into an open pool before its lock. `index` numbers the wallet's entries
    /// from 0.
    pub fn enter(ctx: Context<Enter>, index: u8) -> Result<()> {
        enter_handler(ctx, index)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_pda_is_deterministic() {
        let (first, _) = Pubkey::find_program_address(&[CONFIG_SEED], &crate::ID);
        let (second, _) = Pubkey::find_program_address(&[CONFIG_SEED], &crate::ID);
        assert_eq!(first, second);
    }

    /// The devnet deploy workflow checks the program keypair against `declare_id!`,
    /// and clients read the address from `Anchor.toml`; all of them must agree.
    #[test]
    fn anchor_toml_program_ids_match_declare_id() {
        let anchor_toml = include_str!("../../../Anchor.toml");
        let ids: Vec<&str> = anchor_toml
            .lines()
            .filter_map(|line| line.trim().strip_prefix("bracket_oracle = "))
            .map(|value| value.trim_matches('"'))
            .collect();
        assert_eq!(ids.len(), 2, "expected localnet and devnet entries");
        for id in ids {
            assert_eq!(id, crate::ID.to_string());
        }
    }
}
