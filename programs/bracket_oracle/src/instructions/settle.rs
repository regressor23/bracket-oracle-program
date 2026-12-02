use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};

use crate::constants::{CONFIG_SEED, FEES_SEED, POOL_SEED, VAULT_SEED};
use crate::error::BracketOracleError;
use crate::events::PoolSettled;
use crate::state::{split_rake, Config, Pool, PoolStatus};

/// Signed by the settler multisig (2 of 3). The program computes the rake itself and accepts a
/// payouts root only when the payouts and the rake add up to the entries exactly.
#[derive(Accounts)]
pub struct Settle<'info> {
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = settler @ BracketOracleError::NotSettler,
        has_one = usdc_mint @ BracketOracleError::WrongMint,
    )]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [POOL_SEED, pool.pool_id.as_ref()], bump = pool.bump)]
    pub pool: Account<'info, Pool>,
    #[account(mut, seeds = [VAULT_SEED, pool.key().as_ref()], bump = pool.vault_bump)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut, seeds = [FEES_SEED, usdc_mint.key().as_ref()], bump = config.fee_vault_bump)]
    pub fee_vault: Account<'info, TokenAccount>,
    /// The league creator's USDC associated token account; needed only when the pool has a
    /// creator share.
    #[account(
        mut,
        associated_token::mint = usdc_mint,
        associated_token::authority = pool.creator,
        associated_token::token_program = token_program,
    )]
    pub creator_token: Option<Account<'info, TokenAccount>>,
    pub usdc_mint: Account<'info, Mint>,
    pub settler: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

pub fn settle_handler(
    ctx: Context<Settle>,
    payouts_root: [u8; 32],
    payouts_total: u64,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let pool = &ctx.accounts.pool;
    require!(
        pool.status == PoolStatus::Locked,
        BracketOracleError::PoolNotLocked
    );
    require!(
        now < pool.settle_deadline,
        BracketOracleError::SettleDeadlinePassed
    );
    require!(
        payouts_root != [0; 32],
        BracketOracleError::EmptyPayoutsRoot
    );
    let (rake, creator_share) =
        split_rake(pool.total_entered, pool.rake_bps, pool.creator_share_bps)?;
    require!(
        payouts_total.checked_add(rake) == Some(pool.total_entered),
        BracketOracleError::PayoutsMismatch
    );
    let treasury_share = rake - creator_share;

    let pool_id = pool.pool_id;
    let bump = pool.bump;
    let signer_seeds: &[&[&[u8]]] = &[&[POOL_SEED, pool_id.as_ref(), &[bump]]];
    if creator_share > 0 {
        let creator_token = ctx
            .accounts
            .creator_token
            .as_ref()
            .ok_or(BracketOracleError::MissingCreatorAccount)?;
        pay_from_vault(
            ctx.accounts,
            creator_token.to_account_info(),
            creator_share,
            signer_seeds,
        )?;
    }
    if treasury_share > 0 {
        pay_from_vault(
            ctx.accounts,
            ctx.accounts.fee_vault.to_account_info(),
            treasury_share,
            signer_seeds,
        )?;
    }

    let pool_key = ctx.accounts.pool.key();
    let pool = &mut ctx.accounts.pool;
    pool.status = PoolStatus::Settled;
    pool.payouts_root = payouts_root;
    pool.payouts_total = payouts_total;
    pool.rake_amount = rake;
    ctx.accounts.config.release(pool.max_amount)?;

    emit!(PoolSettled {
        pool: pool_key,
        payouts_root,
        payouts_total,
        rake,
        creator_share,
        treasury_share,
        unix_timestamp: now,
    });
    Ok(())
}

/// Moves `amount` out of the pool's vault, signed by the pool PDA.
fn pay_from_vault<'info>(
    accounts: &Settle<'info>,
    to: AccountInfo<'info>,
    amount: u64,
    signer_seeds: &[&[&[u8]]],
) -> Result<()> {
    token::transfer_checked(
        CpiContext::new_with_signer(
            accounts.token_program.key(),
            TransferChecked {
                from: accounts.vault.to_account_info(),
                mint: accounts.usdc_mint.to_account_info(),
                to,
                authority: accounts.pool.to_account_info(),
            },
            signer_seeds,
        ),
        amount,
        accounts.usdc_mint.decimals,
    )
}
