use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};

use crate::constants::{CONFIG_SEED, POOL_SEED, VAULT_SEED};
use crate::error::BracketOracleError;
use crate::events::CreatorPaid;
use crate::state::{Config, Pool, PoolStatus};

/// Anyone may send it — the creator or the backend. It pays a settled league's creator its share
/// of the rake, which `settle` left in the vault, once and only to the creator's own USDC
/// associated token account. A creator who cannot be paid delays only this payment and the close
/// of its own pool, never the settlement or the players' claims (review finding 1, December 2026).
/// The pause does not stop it.
#[derive(Accounts)]
pub struct ClaimCreator<'info> {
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
    /// The USDC associated token account of the pool's creator.
    #[account(
        mut,
        associated_token::mint = usdc_mint,
        associated_token::authority = pool.creator,
        associated_token::token_program = token_program,
    )]
    pub creator_token: Account<'info, TokenAccount>,
    pub usdc_mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
}

pub fn claim_creator_handler(ctx: Context<ClaimCreator>) -> Result<()> {
    let pool = &ctx.accounts.pool;
    require!(
        pool.status == PoolStatus::Settled,
        BracketOracleError::PoolNotSettled
    );
    let amount = pool.creator_owed;
    require!(amount > 0, BracketOracleError::NothingOwedToCreator);

    let pool_id = pool.pool_id;
    let signer_seeds: &[&[&[u8]]] = &[&[POOL_SEED, pool_id.as_ref(), &[pool.bump]]];
    token::transfer_checked(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.key(),
            TransferChecked {
                from: ctx.accounts.vault.to_account_info(),
                mint: ctx.accounts.usdc_mint.to_account_info(),
                to: ctx.accounts.creator_token.to_account_info(),
                authority: ctx.accounts.pool.to_account_info(),
            },
            signer_seeds,
        ),
        amount,
        ctx.accounts.usdc_mint.decimals,
    )?;

    let pool_key = ctx.accounts.pool.key();
    let creator = ctx.accounts.pool.creator;
    ctx.accounts.pool.creator_owed = 0;
    emit!(CreatorPaid {
        pool: pool_key,
        creator,
        amount,
    });
    Ok(())
}
