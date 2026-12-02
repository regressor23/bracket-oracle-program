use anchor_lang::prelude::*;

use crate::constants::CONFIG_SEED;
use crate::error::BracketOracleError;
use crate::events::ConfigUpdated;
use crate::state::{Config, ConfigUpdate};

/// Signed by the admin: a Squads multisig whose timelock delays every change.
#[derive(Accounts)]
pub struct UpdateConfig<'info> {
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ BracketOracleError::NotAdmin,
    )]
    pub config: Account<'info, Config>,
    pub admin: Signer<'info>,
}

pub fn update_config_handler(ctx: Context<UpdateConfig>, update: ConfigUpdate) -> Result<()> {
    let config = &mut ctx.accounts.config;
    let (roles, limits, paused) = update.apply(config.roles(), config.limits(), config.paused)?;
    config.set_roles(&roles);
    config.set_limits(&limits);
    config.paused = paused;

    emit!(ConfigUpdated {
        settler: roles.settler,
        operator: roles.operator,
        treasury: roles.treasury,
        max_entry_amount: limits.max_entry_amount,
        max_pool_amount: limits.max_pool_amount,
        max_open_amount: limits.max_open_amount,
        max_rake_bps: limits.max_rake_bps,
        max_creator_share_bps: limits.max_creator_share_bps,
        paused,
    });
    Ok(())
}
