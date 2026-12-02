//! Bracket Oracle on-chain program: an escrow for USDC bracket pools.
//!
//! Stage 3 builds it task by task (see `SECURITY.md` and the README). So far: the config (who
//! may do what, the only currency, the limits and the pause), pools, paid entries, lock, void,
//! refunds, settlement, claims, the league creator's share, rake withdrawal, closing finished
//! pools and getting the rent of their entries and claim records back.

use anchor_lang::prelude::*;

pub mod constants;
pub mod error;
pub mod events;
pub mod instructions;
pub mod merkle;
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

    /// Records the entries root and closes the pool to entries; from lock time on, with fewer
    /// players than the minimum, it voids the pool instead. `entry_count` and `total_entered`
    /// name the entries the root was built from and must match the pool. Signed by the
    /// operator, before lock time + 30 minutes.
    pub fn lock(
        ctx: Context<Lock>,
        entries_root: [u8; 32],
        entry_count: u32,
        total_entered: u64,
    ) -> Result<()> {
        lock_handler(ctx, entries_root, entry_count, total_entered)
    }

    /// Voids an open or locked pool: the settler at any time, anyone after a missed deadline.
    pub fn void(ctx: Context<Void>) -> Result<()> {
        void_handler(ctx)
    }

    /// Pays one entry of a voided pool back to its wallet and closes the entry. Anyone may send it.
    pub fn refund(ctx: Context<Refund>) -> Result<()> {
        refund_handler(ctx)
    }

    /// Records the payouts root of a locked pool and takes the rake, which the program computes
    /// itself: payouts and rake must add up to the entries exactly. The treasury's part goes to
    /// the rake vault; a league creator's part waits in the vault for `claim_creator`. Signed by
    /// the settler multisig, before the scheduled final + 21 days.
    pub fn settle(ctx: Context<Settle>, payouts_root: [u8; 32], payouts_total: u64) -> Result<()> {
        settle_handler(ctx, payouts_root, payouts_total)
    }

    /// Pays a wallet its amount from a settled pool against a merkle proof, once. Anyone may send it.
    pub fn claim(ctx: Context<Claim>, amount: u64, proof: Vec<[u8; 32]>) -> Result<()> {
        claim_handler(ctx, amount, proof)
    }

    /// Pays a settled league's creator its share of the rake, once. Anyone may send it.
    pub fn claim_creator(ctx: Context<ClaimCreator>) -> Result<()> {
        claim_creator_handler(ctx)
    }

    /// Moves rake from the rake vault to the treasury's USDC account. Signed by the treasury.
    pub fn withdraw_fees(ctx: Context<WithdrawFees>, amount: u64) -> Result<()> {
        withdraw_fees_handler(ctx, amount)
    }

    /// Closes the vault of a finished pool and marks the pool Closed. Signed by the operator.
    pub fn close(ctx: Context<ClosePool>) -> Result<()> {
        close_handler(ctx)
    }

    /// Closes one entry of a settled or closed pool, or one claim record of a closed pool, and
    /// sends its rent back to whoever paid it. Anyone may send it.
    pub fn reclaim_rent(ctx: Context<ReclaimRent>) -> Result<()> {
        reclaim_rent_handler(ctx)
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
