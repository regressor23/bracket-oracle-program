use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};

use crate::constants::{CONFIG_SEED, ENTRY_SEED, POOL_SEED, VAULT_SEED};
use crate::error::BracketOracleError;
use crate::events::Entered;
use crate::state::{Config, Entry, Pool, PoolStatus};

/// Signed by the player, who pays the entry in USDC, and by the platform's fee payer, who pays
/// the network fee and the rent: the player needs no SOL.
#[derive(Accounts)]
#[instruction(index: u8)]
pub struct Enter<'info> {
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
        space = Entry::SPACE,
        seeds = [ENTRY_SEED, pool.key().as_ref(), player.key().as_ref(), &[index]],
        bump,
    )]
    pub entry: Account<'info, Entry>,
    /// The wallet's entry number `index - 1`; required for every entry but the first, so a
    /// wallet's entries are numbered in order and its first entry counts it as a player.
    #[account(
        seeds = [ENTRY_SEED, pool.key().as_ref(), player.key().as_ref(), &[index.wrapping_sub(1)]],
        bump = previous_entry.bump,
    )]
    pub previous_entry: Option<Account<'info, Entry>>,
    #[account(
        mut,
        token::mint = usdc_mint,
        token::authority = player,
        token::token_program = token_program,
    )]
    pub player_token: Account<'info, TokenAccount>,
    pub usdc_mint: Account<'info, Mint>,
    pub player: Signer<'info>,
    #[account(mut)]
    pub fee_payer: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn enter_handler(ctx: Context<Enter>, index: u8) -> Result<()> {
    require!(
        !ctx.accounts.config.paused,
        BracketOracleError::ProgramPaused
    );
    let pool = &ctx.accounts.pool;
    require!(
        pool.status == PoolStatus::Open,
        BracketOracleError::PoolNotOpen
    );
    require!(
        Clock::get()?.unix_timestamp < pool.lock_at,
        BracketOracleError::EntriesClosed
    );
    require!(
        index < pool.max_entries_per_wallet,
        BracketOracleError::TooManyEntries
    );
    require!(
        ctx.accounts.previous_entry.is_some() == (index > 0),
        BracketOracleError::EntryOutOfOrder
    );
    let amount = pool.entry_amount;
    let total_entered = pool
        .total_entered
        .checked_add(amount)
        .ok_or(BracketOracleError::MathOverflow)?;
    require!(
        total_entered <= pool.max_amount,
        BracketOracleError::PoolFull
    );

    token::transfer_checked(
        CpiContext::new(
            ctx.accounts.token_program.key(),
            TransferChecked {
                from: ctx.accounts.player_token.to_account_info(),
                mint: ctx.accounts.usdc_mint.to_account_info(),
                to: ctx.accounts.vault.to_account_info(),
                authority: ctx.accounts.player.to_account_info(),
            },
        ),
        amount,
        ctx.accounts.usdc_mint.decimals,
    )?;

    let pool_key = ctx.accounts.pool.key();
    let wallet = ctx.accounts.player.key();
    ctx.accounts.entry.set_inner(Entry {
        pool: pool_key,
        wallet,
        index,
        amount,
        rent_payer: ctx.accounts.fee_payer.key(),
        bump: ctx.bumps.entry,
    });

    let pool = &mut ctx.accounts.pool;
    pool.total_entered = total_entered;
    pool.entry_count = pool
        .entry_count
        .checked_add(1)
        .ok_or(BracketOracleError::MathOverflow)?;
    if index == 0 {
        pool.player_count = pool
            .player_count
            .checked_add(1)
            .ok_or(BracketOracleError::MathOverflow)?;
    }

    emit!(Entered {
        pool: pool_key,
        wallet,
        index,
        amount,
        entry_count: pool.entry_count,
        player_count: pool.player_count,
        total_entered,
    });
    Ok(())
}
