use anchor_lang::prelude::*;

use crate::constants::CONFIG_SEED;
use crate::error::BracketOracleError;
use crate::events::Paused;
use crate::state::Config;

/// Signed by the settler without a timelock, so an incident can be stopped at once. It only
/// turns the pause on; lifting it goes through the admin and its timelock (stage 3 decision 5).
#[derive(Accounts)]
pub struct Pause<'info> {
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = settler @ BracketOracleError::NotSettler,
    )]
    pub config: Account<'info, Config>,
    pub settler: Signer<'info>,
}

pub fn pause_handler(ctx: Context<Pause>) -> Result<()> {
    // Pausing twice is not an error: in an incident the button must always work.
    ctx.accounts.config.paused = true;
    emit!(Paused {
        settler: ctx.accounts.settler.key(),
        unix_timestamp: Clock::get()?.unix_timestamp,
    });
    Ok(())
}
