use anchor_lang::prelude::*;
use anchor_spl::token::{self, CloseAccount, Mint, Token, TokenAccount, TransferChecked};

use crate::constants::{CONFIG_SEED, FEES_SEED, POOL_SEED, VAULT_SEED};
use crate::error::BracketOracleError;
use crate::events::PoolClosed;
use crate::state::{Config, Pool, PoolStatus};

/// Signed by the operator once a pool is finished: every payout claimed, or every entry
/// refunded. Anything still in the vault — tokens someone sent there directly — goes to the rake
/// vault; the vault's rent goes back to whoever paid it. The pool account stays, marked Closed,
/// as the public record of its roots.
#[derive(Accounts)]
pub struct ClosePool<'info> {
    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = operator @ BracketOracleError::NotOperator,
        has_one = usdc_mint @ BracketOracleError::WrongMint,
    )]
    pub config: Account<'info, Config>,
    #[account(
        mut,
        seeds = [POOL_SEED, pool.pool_id.as_ref()],
        bump = pool.bump,
        has_one = rent_payer,
    )]
    pub pool: Account<'info, Pool>,
    #[account(mut, seeds = [VAULT_SEED, pool.key().as_ref()], bump = pool.vault_bump)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut, seeds = [FEES_SEED, usdc_mint.key().as_ref()], bump = config.fee_vault_bump)]
    pub fee_vault: Account<'info, TokenAccount>,
    /// CHECK: must be the pool's recorded rent payer (`has_one` above); it only receives lamports.
    #[account(mut)]
    pub rent_payer: UncheckedAccount<'info>,
    pub usdc_mint: Account<'info, Mint>,
    pub operator: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

pub fn close_handler(ctx: Context<ClosePool>) -> Result<()> {
    require!(
        ctx.accounts.pool.is_finished(),
        BracketOracleError::PoolNotFinished
    );
    let pool = &ctx.accounts.pool;
    let signer_seeds: &[&[&[u8]]] = &[&[POOL_SEED, pool.pool_id.as_ref(), &[pool.bump]]];
    let leftover = ctx.accounts.vault.amount;
    if leftover > 0 {
        token::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.vault.to_account_info(),
                    mint: ctx.accounts.usdc_mint.to_account_info(),
                    to: ctx.accounts.fee_vault.to_account_info(),
                    authority: ctx.accounts.pool.to_account_info(),
                },
                signer_seeds,
            ),
            leftover,
            ctx.accounts.usdc_mint.decimals,
        )?;
    }
    token::close_account(CpiContext::new_with_signer(
        ctx.accounts.token_program.key(),
        CloseAccount {
            account: ctx.accounts.vault.to_account_info(),
            destination: ctx.accounts.rent_payer.to_account_info(),
            authority: ctx.accounts.pool.to_account_info(),
        },
        signer_seeds,
    ))?;

    let pool_key = ctx.accounts.pool.key();
    ctx.accounts.pool.status = PoolStatus::Closed;
    emit!(PoolClosed {
        pool: pool_key,
        leftover,
        unix_timestamp: Clock::get()?.unix_timestamp,
    });
    Ok(())
}
