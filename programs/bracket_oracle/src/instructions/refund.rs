use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};

use crate::constants::{CONFIG_SEED, ENTRY_SEED, POOL_SEED, VAULT_SEED};
use crate::error::BracketOracleError;
use crate::events::Refunded;
use crate::state::{Config, Entry, Pool, PoolStatus};

/// Anyone may send it — the player or the backend: the money can only go to the entry's own
/// wallet, and the entry's rent only to whoever paid it. The pause does not stop it.
#[derive(Accounts)]
pub struct Refund<'info> {
    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = usdc_mint @ BracketOracleError::WrongMint,
    )]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [POOL_SEED, pool.pool_id.as_ref()], bump = pool.bump)]
    pub pool: Account<'info, Pool>,
    #[account(mut, seeds = [VAULT_SEED, pool.key().as_ref()], bump = pool.vault_bump)]
    pub vault: Account<'info, TokenAccount>,
    /// Closed after the refund, so no entry is ever refunded twice.
    #[account(
        mut,
        seeds = [ENTRY_SEED, pool.key().as_ref(), entry.wallet.as_ref(), &[entry.index]],
        bump = entry.bump,
        has_one = pool,
        has_one = rent_payer,
        close = rent_payer,
    )]
    pub entry: Account<'info, Entry>,
    /// The USDC associated token account of the entry's wallet.
    #[account(
        mut,
        associated_token::mint = usdc_mint,
        associated_token::authority = entry.wallet,
        associated_token::token_program = token_program,
    )]
    pub wallet_token: Account<'info, TokenAccount>,
    /// Gets back the rent of the entry account.
    /// CHECK: must be the entry's recorded rent payer (`has_one` above); it only receives lamports.
    #[account(mut)]
    pub rent_payer: UncheckedAccount<'info>,
    pub usdc_mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
}

pub fn refund_handler(ctx: Context<Refund>) -> Result<()> {
    let pool = &ctx.accounts.pool;
    require!(
        pool.status == PoolStatus::Voided,
        BracketOracleError::PoolNotVoided
    );
    let amount = ctx.accounts.entry.amount;
    let refunded = pool
        .refunded
        .checked_add(amount)
        .ok_or(BracketOracleError::MathOverflow)?;

    let pool_id = pool.pool_id;
    let signer_seeds: &[&[&[u8]]] = &[&[POOL_SEED, pool_id.as_ref(), &[pool.bump]]];
    token::transfer_checked(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.key(),
            TransferChecked {
                from: ctx.accounts.vault.to_account_info(),
                mint: ctx.accounts.usdc_mint.to_account_info(),
                to: ctx.accounts.wallet_token.to_account_info(),
                authority: ctx.accounts.pool.to_account_info(),
            },
            signer_seeds,
        ),
        amount,
        ctx.accounts.usdc_mint.decimals,
    )?;

    let pool_key = ctx.accounts.pool.key();
    ctx.accounts.pool.refunded = refunded;
    emit!(Refunded {
        pool: pool_key,
        wallet: ctx.accounts.entry.wallet,
        index: ctx.accounts.entry.index,
        amount,
        refunded,
    });
    Ok(())
}
