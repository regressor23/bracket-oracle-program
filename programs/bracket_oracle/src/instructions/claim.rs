use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};

use crate::constants::{CLAIM_SEED, CONFIG_SEED, MAX_PROOF_DEPTH, POOL_SEED, VAULT_SEED};
use crate::error::BracketOracleError;
use crate::events::Claimed;
use crate::merkle::{payout_leaf_hash, verify_proof};
use crate::state::{ClaimStatus, Config, Pool, PoolStatus};

/// Anyone may send it — the player or the backend — and the platform's fee payer pays the rent of
/// the claim record. The payout can only go to the USDC associated token account of the wallet in
/// the leaf, once. The pause does not stop it.
#[derive(Accounts)]
pub struct Claim<'info> {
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
    #[account(
        init,
        payer = fee_payer,
        space = ClaimStatus::SPACE,
        seeds = [CLAIM_SEED, pool.key().as_ref(), wallet.key().as_ref()],
        bump,
    )]
    pub claim_status: Account<'info, ClaimStatus>,
    /// CHECK: the wallet named in the payout leaf. It need not sign: the proof binds it to the
    /// amount, and the payout goes only to its own associated token account.
    pub wallet: UncheckedAccount<'info>,
    #[account(
        mut,
        associated_token::mint = usdc_mint,
        associated_token::authority = wallet,
        associated_token::token_program = token_program,
    )]
    pub wallet_token: Account<'info, TokenAccount>,
    pub usdc_mint: Account<'info, Mint>,
    #[account(mut)]
    pub fee_payer: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn claim_handler(ctx: Context<Claim>, amount: u64, proof: Vec<[u8; 32]>) -> Result<()> {
    let pool = &ctx.accounts.pool;
    require!(
        pool.status == PoolStatus::Settled,
        BracketOracleError::PoolNotSettled
    );
    require!(
        proof.len() <= MAX_PROOF_DEPTH,
        BracketOracleError::ProofTooLong
    );
    let pool_key = pool.key();
    let wallet = ctx.accounts.wallet.key();
    let leaf = payout_leaf_hash(&pool_key, &wallet, amount);
    require!(
        verify_proof(leaf, &proof, &pool.payouts_root),
        BracketOracleError::InvalidProof
    );
    let paid_out = pool
        .paid_out
        .checked_add(amount)
        .ok_or(BracketOracleError::MathOverflow)?;
    require!(
        paid_out <= pool.payouts_total,
        BracketOracleError::ClaimExceedsPayouts
    );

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

    ctx.accounts.claim_status.set_inner(ClaimStatus {
        pool: pool_key,
        wallet,
        amount,
        rent_payer: ctx.accounts.fee_payer.key(),
        bump: ctx.bumps.claim_status,
    });
    ctx.accounts.pool.paid_out = paid_out;
    emit!(Claimed {
        pool: pool_key,
        wallet,
        amount,
        paid_out,
    });
    Ok(())
}
