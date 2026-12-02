use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::constants::{CONFIG_SEED, POOL_SEED, VAULT_SEED};
use crate::error::BracketOracleError;
use crate::events::PoolCreated;
use crate::state::{Config, CreatePoolParams, Pool, PoolStatus};

/// Signed by the operator; the platform's fee payer pays the rent for the pool and its vault.
#[derive(Accounts)]
#[instruction(params: CreatePoolParams)]
pub struct CreatePool<'info> {
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = operator @ BracketOracleError::NotOperator,
        has_one = usdc_mint @ BracketOracleError::WrongMint,
    )]
    pub config: Account<'info, Config>,
    #[account(
        init,
        payer = fee_payer,
        space = Pool::SPACE,
        seeds = [POOL_SEED, params.pool_id.as_ref()],
        bump,
    )]
    pub pool: Account<'info, Pool>,
    /// The pool's USDC; only the pool PDA can move it.
    #[account(
        init,
        payer = fee_payer,
        seeds = [VAULT_SEED, pool.key().as_ref()],
        bump,
        token::mint = usdc_mint,
        token::authority = pool,
        token::token_program = token_program,
    )]
    pub vault: Account<'info, TokenAccount>,
    pub usdc_mint: Account<'info, Mint>,
    pub operator: Signer<'info>,
    #[account(mut)]
    pub fee_payer: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn create_pool_handler(ctx: Context<CreatePool>, params: CreatePoolParams) -> Result<()> {
    let config = &mut ctx.accounts.config;
    require!(!config.paused, BracketOracleError::ProgramPaused);
    let now = Clock::get()?.unix_timestamp;
    let (root_deadline, settle_deadline) =
        params.validate(&config.roles(), &config.limits(), now)?;

    // Every open or locked pool reserves its whole limit until it is settled or voided. The limit
    // caps the money still in play; payouts and refunds waiting in settled or voided vaults come
    // on top of it (review finding 6, December 2026).
    let open_amount = config
        .open_amount
        .checked_add(params.max_amount)
        .ok_or(BracketOracleError::MathOverflow)?;
    require!(
        open_amount <= config.max_open_amount,
        BracketOracleError::OpenLimitReached
    );
    config.open_amount = open_amount;

    let pool = &mut ctx.accounts.pool;
    pool.set_inner(Pool {
        pool_id: params.pool_id,
        contest_id: params.contest_id,
        creator: params.creator,
        rent_payer: ctx.accounts.fee_payer.key(),
        entry_amount: params.entry_amount,
        max_amount: params.max_amount,
        rake_bps: params.rake_bps,
        creator_share_bps: params.creator_share_bps,
        max_entries_per_wallet: params.max_entries_per_wallet,
        min_players: params.min_players,
        lock_at: params.lock_at,
        final_at: params.final_at,
        root_deadline,
        settle_deadline,
        status: PoolStatus::Open,
        entries_root: [0; 32],
        entry_count: 0,
        player_count: 0,
        total_entered: 0,
        refunded: 0,
        payouts_root: [0; 32],
        payouts_total: 0,
        paid_out: 0,
        rake_amount: 0,
        bump: ctx.bumps.pool,
        vault_bump: ctx.bumps.vault,
        creator_owed: 0,
        reserved: [0; 24],
    });

    emit!(PoolCreated {
        pool: pool.key(),
        pool_id: params.pool_id,
        contest_id: params.contest_id,
        creator: params.creator,
        entry_amount: params.entry_amount,
        max_amount: params.max_amount,
        rake_bps: params.rake_bps,
        creator_share_bps: params.creator_share_bps,
        max_entries_per_wallet: params.max_entries_per_wallet,
        min_players: params.min_players,
        lock_at: params.lock_at,
        final_at: params.final_at,
        root_deadline,
        settle_deadline,
    });
    Ok(())
}
