import { BN } from '@anchor-lang/core';
import { address, generateKeyPairSigner, type Address, type KeyPairSigner } from '@solana/kit';
import { findAssociatedTokenPda, TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { PublicKey, TransactionInstruction } from '@solana/web3.js';
import { expect } from 'vitest';
import { errorCode, key, methods, PROGRAM_ID, USDC, type Chain, type Sent } from './chain.js';

// Builders for program instructions and a ready config, shared by the LiteSVM test files.

const programKey = new PublicKey(PROGRAM_ID);

export const bn = (value: bigint | number) => new BN(value.toString());

export function pda(...seeds: (Buffer | Uint8Array)[]): Address {
  const [found] = PublicKey.findProgramAddressSync(
    seeds.map((seed) => Buffer.from(seed)),
    programKey,
  );
  return address(found.toBase58());
}

export const CONFIG = pda(Buffer.from('config'));
export const feeVaultAddress = (mint: Address) => pda(Buffer.from('fees'), key(mint).toBuffer());
export const claimAddress = (pool: Address, wallet: Address) =>
  pda(Buffer.from('claim'), key(pool).toBuffer(), key(wallet).toBuffer());
export const poolAddress = (poolId: Uint8Array) => pda(Buffer.from('pool'), poolId);
export const vaultAddress = (pool: Address) => pda(Buffer.from('vault'), key(pool).toBuffer());
export const entryAddress = (pool: Address, wallet: Address, index: number) =>
  pda(Buffer.from('entry'), key(pool).toBuffer(), key(wallet).toBuffer(), Uint8Array.of(index));

export const launchLimits = {
  maxEntryAmount: 25n * USDC,
  maxPoolAmount: 5_000n * USDC,
  maxOpenAmount: 20_000n * USDC,
  maxRakeBps: 1_000,
  maxCreatorShareBps: 3_000,
};

export function expectOk(sent: Sent) {
  expect(sent.ok, sent.logs.join('\n')).toBe(true);
}

export function expectCode(sent: Sent, name: string) {
  expect(sent.ok, sent.logs.join('\n')).toBe(false);
  expect(sent.code).toBe(errorCode(name));
}

/** Anchor's own error codes for account checks. */
export const ANCHOR = {
  constraintHasOne: 2001,
  constraintSeeds: 2006,
  constraintAssociated: 2009,
  constraintTokenMint: 2014,
  constraintTokenOwner: 2015,
  accountNotInitialized: 3012,
} as const;

export interface Platform {
  mint: Address;
  admin: KeyPairSigner;
  settler: KeyPairSigner;
  operator: KeyPairSigner;
  feePayer: KeyPairSigner;
}

/** A config with launch limits; the treasury is the admin's vault. */
export async function setUpPlatform(chain: Chain): Promise<Platform> {
  const platform: Platform = {
    mint: await chain.createMint(6),
    admin: await chain.signer(),
    settler: await chain.signer(),
    operator: await chain.signer(),
    feePayer: await chain.signer(),
  };
  const ix = await methods('initializeConfig')(
    {
      admin: key(platform.admin),
      settler: key(platform.settler),
      operator: key(platform.operator),
      treasury: key(platform.admin),
    },
    {
      maxEntryAmount: bn(launchLimits.maxEntryAmount),
      maxPoolAmount: bn(launchLimits.maxPoolAmount),
      maxOpenAmount: bn(launchLimits.maxOpenAmount),
      maxRakeBps: launchLimits.maxRakeBps,
      maxCreatorShareBps: launchLimits.maxCreatorShareBps,
    },
  )
    .accountsStrict({
      config: key(CONFIG),
      usdcMint: key(platform.mint),
      deployer: key(chain.deployer),
      program: programKey,
      programData: key(await chain.programDataAddress()),
      feeVault: key(feeVaultAddress(platform.mint)),
      tokenProgram: key(TOKEN_PROGRAM_ADDRESS),
      systemProgram: PublicKey.default,
    })
    .instruction();
  expectOk(await chain.send([ix], [chain.deployer]));
  return platform;
}

export async function pause(chain: Chain, platform: Platform) {
  const ix = await methods('pause')()
    .accountsStrict({ config: key(CONFIG), settler: key(platform.settler) })
    .instruction();
  expectOk(await chain.send([ix], [platform.settler]));
}

export interface PoolParams {
  poolId: Uint8Array;
  contestId: Uint8Array;
  creator: Address | null;
  entryAmount: bigint;
  maxAmount: bigint;
  rakeBps: number;
  creatorShareBps: number;
  maxEntriesPerWallet: number;
  minPlayers: number;
  lockAt: bigint;
  finalAt: bigint;
}

let nextId = 1;

/** A public $5 pool: lock in an hour, final in three days, 10 players minimum. */
export function publicPool(chain: Chain, changes: Partial<PoolParams> = {}): PoolParams {
  const id = new Uint8Array(16);
  new DataView(id.buffer).setUint32(0, nextId++);
  return {
    poolId: id,
    contestId: new Uint8Array(16).fill(7),
    creator: null,
    entryAmount: 5n * USDC,
    maxAmount: 5_000n * USDC,
    rakeBps: 1_000,
    creatorShareBps: 0,
    maxEntriesPerWallet: 3,
    minPlayers: 10,
    lockAt: chain.now() + 3_600n,
    finalAt: chain.now() + 3n * 86_400n,
    ...changes,
  };
}

export async function createPoolIx(
  platform: Platform,
  params: PoolParams,
  accounts: { operator?: KeyPairSigner; mint?: Address } = {},
) {
  const pool = poolAddress(params.poolId);
  return methods('createPool')({
    poolId: Array.from(params.poolId),
    contestId: Array.from(params.contestId),
    creator: params.creator ? key(params.creator) : PublicKey.default,
    entryAmount: bn(params.entryAmount),
    maxAmount: bn(params.maxAmount),
    rakeBps: params.rakeBps,
    creatorShareBps: params.creatorShareBps,
    maxEntriesPerWallet: params.maxEntriesPerWallet,
    minPlayers: params.minPlayers,
    lockAt: bn(params.lockAt),
    finalAt: bn(params.finalAt),
  })
    .accountsStrict({
      config: key(CONFIG),
      pool: key(pool),
      vault: key(vaultAddress(pool)),
      usdcMint: key(accounts.mint ?? platform.mint),
      operator: key(accounts.operator ?? platform.operator),
      feePayer: key(platform.feePayer),
      tokenProgram: key(TOKEN_PROGRAM_ADDRESS),
      systemProgram: PublicKey.default,
    })
    .instruction();
}

export async function createPool(
  chain: Chain,
  platform: Platform,
  params: PoolParams,
  accounts: { operator?: KeyPairSigner; mint?: Address } = {},
) {
  const ix = await createPoolIx(platform, params, accounts);
  return chain.send([ix], [platform.feePayer, accounts.operator ?? platform.operator]);
}

export interface Player {
  signer: KeyPairSigner;
  usdc: Address;
}

/** A wallet with no SOL of its own and `usdc` dollars in a USDC account. */
export async function newPlayer(chain: Chain, platform: Platform, usdc = 100n): Promise<Player> {
  const signer = await generateKeyPairSigner();
  return {
    signer,
    usdc: await chain.createTokenAccount(signer.address, platform.mint, usdc * USDC),
  };
}

export async function enter(
  chain: Chain,
  platform: Platform,
  pool: Address,
  player: Player,
  index: number,
  overrides: {
    previous?: Address | null;
    vault?: Address;
    playerToken?: Address;
    mint?: Address;
  } = {},
) {
  const previous =
    overrides.previous !== undefined
      ? overrides.previous
      : index > 0
        ? entryAddress(pool, player.signer.address, index - 1)
        : null;
  // Anchor takes `null` for an optional account that is left out.
  const accounts: Record<string, PublicKey | null> = {
    config: key(CONFIG),
    pool: key(pool),
    vault: key(overrides.vault ?? vaultAddress(pool)),
    entry: key(entryAddress(pool, player.signer.address, index)),
    previousEntry: previous ? key(previous) : null,
    playerToken: key(overrides.playerToken ?? player.usdc),
    usdcMint: key(overrides.mint ?? platform.mint),
    player: key(player.signer),
    feePayer: key(platform.feePayer),
    tokenProgram: key(TOKEN_PROGRAM_ADDRESS),
    systemProgram: PublicKey.default,
  };
  const ix = await methods('enter')(index)
    .accountsStrict(accounts as never)
    .instruction();
  return chain.send([ix], [platform.feePayer, player.signer]);
}

/**
 * Locks a pool. Like the backend, it names the entries the root was built from; by default the
 * ones the pool holds now, so pass `built` to lock with a stale snapshot.
 */
export async function lockPool(
  chain: Chain,
  platform: Platform,
  pool: Address,
  root: Uint8Array = new Uint8Array(32).fill(9),
  operator: KeyPairSigner = platform.operator,
  built: { entryCount?: number; totalEntered?: bigint } = {},
) {
  const state = chain.fetch<{ entryCount: number; totalEntered: BN }>('pool', pool);
  const entryCount = built.entryCount ?? state?.entryCount ?? 0;
  const totalEntered = built.totalEntered ?? BigInt(state?.totalEntered.toString() ?? '0');
  const ix = await methods('lock')(Array.from(root), entryCount, bn(totalEntered))
    .accountsStrict({ config: key(CONFIG), pool: key(pool), operator: key(operator) })
    .instruction();
  return chain.send([ix], [operator]);
}

export async function voidPool(chain: Chain, pool: Address, by: KeyPairSigner) {
  const ix = await methods('void')()
    .accountsStrict({ config: key(CONFIG), pool: key(pool), authority: key(by) })
    .instruction();
  return chain.send([ix], [by]);
}

/**
 * Classic SPL Token `SetAuthority(AccountOwner)`: the owner of a token account, an associated one
 * included, hands it to another key. The reviews of December 2026 used it to block payments.
 */
export async function setTokenOwner(
  chain: Chain,
  account: Address,
  owner: KeyPairSigner,
  newOwner: Address,
) {
  const ix = new TransactionInstruction({
    programId: key(TOKEN_PROGRAM_ADDRESS),
    keys: [
      { pubkey: key(account), isSigner: false, isWritable: true },
      { pubkey: key(owner), isSigner: true, isWritable: false },
    ],
    // SetAuthority = 6, AccountOwner = 2, Some(new owner).
    data: Buffer.concat([Buffer.from([6, 2, 1]), key(newOwner).toBuffer()]),
  });
  return chain.send([ix], [owner]);
}

/** The wallet's USDC associated token account, created empty if it does not exist yet. */
export async function usdcAta(chain: Chain, platform: Platform, wallet: Address): Promise<Address> {
  const [ata] = await findAssociatedTokenPda({
    owner: wallet,
    mint: platform.mint,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });
  if (!chain.svm.getAccount(ata).exists) {
    await chain.createTokenAccount(wallet, platform.mint, 0n, ata);
  }
  return ata;
}

export async function refund(
  chain: Chain,
  platform: Platform,
  pool: Address,
  wallet: Address,
  index: number,
  overrides: { walletToken?: Address; rentPayer?: Address; sender?: KeyPairSigner } = {},
) {
  const ix = await methods('refund')()
    .accountsStrict({
      config: key(CONFIG),
      pool: key(pool),
      vault: key(vaultAddress(pool)),
      entry: key(entryAddress(pool, wallet, index)),
      walletToken: key(overrides.walletToken ?? (await usdcAta(chain, platform, wallet))),
      rentPayer: key(overrides.rentPayer ?? platform.feePayer.address),
      usdcMint: key(platform.mint),
      tokenProgram: key(TOKEN_PROGRAM_ADDRESS),
    })
    .instruction();
  return chain.send([ix], [overrides.sender ?? platform.feePayer]);
}

const hexBytes = (hex: string) => Array.from(Buffer.from(hex, 'hex'));

export async function settle(
  chain: Chain,
  platform: Platform,
  pool: Address,
  root: string,
  total: bigint,
  options: { settler?: KeyPairSigner } = {},
) {
  const settler = options.settler ?? platform.settler;
  const ix = await methods('settle')(hexBytes(root), bn(total))
    .accountsStrict({
      config: key(CONFIG),
      pool: key(pool),
      vault: key(vaultAddress(pool)),
      feeVault: key(feeVaultAddress(platform.mint)),
      usdcMint: key(platform.mint),
      settler: key(settler),
      tokenProgram: key(TOKEN_PROGRAM_ADDRESS),
    })
    .instruction();
  return chain.send([ix], [settler]);
}

/** Pays a settled league's creator its share of the rake; anyone may send it. */
export async function claimCreator(
  chain: Chain,
  platform: Platform,
  pool: Address,
  creator: Address,
  overrides: { creatorToken?: Address; sender?: KeyPairSigner } = {},
) {
  const ix = await methods('claimCreator')()
    .accountsStrict({
      config: key(CONFIG),
      pool: key(pool),
      vault: key(vaultAddress(pool)),
      creatorToken: key(overrides.creatorToken ?? (await usdcAta(chain, platform, creator))),
      usdcMint: key(platform.mint),
      tokenProgram: key(TOKEN_PROGRAM_ADDRESS),
    })
    .instruction();
  return chain.send([ix], [overrides.sender ?? platform.feePayer]);
}

export async function claim(
  chain: Chain,
  platform: Platform,
  pool: Address,
  wallet: Address,
  amount: bigint,
  proof: string[],
  overrides: { walletToken?: Address; sender?: KeyPairSigner } = {},
) {
  const sender = overrides.sender ?? platform.feePayer;
  const ix = await methods('claim')(bn(amount), proof.map(hexBytes))
    .accountsStrict({
      config: key(CONFIG),
      pool: key(pool),
      vault: key(vaultAddress(pool)),
      claimStatus: key(claimAddress(pool, wallet)),
      wallet: key(wallet),
      walletToken: key(overrides.walletToken ?? (await usdcAta(chain, platform, wallet))),
      usdcMint: key(platform.mint),
      feePayer: key(sender),
      tokenProgram: key(TOKEN_PROGRAM_ADDRESS),
      systemProgram: PublicKey.default,
    })
    .instruction();
  return chain.send([ix], [sender]);
}

export async function withdrawFees(
  chain: Chain,
  platform: Platform,
  amount: bigint,
  overrides: { treasury?: KeyPairSigner; to?: Address } = {},
) {
  const treasury = overrides.treasury ?? platform.admin;
  const ix = await methods('withdrawFees')(bn(amount))
    .accountsStrict({
      config: key(CONFIG),
      feeVault: key(feeVaultAddress(platform.mint)),
      treasuryToken: key(overrides.to ?? (await usdcAta(chain, platform, treasury.address))),
      usdcMint: key(platform.mint),
      treasury: key(treasury),
      tokenProgram: key(TOKEN_PROGRAM_ADDRESS),
    })
    .instruction();
  return chain.send([ix], [treasury]);
}

export async function closePool(
  chain: Chain,
  platform: Platform,
  pool: Address,
  overrides: { operator?: KeyPairSigner; rentPayer?: Address } = {},
) {
  const operator = overrides.operator ?? platform.operator;
  const ix = await methods('close')()
    .accountsStrict({
      config: key(CONFIG),
      pool: key(pool),
      vault: key(vaultAddress(pool)),
      feeVault: key(feeVaultAddress(platform.mint)),
      rentPayer: key(overrides.rentPayer ?? platform.feePayer.address),
      usdcMint: key(platform.mint),
      operator: key(operator),
      tokenProgram: key(TOKEN_PROGRAM_ADDRESS),
    })
    .instruction();
  return chain.send([ix], [operator]);
}

export async function reclaimRent(
  chain: Chain,
  platform: Platform,
  pool: Address,
  target: { entry?: Address; claimStatus?: Address; rentPayer?: Address; sender?: KeyPairSigner },
) {
  // Anchor takes `null` for an optional account that is left out.
  const accounts: Record<string, PublicKey | null> = {
    pool: key(pool),
    entry: target.entry ? key(target.entry) : null,
    claimStatus: target.claimStatus ? key(target.claimStatus) : null,
    rentPayer: key(target.rentPayer ?? platform.feePayer.address),
  };
  const ix = await methods('reclaimRent')()
    .accountsStrict(accounts as never)
    .instruction();
  return chain.send([ix], [target.sender ?? platform.feePayer]);
}
