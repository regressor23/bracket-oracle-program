use anchor_lang::prelude::*;

use crate::constants::{CONFIG_SEED, POOL_SEED};
use crate::error::BracketOracleError;
use crate::events::{PoolLocked, PoolVoided};
use crate::state::{Config, Pool, PoolStatus, VoidReason};

/// Signed by the operator. It records the entries root and moves no money. The pause does not
/// stop it: a pool already holding entries must still reach a root or a refund.
///
/// The operator names the entry count and total it built the root from, and the program refuses
/// the root if an entry landed in between (review finding 5, December 2026). A pool short of
/// players is voided here only from lock time on: before it, the pool may still fill, and only
/// the settler may cancel it.
#[derive(Accounts)]
pub struct Lock<'info> {
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = operator @ BracketOracleError::NotOperator,
    )]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [POOL_SEED, pool.pool_id.as_ref()], bump = pool.bump)]
    pub pool: Account<'info, Pool>,
    pub operator: Signer<'info>,
}

pub fn lock_handler(
    ctx: Context<Lock>,
    entries_root: [u8; 32],
    entry_count: u32,
    total_entered: u64,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let pool_key = ctx.accounts.pool.key();
    let pool = &mut ctx.accounts.pool;
    require!(
        pool.status == PoolStatus::Open,
        BracketOracleError::PoolNotOpen
    );
    // A root may come early (the schedule moved forward) but never 30 minutes after lock time:
    // by then a series may be over, and from that moment anyone may void the pool instead.
    require!(
        now < pool.root_deadline,
        BracketOracleError::RootDeadlinePassed
    );

    if pool.player_count < pool.min_players {
        require!(now >= pool.lock_at, BracketOracleError::TooEarlyToVoid);
        pool.status = PoolStatus::Voided;
        ctx.accounts.config.release(pool.max_amount)?;
        emit!(PoolVoided {
            pool: pool_key,
            reason: VoidReason::TooFewPlayers,
            by: ctx.accounts.operator.key(),
            total_entered: pool.total_entered,
            unix_timestamp: now,
        });
        return Ok(());
    }

    require!(
        entries_root != [0; 32],
        BracketOracleError::EmptyEntriesRoot
    );
    require!(
        entry_count == pool.entry_count && total_entered == pool.total_entered,
        BracketOracleError::EntriesMismatch
    );
    pool.status = PoolStatus::Locked;
    pool.entries_root = entries_root;
    emit!(PoolLocked {
        pool: pool_key,
        entries_root,
        entry_count: pool.entry_count,
        player_count: pool.player_count,
        total_entered: pool.total_entered,
        unix_timestamp: now,
    });
    Ok(())
}
