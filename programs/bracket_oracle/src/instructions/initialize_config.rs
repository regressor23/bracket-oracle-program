use anchor_lang::prelude::*;
use anchor_lang::solana_program::bpf_loader_upgradeable;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::constants::{CONFIG_SEED, FEES_SEED, USDC_DECIMALS};
use crate::error::BracketOracleError;
use crate::events::ConfigInitialized;
use crate::program::BracketOracle;
use crate::state::{Config, ConfigLimits, ConfigRoles};

#[derive(Accounts)]
pub struct InitializeConfig<'info> {
    #[account(
        init,
        payer = deployer,
        space = Config::SPACE,
        seeds = [CONFIG_SEED],
        bump,
    )]
    pub config: Account<'info, Config>,
    /// Classic SPL Token only: `Account<Mint>` refuses Token-2022 mints.
    #[account(constraint = usdc_mint.decimals == USDC_DECIMALS @ BracketOracleError::MintDecimals)]
    pub usdc_mint: Account<'info, Mint>,
    /// Pays rent for the config. Must be the program's upgrade authority, so nobody can claim
    /// the config between the deploy and the first transaction.
    #[account(mut)]
    pub deployer: Signer<'info>,
    #[account(
        constraint = program.programdata_address()? == Some(program_data.key())
            @ BracketOracleError::NotUpgradeAuthority,
    )]
    pub program: Program<'info, BracketOracle>,
    #[account(
        seeds = [crate::ID.as_ref()],
        bump,
        seeds::program = bpf_loader_upgradeable::ID,
        constraint = program_data.upgrade_authority_address == Some(deployer.key())
            @ BracketOracleError::NotUpgradeAuthority,
    )]
    pub program_data: Account<'info, ProgramData>,
    /// Collects the rake of every pool; only the config PDA can move it, through `withdraw_fees`.
    #[account(
        init,
        payer = deployer,
        seeds = [FEES_SEED, usdc_mint.key().as_ref()],
        bump,
        token::mint = usdc_mint,
        token::authority = config,
        token::token_program = token_program,
    )]
    pub fee_vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn initialize_config_handler(
    ctx: Context<InitializeConfig>,
    roles: ConfigRoles,
    limits: ConfigLimits,
) -> Result<()> {
    roles.validate()?;
    limits.validate()?;

    let config = &mut ctx.accounts.config;
    config.set_roles(&roles);
    config.set_limits(&limits);
    config.usdc_mint = ctx.accounts.usdc_mint.key();
    config.open_amount = 0;
    config.paused = false;
    config.bump = ctx.bumps.config;
    config.fee_vault_bump = ctx.bumps.fee_vault;
    config.reserved = [0; 61];

    emit!(ConfigInitialized {
        admin: roles.admin,
        settler: roles.settler,
        operator: roles.operator,
        treasury: roles.treasury,
        usdc_mint: config.usdc_mint,
        max_entry_amount: limits.max_entry_amount,
        max_pool_amount: limits.max_pool_amount,
        max_open_amount: limits.max_open_amount,
        max_rake_bps: limits.max_rake_bps,
        max_creator_share_bps: limits.max_creator_share_bps,
    });
    Ok(())
}
