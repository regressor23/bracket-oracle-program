use anchor_lang::prelude::*;

use crate::constants::{CLAIM_SEED, ENTRY_SEED, POOL_SEED};
use crate::error::BracketOracleError;
use crate::events::RentReclaimed;
use crate::state::{ClaimStatus, Entry, Pool, PoolStatus};

/// Anyone may send it. Once a pool is closed, nothing can be claimed or refunded from it, so
/// its entries and claim records are no longer needed: each call closes one of them and sends
/// its rent back to whoever paid it (stage 3 decision of 2 December 2026).
#[derive(Accounts)]
pub struct ReclaimRent<'info> {
    #[account(seeds = [POOL_SEED, pool.pool_id.as_ref()], bump = pool.bump)]
    pub pool: Account<'info, Pool>,
    #[account(
        mut,
        seeds = [ENTRY_SEED, pool.key().as_ref(), entry.wallet.as_ref(), &[entry.index]],
        bump = entry.bump,
        has_one = pool,
        has_one = rent_payer,
        close = rent_payer,
    )]
    pub entry: Option<Account<'info, Entry>>,
    #[account(
        mut,
        seeds = [CLAIM_SEED, pool.key().as_ref(), claim_status.wallet.as_ref()],
        bump = claim_status.bump,
        has_one = pool,
        has_one = rent_payer,
        close = rent_payer,
    )]
    pub claim_status: Option<Account<'info, ClaimStatus>>,
    /// CHECK: must be the closed account's recorded rent payer (`has_one` above); it only
    /// receives lamports.
    #[account(mut)]
    pub rent_payer: UncheckedAccount<'info>,
}

pub fn reclaim_rent_handler(ctx: Context<ReclaimRent>) -> Result<()> {
    require!(
        ctx.accounts.pool.status == PoolStatus::Closed,
        BracketOracleError::PoolNotClosed
    );
    let (account, lamports) = match (&ctx.accounts.entry, &ctx.accounts.claim_status) {
        (Some(entry), None) => (entry.key(), entry.to_account_info().lamports()),
        (None, Some(claim)) => (claim.key(), claim.to_account_info().lamports()),
        _ => return err!(BracketOracleError::ReclaimOneAccount),
    };
    emit!(RentReclaimed {
        pool: ctx.accounts.pool.key(),
        account,
        rent_payer: ctx.accounts.rent_payer.key(),
        lamports,
    });
    Ok(())
}
