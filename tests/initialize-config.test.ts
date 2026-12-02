import { readFileSync } from 'node:fs';
import { AnchorProvider, BN, Program, type Idl } from '@anchor-lang/core';
import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js';
import { describe, expect, it } from 'vitest';

// Runs through `anchor test`, which starts a local validator with the freshly built program and
// points ANCHOR_PROVIDER_URL and ANCHOR_WALLET at it. Anchor.toml deploys the program through
// the upgradeable loader with that wallet as the upgrade authority, as on devnet. The IDL comes
// from the same build. Every refusal is covered in config.litesvm.test.ts; this file checks the
// real deploy path once.
const idl = JSON.parse(
  readFileSync(new URL('../target/idl/bracket_oracle.json', import.meta.url), 'utf8'),
) as Idl;

const TOKEN_PROGRAM = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const LOADER_V3 = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
const MINT_SIZE = 82;

interface ConfigAccount {
  admin: PublicKey;
  usdcMint: PublicKey;
  paused: boolean;
}

const provider = AnchorProvider.env();
const program = new Program(idl, provider);
const deployer = provider.wallet.publicKey;
const [configAddress] = PublicKey.findProgramAddressSync(
  [Buffer.from('config')],
  program.programId,
);
const [programData] = PublicKey.findProgramAddressSync([program.programId.toBuffer()], LOADER_V3);
const feeVaultOf = (mint: PublicKey) =>
  PublicKey.findProgramAddressSync([Buffer.from('fees'), mint.toBuffer()], program.programId)[0];

/** A 6-decimal mint on classic SPL Token, like USDC. */
async function createMint(): Promise<PublicKey> {
  const mint = Keypair.generate();
  const rent = await provider.connection.getMinimumBalanceForRentExemption(MINT_SIZE);
  // InitializeMint2: tag 20, decimals, mint authority, no freeze authority.
  const data = Buffer.concat([Buffer.from([20, 6]), deployer.toBuffer(), Buffer.from([0])]);
  const tx = new Transaction().add(
    SystemProgram.createAccount({
      fromPubkey: deployer,
      newAccountPubkey: mint.publicKey,
      lamports: rent,
      space: MINT_SIZE,
      programId: TOKEN_PROGRAM,
    }),
    new TransactionInstruction({
      programId: TOKEN_PROGRAM,
      keys: [{ pubkey: mint.publicKey, isSigner: false, isWritable: true }],
      data,
    }),
  );
  await provider.sendAndConfirm(tx, [mint]);
  return mint.publicKey;
}

function initializeConfig(mint: PublicKey) {
  const method = program.methods['initializeConfig'];
  if (!method) throw new Error('initializeConfig is missing from the IDL');
  const usdc = 1_000_000;
  return method(
    {
      admin: Keypair.generate().publicKey,
      settler: Keypair.generate().publicKey,
      operator: Keypair.generate().publicKey,
      treasury: Keypair.generate().publicKey,
    },
    {
      maxEntryAmount: new BN(25 * usdc),
      maxPoolAmount: new BN(5_000 * usdc),
      maxOpenAmount: new BN(20_000 * usdc),
      maxRakeBps: 1_000,
      maxCreatorShareBps: 3_000,
    },
  )
    .accountsStrict({
      config: configAddress,
      usdcMint: mint,
      deployer,
      program: program.programId,
      programData,
      feeVault: feeVaultOf(mint),
      tokenProgram: TOKEN_PROGRAM,
      systemProgram: SystemProgram.programId,
    })
    .rpc();
}

describe('initialize_config on a local validator', () => {
  it('runs at the address declared in the program', () => {
    expect(program.programId.toBase58()).toBe('8RDMewh6hyF8dhHxsKDZZrhjnqkymtxLyHnHZaADciLv');
  });

  it('lets the upgrade authority create the config once', async () => {
    const mint = await createMint();
    await initializeConfig(mint);

    const info = await provider.connection.getAccountInfo(configAddress);
    if (!info) throw new Error('The config account does not exist');
    const config = program.coder.accounts.decode<ConfigAccount>('config', info.data);
    expect(config.usdcMint.toBase58()).toBe(mint.toBase58());
    expect(config.paused).toBe(false);
    expect(info.owner.toBase58()).toBe(program.programId.toBase58());

    await expect(initializeConfig(mint)).rejects.toThrow();
  });
});
