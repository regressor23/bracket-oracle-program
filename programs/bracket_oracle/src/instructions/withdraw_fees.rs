use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};

use crate::constants::{CONFIG_SEED, FEES_SEED};
use crate::error::BracketOracleError;
use crate::events::FeesWithdrawn;
use crate::state::Config;

/// Signed by the treasury (the admin multisig's vault, so withdrawals wait for its timelock).
/// The rake goes only to the treasury's own USDC associated token account.
#[derive(Accounts)]
pub struct WithdrawFees<'info> {
    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = treasury @ BracketOracleError::NotTreasury,
        has_one = usdc_mint @ BracketOracleError::WrongMint,
    )]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [FEES_SEED, usdc_mint.key().as_ref()], bump = config.fee_vault_bump)]
    pub fee_vault: Account<'info, TokenAccount>,
    #[account(
        mut,
        associated_token::mint = usdc_mint,
        associated_token::authority = treasury,
        associated_token::token_program = token_program,
    )]
    pub treasury_token: Account<'info, TokenAccount>,
    pub usdc_mint: Account<'info, Mint>,
    pub treasury: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

pub fn withdraw_fees_handler(ctx: Context<WithdrawFees>, amount: u64) -> Result<()> {
    require!(amount > 0, BracketOracleError::ZeroAmount);
    let available = ctx.accounts.fee_vault.amount;
    require!(amount <= available, BracketOracleError::InsufficientFees);

    let signer_seeds: &[&[&[u8]]] = &[&[CONFIG_SEED, &[ctx.accounts.config.bump]]];
    token::transfer_checked(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.key(),
            TransferChecked {
                from: ctx.accounts.fee_vault.to_account_info(),
                mint: ctx.accounts.usdc_mint.to_account_info(),
                to: ctx.accounts.treasury_token.to_account_info(),
                authority: ctx.accounts.config.to_account_info(),
            },
            signer_seeds,
        ),
        amount,
        ctx.accounts.usdc_mint.decimals,
    )?;

    emit!(FeesWithdrawn {
        treasury: ctx.accounts.treasury.key(),
        amount,
        remaining: available - amount,
    });
    Ok(())
}
