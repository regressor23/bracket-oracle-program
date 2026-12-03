// Hackathon demo of the pool program on Solana devnet (Perps and Prediction Markets, December 2026).
//
// Runs two pools end to end against a demo deployment of the program and writes every transaction
// to demo-transactions.json:
//   1. A league pool: four entries, an early lock, settlement with a payouts root from the engine,
//      two claims with merkle proofs, the creator's share, rake withdrawal, close and rent back.
//   2. A public pool short of players: voided by the settler, both entries refunded, closed.
//
// The USDC here is a test mint with 6 decimals; no real money is involved. The demo keys (roles,
// players, mint) are derived from the deployer's key and the program id, so a rerun against the
// same deployment reuses them. Run by .github/workflows/demo-devnet.yml:
//   DEPLOYER_KEYPAIR=<path> node demo/devnet-demo.ts   (from tests/, after the program build)

import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import anchor, { type Idl } from '@anchor-lang/core';
import { payoutProof, payoutsRoot } from '@bracket-oracle/engine';
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js';
import { sendSigned, withRetry } from './send.ts';

// @anchor-lang/core is CommonJS: Node gives its exports to ESM only as the default export.
const { AnchorProvider, BN, Program } = anchor;

const RPC = process.env.DEVNET_RPC ?? 'https://api.devnet.solana.com';
const CLUSTER = process.env.EXPLORER_CLUSTER ?? 'devnet';
const OUT = process.env.DEMO_OUT ?? 'demo-transactions.json';
// A pause between transactions; the public devnet RPC answers 429 when pushed.
const PAUSE_MS = Number(process.env.DEMO_PAUSE_MS ?? 500);
const TOKEN = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ATA_PROGRAM = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const LOADER_V3 = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
const USDC = 1_000_000n;

const keypairPath = process.env.DEPLOYER_KEYPAIR;
if (!keypairPath) throw new Error('Set DEPLOYER_KEYPAIR to the path of the deployer keypair');
const deployer = Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(readFileSync(keypairPath, 'utf8')) as number[]),
);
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
      signTransaction: () => Promise.reject(new Error('the demo signs its own transactions')),
      signAllTransactions: () => Promise.reject(new Error('the demo signs its own transactions')),
    },
    {},
  ),
);

/** A demo key, the same on every run against this deployment. */
function demoKey(label: string): Keypair {
  const seed = createHash('sha256')
    .update(deployer.secretKey)
    .update(`bracket-oracle-demo:${programId.toBase58()}:${label}`)
    .digest();
  return Keypair.fromSeed(seed);
}

const pda = (...seeds: (Buffer | Uint8Array)[]) =>
  PublicKey.findProgramAddressSync(
    seeds.map((s) => Buffer.from(s)),
    programId,
  )[0];
const CONFIG = pda(Buffer.from('config'));
const poolAddress = (id: Uint8Array) => pda(Buffer.from('pool'), id);
const vaultAddress = (pool: PublicKey) => pda(Buffer.from('vault'), pool.toBuffer());
const feeVaultAddress = (mint: PublicKey) => pda(Buffer.from('fees'), mint.toBuffer());
const entryAddress = (pool: PublicKey, wallet: PublicKey, index: number) =>
  pda(Buffer.from('entry'), pool.toBuffer(), wallet.toBuffer(), Uint8Array.of(index));
const claimAddress = (pool: PublicKey, wallet: PublicKey) =>
  pda(Buffer.from('claim'), pool.toBuffer(), wallet.toBuffer());
const ata = (owner: PublicKey, mint: PublicKey) =>
  PublicKey.findProgramAddressSync(
    [owner.toBuffer(), TOKEN.toBuffer(), mint.toBuffer()],
    ATA_PROGRAM,
  )[0];
const bn = (value: bigint | number) => new BN(value.toString());
const hexBytes = (hex: string) => Array.from(Buffer.from(hex, 'hex'));
const usdc = (amount: bigint) => `$${(Number(amount) / 1e6).toFixed(2)}`;

function methods(name: string) {
  const method = program.methods[name];
  if (!method) throw new Error(`${name} is missing from the IDL`);
  return method;
}

interface Step {
  step: string;
  signature: string;
  explorer: string;
}
const steps: Step[] = [];

async function send(step: string, instructions: TransactionInstruction[], signers: Keypair[]) {
  const unique = [...new Map(signers.map((s) => [s.publicKey.toBase58(), s])).values()];
  try {
    // Signed once per blockhash; sendSigned resends the same bytes, so a step never runs twice.
    // Only a blockhash that expired before the transaction landed gets a fresh one.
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
      await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
      return signature;
    }
  } catch (error) {
    const logs = (error as { logs?: string[] }).logs;
    console.error(`✗ ${step}`);
    if (logs) console.error(logs.join('\n'));
    throw error;
  }
}

const exists = async (at: PublicKey) =>
  (await withRetry(() => connection.getAccountInfo(at))) !== null;

// SPL Token instructions, built by hand to avoid another dependency.
function initializeMint2(mint: PublicKey, authority: PublicKey, decimals: number) {
  return new TransactionInstruction({
    programId: TOKEN,
    keys: [{ pubkey: mint, isSigner: false, isWritable: true }],
    data: Buffer.concat([Buffer.from([20, decimals]), authority.toBuffer(), Buffer.from([0])]),
  });
}
function createAtaIdempotent(payer: PublicKey, owner: PublicKey, mint: PublicKey) {
  return new TransactionInstruction({
    programId: ATA_PROGRAM,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: ata(owner, mint), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
}
function mintTo(mint: PublicKey, to: PublicKey, authority: PublicKey, amount: bigint) {
  const data = Buffer.alloc(9);
  data.writeUInt8(7, 0);
  data.writeBigUInt64LE(amount, 1);
  return new TransactionInstruction({
    programId: TOKEN,
    keys: [
      { pubkey: mint, isSigner: false, isWritable: true },
      { pubkey: to, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
    ],
    data,
  });
}
async function tokenBalance(at: PublicKey): Promise<bigint> {
  const info = await withRetry(() => connection.getTokenAccountBalance(at));
  return BigInt(info.value.amount);
}

// --- Actors -------------------------------------------------------------------------------------

const admin = demoKey('admin'); // also the treasury, as at launch
const settler = demoKey('settler');
const operator = demoKey('operator');
const creator = demoKey('league-creator');
const mint = demoKey('test-usdc-mint');
const players = [1, 2, 3, 4].map((n) => demoKey(`player-${n}`));
const feePayer = deployer; // the platform's fee payer: players need no SOL

async function fund(wallets: Keypair[]) {
  const transfers: TransactionInstruction[] = [];
  for (const wallet of wallets) {
    const balance = await withRetry(() => connection.getBalance(wallet.publicKey));
    if (balance < 5_000_000) {
      transfers.push(
        SystemProgram.transfer({
          fromPubkey: deployer.publicKey,
          toPubkey: wallet.publicKey,
          lamports: 20_000_000 - balance,
        }),
      );
    }
  }
  if (transfers.length > 0)
    await send('Fund the demo role keys with fee SOL', transfers, [deployer]);
}

async function setUp() {
  await fund([admin, settler, operator]);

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
        initializeMint2(mint.publicKey, deployer.publicKey, 6),
      ],
      [deployer, mint],
    );
  }

  if (!(await exists(CONFIG))) {
    const [programData] = PublicKey.findProgramAddressSync([programId.toBuffer()], LOADER_V3);
    const ix = await methods('initializeConfig')(
      {
        admin: admin.publicKey,
        settler: settler.publicKey,
        operator: operator.publicKey,
        treasury: admin.publicKey,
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
        programData,
        feeVault: feeVaultAddress(mint.publicKey),
        tokenProgram: TOKEN,
        systemProgram: SystemProgram.programId,
      })
      .instruction();
    await send('initialize_config: roles, test USDC mint, launch limits', [ix], [deployer]);
  }

  // Every player gets a USDC account with $100 of test USDC; the creator and the treasury get
  // empty accounts to be paid into.
  const accounts = [...players, creator, admin].map((w) =>
    createAtaIdempotent(deployer.publicKey, w.publicKey, mint.publicKey),
  );
  await send(
    'Create USDC accounts for the players, the league creator and the treasury',
    accounts,
    [deployer],
  );
  await send(
    'Give each player $100 of test USDC',
    players.map((p) =>
      mintTo(mint.publicKey, ata(p.publicKey, mint.publicKey), deployer.publicKey, 100n * USDC),
    ),
    [deployer],
  );
}

// --- Pools --------------------------------------------------------------------------------------

interface PoolParams {
  creator: PublicKey;
  creatorShareBps: number;
  entryAmount: bigint;
  minPlayers: number;
}

async function createPool(label: string, params: PoolParams) {
  const poolId = randomBytes(16);
  const pool = poolAddress(poolId);
  const now = BigInt(Math.floor(Date.now() / 1000));
  const ix = await methods('createPool')({
    poolId: Array.from(poolId),
    contestId: Array.from(createHash('sha256').update(`demo:${label}`).digest().subarray(0, 16)),
    creator: params.creator,
    entryAmount: bn(params.entryAmount),
    maxAmount: bn(1_000n * USDC),
    rakeBps: 1_000,
    creatorShareBps: params.creatorShareBps,
    maxEntriesPerWallet: 1,
    minPlayers: params.minPlayers,
    lockAt: bn(now + 3_600n),
    finalAt: bn(now + 2n * 86_400n),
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
  await send(`${label}: create_pool by the operator`, [ix], [feePayer, operator]);
  return pool;
}

async function enter(label: string, pool: PublicKey, player: Keypair, n: number) {
  const ix = await methods('enter')(0)
    .accountsStrict({
      config: CONFIG,
      pool,
      vault: vaultAddress(pool),
      entry: entryAddress(pool, player.publicKey, 0),
      previousEntry: null,
      playerToken: ata(player.publicKey, mint.publicKey),
      usdcMint: mint.publicKey,
      player: player.publicKey,
      feePayer: feePayer.publicKey,
      tokenProgram: TOKEN,
      systemProgram: SystemProgram.programId,
    } as never)
    .instruction();
  await send(
    `${label}: player ${n} enters (signs with the wallet, pays no SOL)`,
    [ix],
    [feePayer, player],
  );
}

async function closePool(label: string, pool: PublicKey) {
  const ix = await methods('close')()
    .accountsStrict({
      config: CONFIG,
      pool,
      vault: vaultAddress(pool),
      feeVault: feeVaultAddress(mint.publicKey),
      rentPayer: feePayer.publicKey,
      usdcMint: mint.publicKey,
      operator: operator.publicKey,
      tokenProgram: TOKEN,
    })
    .instruction();
  await send(`${label}: close the finished pool; the vault's rent goes back`, [ix], [operator]);
}

async function reclaimRentIx(pool: PublicKey, target: { entry?: PublicKey; claim?: PublicKey }) {
  const ix = await methods('reclaimRent')()
    .accountsStrict({
      pool,
      entry: target.entry ?? null,
      claimStatus: target.claim ?? null,
      rentPayer: feePayer.publicKey,
    } as never)
    .instruction();
  return ix;
}

async function settledLeague() {
  const label = 'League pool';
  const pool = await createPool(label, {
    creator: creator.publicKey,
    creatorShareBps: 3_000,
    entryAmount: 5n * USDC,
    minPlayers: 2,
  });
  for (const [i, player] of players.entries()) await enter(label, pool, player, i + 1);

  // The schedule moved forward: the operator locks before lock time, naming the entries the
  // root was built from. (In the app the root covers the players' signed brackets.)
  const entriesRoot = createHash('sha256')
    .update(`bracket-oracle demo entries ${pool.toBase58()}`)
    .digest();
  const lock = await methods('lock')(Array.from(entriesRoot), players.length, bn(20n * USDC))
    .accountsStrict({ config: CONFIG, pool, operator: operator.publicKey })
    .instruction();
  await send(`${label}: lock with the entries root (4 entries, $20)`, [lock], [operator]);

  // $20 in, 10% rake = $2: $0.60 to the league creator, $1.40 to the treasury; $18 to winners.
  const root = payoutsRoot([
    {
      pool: pool.toBase58(),
      wallet: players[0]!.publicKey.toBase58(),
      amount: (12n * USDC).toString(),
    },
    {
      pool: pool.toBase58(),
      wallet: players[1]!.publicKey.toBase58(),
      amount: (6n * USDC).toString(),
    },
  ]);
  const settle = await methods('settle')(hexBytes(root.root), bn(18n * USDC))
    .accountsStrict({
      config: CONFIG,
      pool,
      vault: vaultAddress(pool),
      feeVault: feeVaultAddress(mint.publicKey),
      usdcMint: mint.publicKey,
      settler: settler.publicKey,
      tokenProgram: TOKEN,
    })
    .instruction();
  await send(
    `${label}: settle by the settler — payouts root, $18 payouts + $2 rake = $20 entries`,
    [settle],
    [settler],
  );

  for (const [i, amount] of [12n * USDC, 6n * USDC].entries()) {
    const wallet = players[i]!.publicKey;
    const proof = payoutProof(root, wallet.toBase58()).proof;
    const ix = await methods('claim')(bn(amount), proof.map(hexBytes))
      .accountsStrict({
        config: CONFIG,
        pool,
        vault: vaultAddress(pool),
        claimStatus: claimAddress(pool, wallet),
        wallet,
        walletToken: ata(wallet, mint.publicKey),
        usdcMint: mint.publicKey,
        feePayer: feePayer.publicKey,
        tokenProgram: TOKEN,
        systemProgram: SystemProgram.programId,
      })
      .instruction();
    await send(
      `${label}: player ${i + 1} claims ${usdc(amount)} with a merkle proof`,
      [ix],
      [feePayer],
    );
  }

  const creatorPay = await methods('claimCreator')()
    .accountsStrict({
      config: CONFIG,
      pool,
      vault: vaultAddress(pool),
      creatorToken: ata(creator.publicKey, mint.publicKey),
      usdcMint: mint.publicKey,
      tokenProgram: TOKEN,
    })
    .instruction();
  await send(`${label}: claim_creator pays the league creator $0.60`, [creatorPay], [feePayer]);

  const withdraw = await methods('withdrawFees')(bn(1_400_000n))
    .accountsStrict({
      config: CONFIG,
      feeVault: feeVaultAddress(mint.publicKey),
      treasuryToken: ata(admin.publicKey, mint.publicKey),
      usdcMint: mint.publicKey,
      treasury: admin.publicKey,
      tokenProgram: TOKEN,
    })
    .instruction();
  await send(`${label}: withdraw_fees — the treasury takes its $1.40`, [withdraw], [admin]);

  // Entries are spent once the pool is settled; their rent goes back right away.
  const entryRent = await Promise.all(
    players.map((p) => reclaimRentIx(pool, { entry: entryAddress(pool, p.publicKey, 0) })),
  );
  await send(`${label}: reclaim_rent for the 4 entries`, entryRent, [feePayer]);

  await closePool(label, pool);
  const claimRent = await Promise.all(
    players.slice(0, 2).map((p) => reclaimRentIx(pool, { claim: claimAddress(pool, p.publicKey) })),
  );
  await send(`${label}: reclaim_rent for the 2 claim records`, claimRent, [feePayer]);

  return {
    pool,
    balances: {
      player1: await tokenBalance(ata(players[0]!.publicKey, mint.publicKey)),
      player2: await tokenBalance(ata(players[1]!.publicKey, mint.publicKey)),
      creator: await tokenBalance(ata(creator.publicKey, mint.publicKey)),
      treasury: await tokenBalance(ata(admin.publicKey, mint.publicKey)),
    },
  };
}

async function voidedPool() {
  const label = 'Short pool';
  const pool = await createPool(label, {
    creator: PublicKey.default,
    creatorShareBps: 0,
    entryAmount: 5n * USDC,
    minPlayers: 10,
  });
  for (const [i, player] of players.slice(2).entries()) await enter(label, pool, player, i + 3);

  const ix = await methods('void')()
    .accountsStrict({ config: CONFIG, pool, authority: settler.publicKey })
    .instruction();
  await send(`${label}: void by the settler — the pool can't be played fairly`, [ix], [settler]);

  for (const [i, player] of players.slice(2).entries()) {
    const refund = await methods('refund')()
      .accountsStrict({
        config: CONFIG,
        pool,
        vault: vaultAddress(pool),
        entry: entryAddress(pool, player.publicKey, 0),
        walletToken: ata(player.publicKey, mint.publicKey),
        rentPayer: feePayer.publicKey,
        usdcMint: mint.publicKey,
        tokenProgram: TOKEN,
      })
      .instruction();
    await send(`${label}: refund — player ${i + 3} gets the $5 entry back`, [refund], [feePayer]);
  }
  await closePool(label, pool);
  return { pool };
}

// --- Run ----------------------------------------------------------------------------------------

const started = new Date().toISOString();
console.log(`Program ${programId.toBase58()} on ${RPC}`);
await setUp();
const league = await settledLeague();
const short = await voidedPool();

const summary = {
  started,
  cluster: CLUSTER,
  program: programId.toBase58(),
  config: CONFIG.toBase58(),
  testUsdcMint: mint.publicKey.toBase58(),
  roles: {
    admin: admin.publicKey.toBase58(),
    settler: settler.publicKey.toBase58(),
    operator: operator.publicKey.toBase58(),
    feePayer: feePayer.publicKey.toBase58(),
  },
  leaguePool: league.pool.toBase58(),
  leagueBalancesAfter: Object.fromEntries(
    Object.entries(league.balances).map(([k, v]) => [k, usdc(v)]),
  ),
  voidedPool: short.pool.toBase58(),
  steps,
};
writeFileSync(OUT, `${JSON.stringify(summary, null, 2)}\n`);
console.log(`\n${steps.length} transactions; written to ${OUT}`);
