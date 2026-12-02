use anchor_lang::prelude::*;

use crate::constants::{CONFIG_SEED, POOL_SEED};
use crate::error::BracketOracleError;
use crate::events::PoolVoided;
use crate::state::{void_reason, Config, Pool, PoolStatus};

/// The settler multisig may void an open or locked pool at any time. Anyone may void a pool
/// that missed a deadline: no entries root 30 minutes after lock time, or no settlement 21 days
/// after the scheduled final. The pause does not stop it.
#[derive(Accounts)]
pub struct Void<'info> {
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [POOL_SEED, pool.pool_id.as_ref()], bump = pool.bump)]
    pub pool: Account<'info, Pool>,
    pub authority: Signer<'info>,
}

pub fn void_handler(ctx: Context<Void>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let pool_key = ctx.accounts.pool.key();
    let by = ctx.accounts.authority.key();
    let pool = &mut ctx.accounts.pool;
    require!(
        matches!(pool.status, PoolStatus::Open | PoolStatus::Locked),
        BracketOracleError::PoolNotVoidable
    );
    let reason = void_reason(
        pool.status,
        by == ctx.accounts.config.settler,
        now,
        pool.root_deadline,
        pool.settle_deadline,
    )
    .ok_or(BracketOracleError::VoidNotAllowed)?;

    pool.status = PoolStatus::Voided;
    ctx.accounts.config.release(pool.max_amount)?;
    emit!(PoolVoided {
        pool: pool_key,
        reason,
        by,
        total_entered: pool.total_entered,
        unix_timestamp: now,
    });
    Ok(())
}
