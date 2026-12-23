// Stage 3, task 7: the program on devnet behind Squads multisigs, and the six scenarios of the
// specification (tests/stage3/plan.ts) with at least 100 entries in at least five pools.
//
//   setup   test keys funded; the admin and settler multisigs (2 of 3: two test keys and the
//           founder's Phantom); a test USDC mint; initialize_config with the multisig vaults as
//           admin, settler and treasury; the program's upgrade authority moved to the admin vault
//   run     the six scenarios. Scenario 1 stops at its settle proposal, approved by one test key:
//           the second approval is the founder's, from Phantom
//   finish  once the founder has approved: settles scenario 1, pays its claims and closes it
//   verify  reads both roots of every pool from the chain and recomputes them with the verify CLI
//   operator  stage 4 (ADR 0015 in the monorepo): makes NEW_OPERATOR, the backend's key, the
//           program's operator through `update_config` in the admin multisig. Member A proposes
//           and approves; the second approval is the founder's, from Phantom; after the time lock
//           a rerun executes it. Changes nothing else in the config
//   mint-authority  stage 4, staging only: hands the test USDC mint to NEW_MINT_AUTHORITY, the
//           key behind the site's "Get test USDC" button (decision 4 of 15.12.2026), and gives that
//           key 0.5 SOL for fees and token accounts. The deployer, the mint's authority so far,
//           signs; nothing in the program or its config changes
//   settler-member  stage 4 (ADR 0015, section 3): NEW_SETTLER_MEMBER, the worker's key that
//           proposes settle, takes member A's place in the settler multisig with every
//           permission. Member A proposes and approves the config transaction; the second approval
//           is the founder's, from Phantom; a rerun executes it as member B. The threshold stays
//           2 of 3. Afterwards scenario 1 (`run`, `finish`) no longer signs as member A there
//   pool-entries  stage 4 acceptance (#149 in the monorepo), staging only: the script's players
//           (their test USDC is what this run refunded and paid them) enter POOL, a paid pool of
//           the backend, directly in the program until POOL_ENTRY_WALLETS of them are in it (9 by
//           default; 0 only reports). The deployer pays fees and rent. The backend sees entries
//           without a bracket: 0 points, ranked last. Nothing is sent unless enough players can
//   status  prints what exists on chain, changes nothing
//
// Every step reads the chain first and does only what is missing, so a rerun after a failure goes
// on from where it stopped. The script's keys derive from the deployer's key and the program id;
// the pool ids from RUN_TAG. The USDC is a test mint with 6 decimals: no real money is involved.
//
//   DEPLOYER_KEYPAIR=<path> FOUNDER=<Phantom address> node --experimental-strip-types \
//     stage3/devnet-stage3.ts <step>        (from tests/, after the program build)
//
// FOUNDER_KEYPAIR (local validator only) signs as the founder, so CI runs everything unattended.
// NEW_OPERATOR is the backend's public key for the operator step, NEW_SETTLER_MEMBER the worker's
// for the settler-member step; in the `all` step on a local validator keys of the script stand in
// for them.
// ADMIN_TIMELOCK_SECONDS sets the admin multisig's time lock (300 on devnet). ROOT_TIMEOUT=skip
// leaves scenario 5 at its refused early void instead of waiting the 30 minutes.

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import anchor, { type Idl } from '@anchor-lang/core';
import { entriesRoot, payoutProof, payoutsRoot } from '@bracket-oracle/engine';
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js';
import { sendSigned, withRetry } from '../demo/send.ts';
import {
  SCENARIOS,
  USDC,
  PLAYER_COUNT,
  entriesOf,
  entryLeaves,
  id16,
  payouts,
  playerNeeds,
  splitRake,
  totalEntries,
  type ScenarioPlan,
} from './plan.ts';
import {
  approve,
  ensureMultisig,
  execute,
  executeConfig,
  findOpenProposal,
  multisigPda,
  propose,
  proposeMemberSwap,
  readMultisig,
  readProposal,
  timeLockLeft,
  vaultPda,
  type MultisigInfo,
} from './squads.ts';

const { AnchorProvider, BN, Program } = anchor;

const STEP = process.argv[2] ?? 'status';
const RPC = process.env.DEVNET_RPC ?? 'https://api.devnet.solana.com';
const CLUSTER = process.env.EXPLORER_CLUSTER ?? 'devnet';
const OUT_DIR = process.env.STAGE3_OUT ?? 'stage3-out';
const TAG = process.env.RUN_TAG ?? 'devnet-1';
const PAUSE_MS = Number(process.env.STAGE3_PAUSE_MS ?? 400);
const ADMIN_TIMELOCK = Number(process.env.ADMIN_TIMELOCK_SECONDS ?? 300);
const ROOT_TIMEOUT = process.env.ROOT_TIMEOUT ?? 'wait';
const TOKEN = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ATA_PROGRAM = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const LOADER_V3 = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
const LAMPORTS = 1_000_000_000;

const readKeypair = (path: string) =>
  Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, 'utf8')) as number[]));

const keypairPath = process.env.DEPLOYER_KEYPAIR;
if (!keypairPath) throw new Error('Set DEPLOYER_KEYPAIR to the path of the deployer keypair');
const deployer = readKeypair(keypairPath);
const founderSigner = process.env.FOUNDER_KEYPAIR ? readKeypair(process.env.FOUNDER_KEYPAIR) : null;
const founderAddress = founderSigner?.publicKey.toBase58() ?? process.env.FOUNDER;
if (!founderAddress) throw new Error('Set FOUNDER to the founder’s Phantom address');
const founder = new PublicKey(founderAddress);

const idl = JSON.parse(
  readFileSync(new URL('../../target/idl/bracket_oracle.json', import.meta.url), 'utf8'),
) as Idl;
const programId = new PublicKey(idl.address);
const connection = new Connection(RPC, 'confirmed');
const program = new Program(
  idl,
  new AnchorProvider(
    connection,
    {
      publicKey: deployer.publicKey,
      signTransaction: () => Promise.reject(new Error('the script signs its own transactions')),
      signAllTransactions: () => Promise.reject(new Error('the script signs its own transactions')),
    },
    {},
  ),
);

/** A key of the script, the same on every run against this program. */
function scriptKey(label: string): Keypair {
  const seed = createHash('sha256')
    .update(deployer.secretKey)
    .update(`bracket-oracle-stage3:${programId.toBase58()}:${label}`)
    .digest();
  return Keypair.fromSeed(seed);
}

const memberA = scriptKey('squads-member-a');
const memberB = scriptKey('squads-member-b');
const operator = scriptKey('operator');
const creator = scriptKey('league-creator');
const mint = scriptKey('test-usdc-mint');
const players = Array.from({ length: PLAYER_COUNT + 1 }, (_, i) => scriptKey(`player-${i}`));
const player = (n: number) => players[n]!;
const feePayer = deployer; // the platform's fee payer: players need no SOL

const members = [
  { key: memberA.publicKey, canInitiate: true },
  { key: memberB.publicKey, canInitiate: true },
  { key: founder, canInitiate: true },
];
const adminSpec = {
  label: 'admin',
  createKey: scriptKey('squads-admin'),
  members,
  threshold: 2,
  timeLock: ADMIN_TIMELOCK,
};
const settlerSpec = {
  label: 'settler',
  createKey: scriptKey('squads-settler'),
  members,
  threshold: 2,
  timeLock: 0,
};
const adminVault = vaultPda(multisigPda(adminSpec.createKey.publicKey));
const settlerVault = vaultPda(multisigPda(settlerSpec.createKey.publicKey));

// --- Addresses ----------------------------------------------------------------------------------

const pda = (...seeds: (Buffer | Uint8Array)[]) =>
  PublicKey.findProgramAddressSync(
    seeds.map((s) => Buffer.from(s)),
    programId,
  )[0];
const CONFIG = pda(Buffer.from('config'));
const poolAddress = (plan: ScenarioPlan) => pda(Buffer.from('pool'), id16(TAG, plan.key));
const vaultAddress = (pool: PublicKey) => pda(Buffer.from('vault'), pool.toBuffer());
const FEE_VAULT = pda(Buffer.from('fees'), mint.publicKey.toBuffer());
const entryAddress = (pool: PublicKey, wallet: PublicKey, index: number) =>
  pda(Buffer.from('entry'), pool.toBuffer(), wallet.toBuffer(), Uint8Array.of(index));
const claimAddress = (pool: PublicKey, wallet: PublicKey) =>
  pda(Buffer.from('claim'), pool.toBuffer(), wallet.toBuffer());
const ata = (owner: PublicKey) =>
  PublicKey.findProgramAddressSync(
    [owner.toBuffer(), TOKEN.toBuffer(), mint.publicKey.toBuffer()],
    ATA_PROGRAM,
  )[0];
const [PROGRAM_DATA] = PublicKey.findProgramAddressSync([programId.toBuffer()], LOADER_V3);

const bn = (value: bigint | number) => new BN(value.toString());
const hexBytes = (hex: string) => Array.from(Buffer.from(hex, 'hex'));
const usdc = (amount: bigint) => `$${(Number(amount) / 1e6).toFixed(2)}`;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function methods(name: string) {
  const method = program.methods[name];
  if (!method) throw new Error(`${name} is missing from the IDL`);
  return method;
}

// --- Sending ------------------------------------------------------------------------------------

interface Step {
  step: string;
  signature: string;
  explorer: string;
}
const steps: Step[] = [];
const notes: string[] = [];

async function send(step: string, instructions: TransactionInstruction[], signers: Keypair[]) {
  const unique = [...new Map(signers.map((s) => [s.publicKey.toBase58(), s])).values()];
  try {
    // Signed once per blockhash; sendSigned resends the same bytes, so a step never runs twice.
    for (let attempt = 1; ; attempt++) {
      const { blockhash, lastValidBlockHeight } = await withRetry(() =>
        connection.getLatestBlockhash('confirmed'),
      );
      const transaction = new Transaction({
        feePayer: unique[0]!.publicKey,
        blockhash,
        lastValidBlockHeight,
      }).add(...instructions);
      transaction.sign(...unique);
      const signature = anchor.utils.bytes.bs58.encode(transaction.signature!);
      try {
        await sendSigned(connection, transaction.serialize(), signature, { lastValidBlockHeight });
      } catch (error) {
        if (attempt < 3 && /expired before it landed/.test((error as Error).message)) continue;
        throw error;
      }
      const explorer = `https://explorer.solana.com/tx/${signature}?cluster=${CLUSTER}`;
      steps.push({ step, signature, explorer });
      console.log(`✓ ${step}\n  ${explorer}`);
      await sleep(PAUSE_MS);
      return signature;
    }
  } catch (error) {
    const logs = (error as { logs?: string[] }).logs;
    console.error(`✗ ${step}`);
    if (logs) console.error(logs.join('\n'));
    throw error;
  }
}

/** Sends a transaction the program must refuse with `error`; it never lands (preflight). */
async function expectRefused(
  step: string,
  instructions: TransactionInstruction[],
  signers: Keypair[],
  error: string,
) {
  try {
    await send(step, instructions, signers);
  } catch (caught) {
    const text = `${(caught as Error).message}\n${((caught as { logs?: string[] }).logs ?? []).join('\n')}`;
    if (!text.includes(error)) throw caught;
    console.log(`✓ ${step}: refused with ${error}`);
    notes.push(`${step}: refused with ${error}`);
    return;
  }
  throw new Error(`${step}: the program accepted what it must refuse (${error})`);
}

const accountInfo = (at: PublicKey) => withRetry(() => connection.getAccountInfo(at));
const exists = async (at: PublicKey) => (await accountInfo(at)) !== null;
const chainTime = async () => {
  const slot = await withRetry(() => connection.getSlot('confirmed'));
  return (await withRetry(() => connection.getBlockTime(slot))) ?? Math.floor(Date.now() / 1000);
};
async function tokenBalance(at: PublicKey): Promise<bigint> {
  const info = await withRetry(() => connection.getTokenAccountBalance(at));
  return BigInt(info.value.amount);
}

// SPL Token and loader instructions, built by hand to avoid another dependency.
function initializeMint2(authority: PublicKey) {
  return new TransactionInstruction({
    programId: TOKEN,
    keys: [{ pubkey: mint.publicKey, isSigner: false, isWritable: true }],
    data: Buffer.concat([Buffer.from([20, 6]), authority.toBuffer(), Buffer.from([0])]),
  });
}
function createAtaIdempotent(owner: PublicKey) {
  return new TransactionInstruction({
    programId: ATA_PROGRAM,
    keys: [
      { pubkey: feePayer.publicKey, isSigner: true, isWritable: true },
      { pubkey: ata(owner), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint.publicKey, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
}
function mintTo(to: PublicKey, amount: bigint) {
  const data = Buffer.alloc(9);
  data.writeUInt8(7, 0);
  data.writeBigUInt64LE(amount, 1);
  return new TransactionInstruction({
    programId: TOKEN,
    keys: [
      { pubkey: mint.publicKey, isSigner: false, isWritable: true },
      { pubkey: to, isSigner: false, isWritable: true },
      { pubkey: deployer.publicKey, isSigner: true, isWritable: false },
    ],
    data,
  });
}
/** BPF upgradeable loader SetAuthority: the new authority need not sign (a Squads vault can't). */
function setUpgradeAuthority(current: PublicKey, next: PublicKey) {
  return new TransactionInstruction({
    programId: LOADER_V3,
    keys: [
      { pubkey: PROGRAM_DATA, isSigner: false, isWritable: true },
      { pubkey: current, isSigner: true, isWritable: false },
      { pubkey: next, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([4, 0, 0, 0]),
  });
}
async function upgradeAuthority(): Promise<PublicKey | null> {
  const info = await accountInfo(PROGRAM_DATA);
  if (!info) throw new Error(`The program ${programId.toBase58()} is not deployed on ${RPC}`);
  // ProgramData: u32 tag, u64 slot, Option<Pubkey>.
  return info.data[12] === 1 ? new PublicKey(info.data.subarray(13, 45)) : null;
}

// --- Program accounts ---------------------------------------------------------------------------

type PoolStatus = 'open' | 'locked' | 'settled' | 'voided' | 'closed';
interface PoolState {
  status: PoolStatus;
  entriesRoot: string;
  entryCount: number;
  totalEntered: bigint;
  payoutsRoot: string;
  payoutsTotal: bigint;
  paidOut: bigint;
  refunded: bigint;
  creatorOwed: bigint;
  lockAt: number;
  rootDeadline: number;
}

async function readPool(pool: PublicKey): Promise<PoolState | null> {
  if (!(await exists(pool))) return null;
  // Anchor's account namespace is typed from the IDL at runtime.
  const accounts = program.account as unknown as Record<
    string,
    { fetch(at: PublicKey): Promise<Record<string, unknown>> }
  >;
  const raw = await withRetry(() => accounts.pool!.fetch(pool));
  const hex = (bytes: unknown) => Buffer.from(bytes as number[]).toString('hex');
  const big = (value: unknown) => BigInt((value as { toString(): string }).toString());
  return {
    status: Object.keys(raw.status as object)[0] as PoolStatus,
    entriesRoot: hex(raw.entriesRoot),
    entryCount: Number(raw.entryCount),
    totalEntered: big(raw.totalEntered),
    payoutsRoot: hex(raw.payoutsRoot),
    payoutsTotal: big(raw.payoutsTotal),
    paidOut: big(raw.paidOut),
    refunded: big(raw.refunded),
    creatorOwed: big(raw.creatorOwed),
    lockAt: Number(big(raw.lockAt)),
    rootDeadline: Number(big(raw.rootDeadline)),
  };
}

const settler = async () => readMultisig(connection, multisigPda(settlerSpec.createKey.publicKey));
const admin = async () => readMultisig(connection, multisigPda(adminSpec.createKey.publicKey));

// --- Setup --------------------------------------------------------------------------------------

async function fundSol(wallets: { key: PublicKey; label: string; lamports: number }[]) {
  const transfers: TransactionInstruction[] = [];
  const funded: string[] = [];
  for (const { key, label, lamports } of wallets) {
    const balance = await withRetry(() => connection.getBalance(key));
    if (balance < lamports / 2) {
      transfers.push(
        SystemProgram.transfer({
          fromPubkey: deployer.publicKey,
          toPubkey: key,
          lamports: lamports - balance,
        }),
      );
      funded.push(label);
    }
  }
  if (transfers.length > 0) {
    await send(`Fee SOL for ${funded.join(', ')}`, transfers, [deployer]);
  }
}

async function setUp() {
  const balance = await withRetry(() => connection.getBalance(deployer.publicKey));
  console.log(`Deployer ${deployer.publicKey.toBase58()}: ${(balance / LAMPORTS).toFixed(3)} SOL`);
  await fundSol([
    { key: memberA.publicKey, label: 'Squads member A', lamports: 0.05 * LAMPORTS },
    { key: memberB.publicKey, label: 'Squads member B', lamports: 0.05 * LAMPORTS },
    { key: operator.publicKey, label: 'the operator', lamports: 0.02 * LAMPORTS },
    // The founder's Phantom pays the fee of his approvals on devnet.
    { key: founder, label: 'the founder’s Phantom (devnet)', lamports: 0.05 * LAMPORTS },
  ]);

  const adminInfo = await ensureMultisig(connection, send, deployer, adminSpec);
  const settlerInfo = await ensureMultisig(connection, send, deployer, settlerSpec);
  console.log(`Admin multisig ${adminInfo.pda.toBase58()}, vault ${adminInfo.vault.toBase58()}`);
  console.log(
    `Settler multisig ${settlerInfo.pda.toBase58()}, vault ${settlerInfo.vault.toBase58()}`,
  );

  if (!(await exists(mint.publicKey))) {
    const space = 82;
    await send(
      'Create a test USDC mint (6 decimals)',
      [
        SystemProgram.createAccount({
          fromPubkey: deployer.publicKey,
          newAccountPubkey: mint.publicKey,
          lamports: await withRetry(() => connection.getMinimumBalanceForRentExemption(space)),
          space,
          programId: TOKEN,
        }),
        initializeMint2(deployer.publicKey),
      ],
      [deployer, mint],
    );
  }

  const config = await accountInfo(CONFIG);
  if (config && config.data.length < 100) {
    throw new Error(
      `The config ${CONFIG.toBase58()} still has the stage 0 layout (${config.data.length} bytes); ` +
        'it must be closed before initialize_config can make the stage 3 one',
    );
  }
  if (!config) {
    const ix = await methods('initializeConfig')(
      {
        admin: adminVault,
        settler: settlerVault,
        operator: operator.publicKey,
        treasury: adminVault,
      },
      {
        maxEntryAmount: bn(25n * USDC),
        maxPoolAmount: bn(5_000n * USDC),
        maxOpenAmount: bn(20_000n * USDC),
        maxRakeBps: 1_000,
        maxCreatorShareBps: 3_000,
      },
    )
      .accountsStrict({
        config: CONFIG,
        usdcMint: mint.publicKey,
        deployer: deployer.publicKey,
        program: programId,
        programData: PROGRAM_DATA,
        feeVault: FEE_VAULT,
        tokenProgram: TOKEN,
        systemProgram: SystemProgram.programId,
      })
      .instruction();
    await send(
      'initialize_config: admin and treasury = admin multisig vault, settler = settler multisig vault, launch limits, creator share up to 30% of the rake',
      [ix],
      [deployer],
    );
  }

  // USDC accounts: the players, the league creator and the treasury (the admin vault).
  const owners = [...players.slice(1).map((p) => p.publicKey), creator.publicKey, adminVault];
  const missing: PublicKey[] = [];
  for (const owner of owners) if (!(await exists(ata(owner)))) missing.push(owner);
  for (let i = 0; i < missing.length; i += 8) {
    await send(
      `Create ${missing.slice(i, i + 8).length} USDC accounts`,
      missing.slice(i, i + 8).map(createAtaIdempotent),
      [feePayer],
    );
  }
  const needs = [...playerNeeds()];
  const topUps: TransactionInstruction[] = [];
  for (const [n, need] of needs) {
    const have = await tokenBalance(ata(player(n).publicKey));
    // A margin of one entry for the refused attempts' preflight.
    const want = need + 25n * USDC;
    if (have < want) topUps.push(mintTo(ata(player(n).publicKey), want - have));
  }
  for (let i = 0; i < topUps.length; i += 10) {
    await send(`Test USDC for ${topUps.slice(i, i + 10).length} players`, topUps.slice(i, i + 10), [
      deployer,
    ]);
  }

  const authority = await upgradeAuthority();
  if (authority?.equals(deployer.publicKey)) {
    await send(
      'Move the program’s upgrade authority from the deployer to the admin multisig vault',
      [setUpgradeAuthority(deployer.publicKey, adminVault)],
      [deployer],
    );
  } else if (!authority?.equals(adminVault)) {
    throw new Error(`Unexpected upgrade authority ${authority?.toBase58() ?? 'none'}`);
  }
}

// --- Pool steps ---------------------------------------------------------------------------------

async function createPool(plan: ScenarioPlan) {
  const pool = poolAddress(plan);
  if (await exists(pool)) return pool;
  const now = BigInt(await chainTime());
  const lockAt = now + BigInt(plan.lockInSeconds);
  const ix = await methods('createPool')({
    poolId: Array.from(id16(TAG, plan.key)),
    contestId: Array.from(id16(TAG, `contest:${plan.key}`)),
    creator: plan.creatorShareBps > 0 ? creator.publicKey : PublicKey.default,
    entryAmount: bn(plan.entryAmount),
    maxAmount: bn(plan.maxAmount),
    rakeBps: plan.rakeBps,
    creatorShareBps: plan.creatorShareBps,
    maxEntriesPerWallet: plan.maxEntriesPerWallet,
    minPlayers: plan.minPlayers,
    lockAt: bn(lockAt),
    finalAt: bn(lockAt + 86_400n),
  })
    .accountsStrict({
      config: CONFIG,
      pool,
      vault: vaultAddress(pool),
      usdcMint: mint.publicKey,
      operator: operator.publicKey,
      feePayer: feePayer.publicKey,
      tokenProgram: TOKEN,
      systemProgram: SystemProgram.programId,
    })
    .instruction();
  await send(`S${plan.number}: create_pool “${plan.title}”`, [ix], [feePayer, operator]);
  return pool;
}

async function enterIx(pool: PublicKey, n: number, index: number) {
  const wallet = player(n).publicKey;
  return methods('enter')(index)
    .accountsStrict({
      config: CONFIG,
      pool,
      vault: vaultAddress(pool),
      entry: entryAddress(pool, wallet, index),
      previousEntry: index > 0 ? entryAddress(pool, wallet, index - 1) : null,
      playerToken: ata(wallet),
      usdcMint: mint.publicKey,
      player: wallet,
      feePayer: feePayer.publicKey,
      tokenProgram: TOKEN,
      systemProgram: SystemProgram.programId,
    } as never)
    .instruction();
}

async function enterAll(plan: ScenarioPlan, pool: PublicKey) {
  for (const { player: n, index } of entriesOf(plan)) {
    if (await exists(entryAddress(pool, player(n).publicKey, index))) continue;
    await send(
      `S${plan.number}: player ${n} enters${index > 0 ? ` (bracket ${index + 1})` : ''}`,
      [await enterIx(pool, n, index)],
      [feePayer, player(n)],
    );
  }
  for (const refused of plan.refused) {
    await expectRefused(
      `S${plan.number}: player ${refused.player} tries entry ${refused.index + 1}`,
      [await enterIx(pool, refused.player, refused.index)],
      [feePayer, player(refused.player)],
      refused.error,
    );
  }
}

function entriesRootOf(plan: ScenarioPlan) {
  return entriesRoot(entryLeaves(TAG, plan, (n) => player(n).publicKey.toBase58()));
}

async function lockPool(plan: ScenarioPlan, pool: PublicKey) {
  const root = entriesRootOf(plan);
  const count = entriesOf(plan).length;
  const ix = await methods('lock')(hexBytes(root.root), count, bn(plan.entryAmount * BigInt(count)))
    .accountsStrict({ config: CONFIG, pool, operator: operator.publicKey })
    .instruction();
  await send(`S${plan.number}: lock with the entries root of ${count} entries`, [ix], [operator]);
}

function payoutsRootOf(plan: ScenarioPlan, pool: PublicKey) {
  return payoutsRoot(
    payouts(plan).map((p) => ({
      pool: pool.toBase58(),
      wallet: player(p.player).publicKey.toBase58(),
      amount: p.amount.toString(),
    })),
  );
}

async function settleIx(plan: ScenarioPlan, pool: PublicKey) {
  const root = payoutsRootOf(plan, pool);
  const total = payouts(plan).reduce((sum, p) => sum + p.amount, 0n);
  return methods('settle')(hexBytes(root.root), bn(total))
    .accountsStrict({
      config: CONFIG,
      pool,
      vault: vaultAddress(pool),
      feeVault: FEE_VAULT,
      usdcMint: mint.publicKey,
      settler: settlerVault,
      tokenProgram: TOKEN,
    })
    .instruction();
}

async function voidIx(pool: PublicKey, authority: PublicKey) {
  return methods('void')().accountsStrict({ config: CONFIG, pool, authority }).instruction();
}

/** Proposes `instructions` in the multisig, as member A. */
async function proposeOnce(
  info: MultisigInfo,
  what: string,
  instructions: TransactionInstruction[],
) {
  return propose(connection, send, info, memberA, deployer, what, instructions);
}

/**
 * Runs `instructions` through the multisig with the script's two keys: propose (or pick up the
 * open proposal an interrupted run left for `subject`), approve, wait out the time lock, execute.
 */
async function throughMultisig(
  info: MultisigInfo,
  what: string,
  subject: PublicKey,
  instructions: TransactionInstruction[],
) {
  const index =
    (await findOpenProposal(connection, info, subject)) ??
    (await proposeOnce(info, what, instructions));
  const proposal = await readProposal(connection, info.pda, index);
  if (!proposal.approved.includes(memberA.publicKey.toBase58())) {
    await approve(send, info, index, memberA, deployer, 'member A');
  }
  if ((await readProposal(connection, info.pda, index)).state === 'active') {
    await approve(send, info, index, memberB, deployer, 'member B');
  }
  await waitTimeLock(info, index);
  await execute(connection, send, info, index, memberA, deployer, what);
  return index;
}

async function waitTimeLock(info: MultisigInfo, index: bigint) {
  for (;;) {
    const proposal = await readProposal(connection, info.pda, index);
    const left = timeLockLeft(proposal, info.timeLock, await chainTime());
    if (proposal.state === 'approved' && left === 0) return;
    if (proposal.state !== 'approved') throw new Error(`Transaction ${index} is ${proposal.state}`);
    console.log(`  time lock: ${left} s left on transaction ${index}`);
    await sleep(Math.min(left, 30) * 1000 + 2_000);
  }
}

async function claimAll(plan: ScenarioPlan, pool: PublicKey) {
  const root = payoutsRootOf(plan, pool);
  for (const { player: n, amount } of payouts(plan)) {
    const wallet = player(n).publicKey;
    if (await exists(claimAddress(pool, wallet))) continue;
    const proof = payoutProof(root, wallet.toBase58()).proof;
    const ix = await methods('claim')(bn(amount), proof.map(hexBytes))
      .accountsStrict({
        config: CONFIG,
        pool,
        vault: vaultAddress(pool),
        claimStatus: claimAddress(pool, wallet),
        wallet,
        walletToken: ata(wallet),
        usdcMint: mint.publicKey,
        feePayer: feePayer.publicKey,
        tokenProgram: TOKEN,
        systemProgram: SystemProgram.programId,
      })
      .instruction();
    await send(
      `S${plan.number}: player ${n} claims ${usdc(amount)} with a merkle proof`,
      [ix],
      [feePayer],
    );
  }
}

async function refundAll(plan: ScenarioPlan, pool: PublicKey) {
  for (const { player: n, index } of entriesOf(plan)) {
    const wallet = player(n).publicKey;
    const entry = entryAddress(pool, wallet, index);
    if (!(await exists(entry))) continue;
    const ix = await methods('refund')()
      .accountsStrict({
        config: CONFIG,
        pool,
        vault: vaultAddress(pool),
        entry,
        walletToken: ata(wallet),
        rentPayer: feePayer.publicKey,
        usdcMint: mint.publicKey,
        tokenProgram: TOKEN,
      })
      .instruction();
    await send(
      `S${plan.number}: refund ${usdc(plan.entryAmount)} to player ${n}`,
      [ix],
      [feePayer],
    );
  }
}

async function reclaimEntries(plan: ScenarioPlan, pool: PublicKey) {
  const left = [];
  for (const { player: n, index } of entriesOf(plan)) {
    const entry = entryAddress(pool, player(n).publicKey, index);
    if (await exists(entry)) left.push(entry);
  }
  for (let i = 0; i < left.length; i += 8) {
    const ixs = await Promise.all(
      left.slice(i, i + 8).map((entry) =>
        methods('reclaimRent')()
          .accountsStrict({
            pool,
            entry,
            claimStatus: null,
            rentPayer: feePayer.publicKey,
          } as never)
          .instruction(),
      ),
    );
    await send(`S${plan.number}: reclaim_rent of ${ixs.length} entries`, ixs, [feePayer]);
  }
}

async function reclaimClaims(plan: ScenarioPlan, pool: PublicKey) {
  const left = [];
  for (const { player: n } of payouts(plan)) {
    const claim = claimAddress(pool, player(n).publicKey);
    if (await exists(claim)) left.push(claim);
  }
  if (left.length === 0) return;
  const ixs = await Promise.all(
    left.map((claim) =>
      methods('reclaimRent')()
        .accountsStrict({
          pool,
          entry: null,
          claimStatus: claim,
          rentPayer: feePayer.publicKey,
        } as never)
        .instruction(),
    ),
  );
  await send(`S${plan.number}: reclaim_rent of ${ixs.length} claim records`, ixs, [feePayer]);
}

async function closePool(plan: ScenarioPlan, pool: PublicKey) {
  const ix = await methods('close')()
    .accountsStrict({
      config: CONFIG,
      pool,
      vault: vaultAddress(pool),
      feeVault: FEE_VAULT,
      rentPayer: feePayer.publicKey,
      usdcMint: mint.publicKey,
      operator: operator.publicKey,
      tokenProgram: TOKEN,
    })
    .instruction();
  await send(`S${plan.number}: close the finished pool`, [ix], [operator]);
}

/** After settlement: claims, the league creator's share, entry rent back, close, claim rent. */
async function finishSettled(plan: ScenarioPlan, pool: PublicKey) {
  await claimAll(plan, pool);
  let state = (await readPool(pool))!;
  if (state.status === 'settled' && state.creatorOwed > 0n) {
    const ix = await methods('claimCreator')()
      .accountsStrict({
        config: CONFIG,
        pool,
        vault: vaultAddress(pool),
        creatorToken: ata(creator.publicKey),
        usdcMint: mint.publicKey,
        tokenProgram: TOKEN,
      })
      .instruction();
    await send(
      `S${plan.number}: claim_creator pays the league creator ${usdc(state.creatorOwed)}`,
      [ix],
      [feePayer],
    );
  }
  await reclaimEntries(plan, pool);
  state = (await readPool(pool))!;
  if (state.status === 'settled') await closePool(plan, pool);
  await reclaimClaims(plan, pool);
}

async function finishVoided(plan: ScenarioPlan, pool: PublicKey) {
  await refundAll(plan, pool);
  const state = (await readPool(pool))!;
  if (state.status === 'voided') await closePool(plan, pool);
}

// --- Scenarios ----------------------------------------------------------------------------------

const plan = (n: number) => SCENARIOS.find((s) => s.number === n)!;

/** Scenarios 2 and 6: settled by the settler multisig with the script's two keys. */
async function settledByScript(p: ScenarioPlan) {
  const pool = await createPool(p);
  let state = (await readPool(pool))!;
  if (state.status === 'open') {
    await enterAll(p, pool);
    await lockPool(p, pool);
    state = (await readPool(pool))!;
  }
  if (state.status === 'locked') {
    const info = await settler();
    const { rake, creator: share } = splitRake(state.totalEntered, p.rakeBps, p.creatorShareBps);
    await throughMultisig(
      info,
      `settle S${p.number}: ${usdc(state.totalEntered - rake)} to winners, rake ${usdc(rake)}` +
        (share > 0n ? ` (${usdc(share)} of it to the league creator)` : ''),
      pool,
      [await settleIx(p, pool)],
    );
  }
  await finishSettled(p, pool);
}

/** Scenario 1: settled through the settler multisig, the second approval from Phantom. */
async function scenario1(stopForFounder: boolean): Promise<'done' | 'waiting'> {
  const p = plan(1);
  const pool = await createPool(p);
  let state = (await readPool(pool))!;
  if (state.status === 'open') {
    await enterAll(p, pool);
    await lockPool(p, pool);
    state = (await readPool(pool))!;
  }
  if (state.status === 'locked') {
    const info = await settler();
    const stateFile = `${OUT_DIR}/founder-proposal.json`;
    let index: bigint | null = null;
    try {
      const saved = JSON.parse(readFileSync(stateFile, 'utf8')) as { pool: string; index: string };
      if (saved.pool === pool.toBase58()) index = BigInt(saved.index);
    } catch {
      // No proposal yet, or from another run.
    }
    // A proposal from an earlier run is found by scanning the recent transactions.
    if (index === null) index = await findOpenProposal(connection, info, pool);
    if (index === null) {
      index = await proposeOnce(info, `settle S1 with the founder’s signature`, [
        await settleIx(p, pool),
      ]);
      await approve(send, info, index, memberA, deployer, 'member A');
    }
    writeFileSync(stateFile, JSON.stringify({ pool: pool.toBase58(), index: index.toString() }));
    let proposal = await readProposal(connection, info.pda, index);
    if (proposal.state === 'active' && founderSigner) {
      await approve(send, info, index, founderSigner, founderSigner, 'the founder');
      proposal = await readProposal(connection, info.pda, index);
    }
    if (proposal.state !== 'approved' && proposal.state !== 'executed') {
      const message =
        `S1 waits for the founder: open the settler multisig ${info.pda.toBase58()} in Squads ` +
        `on devnet and approve transaction ${index} with Phantom ${founder.toBase58()}`;
      notes.push(message);
      console.log(`\n⏸ ${message}\n`);
      if (stopForFounder) return 'waiting';
      throw new Error(message);
    }
    if (!proposal.approved.includes(founder.toBase58())) {
      throw new Error(`Transaction ${index} was approved without the founder`);
    }
    if (proposal.state === 'approved') {
      await execute(connection, send, info, index, memberA, deployer, 'settle S1');
    }
    notes.push(
      `S1 settled through the settler multisig ${info.pda.toBase58()}, transaction ${index}, ` +
        `approved by member A and the founder (${founder.toBase58()})`,
    );
  }
  await finishSettled(p, pool);
  return 'done';
}

/** Scenario 3: fewer players than the minimum; the lock from lock time voids the pool. */
async function scenario3Start() {
  const p = plan(3);
  const pool = await createPool(p);
  if ((await readPool(pool))!.status === 'open') await enterAll(p, pool);
}
async function scenario3Finish() {
  const p = plan(3);
  const pool = poolAddress(p);
  let state = (await readPool(pool))!;
  if (state.status === 'open') {
    const wait = state.lockAt - (await chainTime());
    if (wait > 0) {
      console.log(`  S3: ${wait} s until lock time`);
      await sleep(wait * 1000 + 3_000);
    }
    await lockPool(p, pool);
    state = (await readPool(pool))!;
    if (state.status !== 'voided') throw new Error(`S3 is ${state.status}, not voided`);
  }
  await finishVoided(p, pool);
}

/** Scenario 4: voided through the settler multisig after the lock. */
async function scenario4() {
  const p = plan(4);
  const pool = await createPool(p);
  let state = (await readPool(pool))!;
  if (state.status === 'open') {
    await enterAll(p, pool);
    await lockPool(p, pool);
    state = (await readPool(pool))!;
  }
  if (state.status === 'locked') {
    await throughMultisig(await settler(), 'void S4 after its lock', pool, [
      await voidIx(pool, settlerVault),
    ]);
  }
  await finishVoided(p, pool);
}

/** Scenario 5: no root by lock time + 30 min; a player voids the pool without any signature. */
async function scenario5Start() {
  const p = plan(5);
  const pool = await createPool(p);
  if ((await readPool(pool))!.status === 'open') await enterAll(p, pool);
}
async function scenario5Finish() {
  const p = plan(5);
  const pool = poolAddress(p);
  const voider = player(1);
  let state = (await readPool(pool))!;
  if (state.status === 'open') {
    const now = await chainTime();
    if (now < state.rootDeadline) {
      await expectRefused(
        'S5: player 1 tries to void before the root deadline',
        [await voidIx(pool, voider.publicKey)],
        [feePayer, voider],
        'VoidNotAllowed',
      );
      if (ROOT_TIMEOUT === 'skip') {
        notes.push('S5: the 30-minute wait was skipped (ROOT_TIMEOUT=skip)');
        return;
      }
      const wait = state.rootDeadline - (await chainTime());
      console.log(`  S5: ${wait} s until the root deadline`);
      await sleep(wait * 1000 + 5_000);
    }
    await send(
      'S5: player 1 voids the pool — no entries root 30 minutes after lock time',
      [await voidIx(pool, voider.publicKey)],
      [feePayer, voider],
    );
    state = (await readPool(pool))!;
  }
  if (state.status === 'voided') await finishVoided(p, pool);
}

/** Scenario 6's last step: the treasury withdraws the rake through the admin multisig. */
async function withdrawRake() {
  const balance = await tokenBalance(FEE_VAULT);
  if (balance === 0n) return;
  const ix = await methods('withdrawFees')(bn(balance))
    .accountsStrict({
      config: CONFIG,
      feeVault: FEE_VAULT,
      treasuryToken: ata(adminVault),
      usdcMint: mint.publicKey,
      treasury: adminVault,
      tokenProgram: TOKEN,
    })
    .instruction();
  const info = await admin();
  await throughMultisig(
    info,
    `withdraw_fees: ${usdc(balance)} of rake to the treasury`,
    FEE_VAULT,
    [ix],
  );
  notes.push(
    `S6: ${usdc(balance)} of rake withdrawn through the admin multisig after its ${info.timeLock} s time lock`,
  );
}

async function run(stopForFounder: boolean) {
  // The two pools that wait for a deadline start first, so their waits overlap the rest.
  await scenario3Start();
  await scenario5Start();
  await settledByScript(plan(2));
  await scenario4();
  await settledByScript(plan(6));
  const first = await scenario1(stopForFounder);
  await scenario3Finish();
  await withdrawRake();
  await scenario5Finish();
  return first;
}

// --- Verify -------------------------------------------------------------------------------------

const CLI = new URL('../../packages/verify/dist/cli.js', import.meta.url).pathname;

async function verify() {
  mkdirSync(`${OUT_DIR}/roots`, { recursive: true });
  const results: Record<string, unknown>[] = [];
  for (const p of SCENARIOS) {
    const pool = poolAddress(p);
    const state = await readPool(pool);
    if (!state) continue;
    const row: Record<string, unknown> = { scenario: p.number, pool: pool.toBase58() };
    if (state.entriesRoot !== '0'.repeat(64)) {
      const file = `${OUT_DIR}/roots/s${p.number}-entries.json`;
      const leaves = entryLeaves(TAG, p, (n) => player(n).publicKey.toBase58());
      writeFileSync(file, JSON.stringify({ leaves, root: state.entriesRoot }, null, 2));
      row.entries = execFileSync('node', [CLI, 'roots', file], { encoding: 'utf8' }).trim();
    }
    if (state.payoutsRoot !== '0'.repeat(64)) {
      const file = `${OUT_DIR}/roots/s${p.number}-payouts.json`;
      const leaves = payouts(p).map((x) => ({
        pool: pool.toBase58(),
        wallet: player(x.player).publicKey.toBase58(),
        amount: x.amount.toString(),
      }));
      writeFileSync(
        file,
        JSON.stringify(
          { leaves, root: state.payoutsRoot, total: state.payoutsTotal.toString() },
          null,
          2,
        ),
      );
      row.payouts = execFileSync('node', [CLI, 'payouts', file], { encoding: 'utf8' }).trim();
    }
    row.status = state.status;
    results.push(row);
    console.log(`S${p.number} ${pool.toBase58()} ${state.status}: roots match the chain`);
  }
  return results;
}

// --- Status and summary -------------------------------------------------------------------------

async function status() {
  const out: Record<string, unknown> = {
    deployerSol: (await withRetry(() => connection.getBalance(deployer.publicKey))) / LAMPORTS,
    upgradeAuthority: (await upgradeAuthority())?.toBase58() ?? null,
    config: (await accountInfo(CONFIG))?.data.length ?? null,
    operator: (await configOperator())?.toBase58() ?? null,
    mintAuthority: (await mintAuthority())?.toBase58() ?? null,
  };
  for (const spec of [adminSpec, settlerSpec]) {
    const at = multisigPda(spec.createKey.publicKey);
    out[spec.label] = (await exists(at)) ? await readMultisig(connection, at) : null;
  }
  out.pools = Object.fromEntries(
    await Promise.all(
      SCENARIOS.map(async (p) => [
        `S${p.number}`,
        (await readPool(poolAddress(p)))?.status ?? null,
      ]),
    ),
  );
  return out;
}

function writeSummary(extra: Record<string, unknown>) {
  mkdirSync(OUT_DIR, { recursive: true });
  const summary = {
    step: STEP,
    tag: TAG,
    cluster: CLUSTER,
    program: programId.toBase58(),
    config: CONFIG.toBase58(),
    testUsdcMint: mint.publicKey.toBase58(),
    multisigs: {
      admin: {
        multisig: multisigPda(adminSpec.createKey.publicKey).toBase58(),
        vault: adminVault.toBase58(),
        timeLock: ADMIN_TIMELOCK,
      },
      settler: {
        multisig: multisigPda(settlerSpec.createKey.publicKey).toBase58(),
        vault: settlerVault.toBase58(),
        timeLock: 0,
      },
      members: {
        a: memberA.publicKey.toBase58(),
        b: memberB.publicKey.toBase58(),
        founder: founder.toBase58(),
      },
    },
    operator: operator.publicKey.toBase58(),
    pools: Object.fromEntries(SCENARIOS.map((p) => [`S${p.number}`, poolAddress(p).toBase58()])),
    plannedEntries: totalEntries(),
    notes,
    ...extra,
    steps,
  };
  const file = `${OUT_DIR}/stage3-${STEP}.json`;
  // The log carries the state too: a run's artifact is not always within reach.
  const replacer = (_: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v);
  if (extra.status) console.log(`\nStatus: ${JSON.stringify(extra.status, replacer, 2)}`);
  if (notes.length > 0) console.log(`\nNotes:\n${notes.map((n) => `- ${n}`).join('\n')}`);
  writeFileSync(
    file,
    `${JSON.stringify(summary, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2)}\n`,
  );
  console.log(`\n${steps.length} transactions; summary in ${file}`);
}

// --- Stage 4: the backend's operator key ---------------------------------------------------------

/** Config layout after the 8-byte discriminator: admin, settler, operator, treasury, mint. */
async function configOperator(): Promise<PublicKey | null> {
  const info = await accountInfo(CONFIG);
  return info ? new PublicKey(info.data.subarray(72, 104)) : null;
}

async function updateConfigIx(update: Record<string, unknown>) {
  const empty = {
    settler: null,
    operator: null,
    treasury: null,
    maxEntryAmount: null,
    maxPoolAmount: null,
    maxOpenAmount: null,
    maxRakeBps: null,
    maxCreatorShareBps: null,
    paused: null,
  };
  return methods('updateConfig')({ ...empty, ...update })
    .accountsStrict({ config: CONFIG, admin: adminVault })
    .instruction();
}

/**
 * Makes `next` the operator through the admin multisig: member A proposes and approves, the
 * founder approves from Phantom, and once the time lock has passed the proposal is executed.
 * Every run reads the config and the open proposal first, so it is safe to run again: the
 * first run stops at the founder's approval, a later one executes.
 */
async function setOperator(next: PublicKey, stopForFounder: boolean): Promise<'done' | 'waiting'> {
  const current = await configOperator();
  if (!current) throw new Error(`No config at ${CONFIG.toBase58()}: run setup first`);
  if (current.equals(next)) {
    notes.push(`The operator is already ${next.toBase58()}`);
    return 'done';
  }
  if ([adminVault, settlerVault, founder].some((role) => role.equals(next))) {
    throw new Error(`${next.toBase58()} is a multisig vault or the founder, not a backend key`);
  }
  const info = await admin();
  let index = await findOpenProposal(connection, info, next);
  if (index === null) {
    index = await proposeOnce(info, `update_config: operator ${next.toBase58()}`, [
      await updateConfigIx({ operator: next }),
    ]);
  }
  let proposal = await readProposal(connection, info.pda, index);
  if (proposal.state === 'active' && !proposal.approved.includes(memberA.publicKey.toBase58())) {
    await approve(send, info, index, memberA, deployer, 'member A');
    proposal = await readProposal(connection, info.pda, index);
  }
  if (proposal.state === 'active' && founderSigner) {
    await approve(send, info, index, founderSigner, founderSigner, 'the founder');
    proposal = await readProposal(connection, info.pda, index);
  }
  if (proposal.state !== 'approved' && proposal.state !== 'executed') {
    const message =
      `The operator change waits for the founder: open the admin multisig ${info.pda.toBase58()} ` +
      `in Squads on devnet and approve transaction ${index} with Phantom ${founder.toBase58()}, ` +
      `then run this step again after the ${info.timeLock} s time lock`;
    notes.push(message);
    console.log(`\n⏸ ${message}\n`);
    if (stopForFounder) return 'waiting';
    throw new Error(message);
  }
  if (!proposal.approved.includes(founder.toBase58())) {
    throw new Error(`Transaction ${index} was approved without the founder`);
  }
  if (proposal.state === 'approved') {
    await waitTimeLock(info, index);
    await execute(connection, send, info, index, memberA, deployer, 'update_config: operator');
  }
  const after = await configOperator();
  if (!after?.equals(next)) {
    throw new Error(`The config still names ${after?.toBase58()} as operator`);
  }
  notes.push(
    `Operator ${current.toBase58()} → ${next.toBase58()} through the admin multisig ` +
      `${info.pda.toBase58()}, transaction ${index}, approved by member A and the founder ` +
      `(${founder.toBase58()}) after the ${info.timeLock} s time lock`,
  );
  return 'done';
}

function newOperator(): PublicKey {
  const value = process.env.NEW_OPERATOR?.trim();
  if (!value) throw new Error('Set NEW_OPERATOR to the backend operator key’s public address');
  return new PublicKey(value);
}

// --- Stage 4: the worker's key in the settler multisig --------------------------------------------

/**
 * ADR 0015, section 3: the worker's key takes member A's place in the settler multisig, with every
 * permission, so the worker proposes, approves and executes settle with the founder's approval as
 * the second vote. The config transaction needs the founder too.
 */
async function setSettlerMember(
  next: PublicKey,
  stopForFounder: boolean,
): Promise<'done' | 'waiting'> {
  const info = await settler();
  const has = (key: PublicKey) => info.members.includes(key.toBase58());
  if (has(next) && !has(memberA.publicKey)) {
    notes.push(`The settler multisig already has ${next.toBase58()} in member A's place`);
    return 'done';
  }
  if (
    [adminVault, settlerVault, founder, memberA.publicKey, memberB.publicKey, deployer.publicKey]
      .concat([operator.publicKey])
      .some((role) => role.equals(next))
  ) {
    throw new Error(`${next.toBase58()} is already a role of the program, not the worker's key`);
  }
  let index = await findOpenProposal(connection, info, next);
  if (index === null) {
    index = await proposeMemberSwap(
      connection,
      send,
      info,
      memberA,
      deployer,
      next,
      memberA.publicKey,
    );
  }
  let proposal = await readProposal(connection, info.pda, index);
  if (proposal.state === 'active' && !proposal.approved.includes(memberA.publicKey.toBase58())) {
    await approve(send, info, index, memberA, deployer, 'member A');
    proposal = await readProposal(connection, info.pda, index);
  }
  if (proposal.state === 'active' && founderSigner) {
    await approve(send, info, index, founderSigner, founderSigner, 'the founder');
    proposal = await readProposal(connection, info.pda, index);
  }
  if (proposal.state !== 'approved' && proposal.state !== 'executed') {
    const message =
      `The settler member change waits for the founder: open the settler multisig ` +
      `${info.pda.toBase58()} in Squads on devnet and approve transaction ${index} with Phantom ` +
      `${founder.toBase58()}, then run this step again`;
    notes.push(message);
    console.log(`\n⏸ ${message}\n`);
    if (stopForFounder) return 'waiting';
    throw new Error(message);
  }
  if (!proposal.approved.includes(founder.toBase58())) {
    throw new Error(`Transaction ${index} was approved without the founder`);
  }
  if (proposal.state === 'approved') {
    // Member B executes: member A leaves the multisig with this transaction.
    await executeConfig(send, info, index, memberB, deployer, `member ${next.toBase58()} for A`);
  }
  const after = await settler();
  const want = [memberB.publicKey, next, founder].map((k) => k.toBase58()).sort();
  if (JSON.stringify([...after.members].sort()) !== JSON.stringify(want) || after.threshold !== 2) {
    throw new Error(
      `The settler multisig is ${after.threshold} of [${after.members.join(', ')}], not 2 of [${want.join(', ')}]`,
    );
  }
  notes.push(
    `Settler member A ${memberA.publicKey.toBase58()} → ${next.toBase58()} in the settler ` +
      `multisig ${info.pda.toBase58()}, transaction ${index}, approved by member A and the ` +
      `founder (${founder.toBase58()}); still 2 of 3`,
  );
  return 'done';
}

function newSettlerMember(): PublicKey {
  const value = process.env.NEW_SETTLER_MEMBER?.trim();
  if (!value) throw new Error('Set NEW_SETTLER_MEMBER to the worker settler key’s public address');
  return new PublicKey(value);
}

// --- Stage 4: the test USDC faucet ---------------------------------------------------------------

/** The SOL the faucet key keeps for fees and new token accounts (≈ 240 accounts). */
const FAUCET_SOL = LAMPORTS / 2;

/** SPL Token mint: `mint_authority` is a COption<Pubkey>, a 4-byte tag then the key. */
async function mintAuthority(): Promise<PublicKey | null> {
  const info = await accountInfo(mint.publicKey);
  if (!info) throw new Error(`No test USDC mint at ${mint.publicKey.toBase58()}: run setup first`);
  return info.data.readUInt32LE(0) === 1 ? new PublicKey(info.data.subarray(4, 36)) : null;
}

/** SPL Token SetAuthority for MintTokens. */
function setMintAuthority(current: PublicKey, next: PublicKey) {
  return new TransactionInstruction({
    programId: TOKEN,
    keys: [
      { pubkey: mint.publicKey, isSigner: false, isWritable: true },
      { pubkey: current, isSigner: true, isWritable: false },
    ],
    data: Buffer.concat([Buffer.from([6, 0, 1]), next.toBuffer()]),
  });
}

/**
 * Hands the test mint to the faucet key and funds it. Safe to run again: it reads the mint and
 * the key's balance first and only does what is missing.
 */
async function setFaucet(next: PublicKey) {
  const current = await mintAuthority();
  if (current?.equals(next)) {
    notes.push(`The test USDC mint's authority is already ${next.toBase58()}`);
  } else {
    if (!current?.equals(deployer.publicKey)) {
      throw new Error(
        `The test mint's authority is ${current?.toBase58() ?? 'none'}, not the deployer`,
      );
    }
    await send(
      'test USDC mint → faucet key',
      [setMintAuthority(deployer.publicKey, next)],
      [deployer],
    );
    if (!(await mintAuthority())?.equals(next)) {
      throw new Error('The mint authority did not change');
    }
    notes.push(
      `Test USDC mint ${mint.publicKey.toBase58()}: authority ${deployer.publicKey.toBase58()} → ${next.toBase58()}`,
    );
  }
  const balance = await withRetry(() => connection.getBalance(next));
  if (balance < FAUCET_SOL) {
    await send(
      'SOL for the faucet key',
      [
        SystemProgram.transfer({
          fromPubkey: deployer.publicKey,
          toPubkey: next,
          lamports: FAUCET_SOL - balance,
        }),
      ],
      [deployer],
    );
    notes.push(`The faucet key got ${(FAUCET_SOL - balance) / LAMPORTS} SOL from the deployer`);
  }
}

function newMintAuthority(): PublicKey {
  const value = process.env.NEW_MINT_AUTHORITY?.trim();
  if (!value) throw new Error('Set NEW_MINT_AUTHORITY to the faucet key’s public address');
  return new PublicKey(value);
}

// --- Stage 4: entries without a bracket for the acceptance round (#149) -------------------------

/**
 * Wallets of the script that enter a staging pool by default: with the founder's own wallet, the
 * pool reaches the program's 10 players and locks with a root instead of being voided.
 */
const POOL_ENTRY_WALLETS = Number(process.env.POOL_ENTRY_WALLETS ?? 9);

/**
 * Has the script's players (stage 3 keys, holding what the run refunded and paid them) enter a
 * paid pool of the backend directly in the program, one entry each: the backend sees entries
 * without a bracket (ADR 0016 addendum), 0 points, ranked last. With POOL_ENTRY_WALLETS=0 it only
 * reports the pool and the players' test USDC. All or nothing: if too few players hold the entry,
 * nothing is sent.
 */
async function poolEntries(): Promise<Record<string, unknown>> {
  const value = process.env.POOL?.trim();
  if (!value) throw new Error('Set POOL to the address of the pool to enter');
  const pool = new PublicKey(value);
  const accounts = program.account as unknown as Record<
    string,
    { fetch(at: PublicKey): Promise<Record<string, unknown>> }
  >;
  const read = async () => {
    const raw = await withRetry(() => accounts.pool!.fetch(pool));
    const big = (v: unknown) => BigInt((v as { toString(): string }).toString());
    return {
      status: Object.keys(raw.status as object)[0] as PoolStatus,
      entryAmount: big(raw.entryAmount),
      lockAt: Number(big(raw.lockAt)),
      entryCount: Number(raw.entryCount),
      playerCount: Number(raw.playerCount),
    };
  };
  const before = await read();
  const balances: { player: number; wallet: string; usdc: bigint; entered: boolean }[] = [];
  for (let n = 0; n < players.length; n++) {
    const wallet = player(n).publicKey;
    balances.push({
      player: n,
      wallet: wallet.toBase58(),
      usdc: (await exists(ata(wallet))) ? await tokenBalance(ata(wallet)) : 0n,
      entered: await exists(entryAddress(pool, wallet, 0)),
    });
  }
  const already = balances.filter((b) => b.entered).length;
  const able = balances.filter((b) => !b.entered && b.usdc >= before.entryAmount);
  const wanted = Math.max(0, POOL_ENTRY_WALLETS - already);
  console.log(
    `Pool ${pool.toBase58()}: ${before.status}, entry ${usdc(before.entryAmount)}, ` +
      `${before.playerCount} players; ${already} of the script's players in it, ${able.length} more can enter`,
  );
  if (wanted > 0) {
    if (before.status !== 'open') throw new Error(`pool ${pool.toBase58()} is ${before.status}`);
    if ((await chainTime()) > before.lockAt - 120) {
      throw new Error(`pool ${pool.toBase58()} locks in less than 2 minutes`);
    }
    if (able.length < wanted) {
      throw new Error(
        `only ${able.length} of the script's players hold ${usdc(before.entryAmount)}; ${wanted} needed`,
      );
    }
    for (const b of able.slice(0, wanted)) {
      await send(
        `Player ${b.player} enters pool ${pool.toBase58()}`,
        [await enterIx(pool, b.player, 0)],
        [feePayer, player(b.player)],
      );
    }
  }
  const after = await read();
  notes.push(
    `Pool ${pool.toBase58()}: ${after.playerCount} players, ${after.entryCount} entries after ${wanted} new`,
  );
  return { pool: pool.toBase58(), before, after, balances };
}

// --- Main ---------------------------------------------------------------------------------------

console.log(`Stage 3 devnet run (${STEP}), program ${programId.toBase58()} on ${RPC}, tag ${TAG}`);
mkdirSync(OUT_DIR, { recursive: true });
switch (STEP) {
  case 'setup':
    await setUp();
    writeSummary({ status: await status() });
    break;
  case 'run': {
    const first = await run(true);
    writeSummary({ scenario1: first, status: await status() });
    break;
  }
  case 'finish':
    await scenario1(false);
    await scenario5Finish();
    writeSummary({ status: await status(), verify: await verify() });
    break;
  case 'verify':
    writeSummary({ verify: await verify() });
    break;
  case 'all': {
    await setUp();
    await run(false);
    const verified = await verify();
    // Last, since the script's own operator key creates and locks the pools above, and the
    // deployer mints the players' test USDC.
    await setOperator(scriptKey('backend-operator').publicKey, false);
    await setFaucet(scriptKey('faucet').publicKey);
    await setSettlerMember(scriptKey('settler-member').publicKey, false);
    writeSummary({ status: await status(), verify: verified });
    break;
  }
  case 'mint-authority': {
    await setFaucet(newMintAuthority());
    writeSummary({ status: await status() });
    break;
  }
  case 'operator': {
    const outcome = await setOperator(newOperator(), true);
    writeSummary({ operatorChange: outcome, status: await status() });
    break;
  }
  case 'settler-member': {
    const outcome = await setSettlerMember(newSettlerMember(), true);
    writeSummary({ settlerMemberChange: outcome, status: await status() });
    break;
  }
  case 'pool-entries':
    writeSummary({ poolEntries: await poolEntries() });
    break;
  case 'status':
    writeSummary({ status: await status() });
    break;
  default:
    throw new Error(
      `Unknown step ${STEP}: setup, run, finish, verify, operator, mint-authority, settler-member, pool-entries, all or status`,
    );
}
