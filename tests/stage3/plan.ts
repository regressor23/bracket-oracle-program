// What the stage 3 devnet run does, as data (stage 3, task 7). Pure: no network, no keys.
//
// Six scenarios from the stage 3 specification, at least 100 entries in at least five pools:
//   1. a $5 public pool: lock, settle through the settler multisig with the founder's signature,
//      claims, close;
//   2. three brackets from one wallet and a fourth refused; the pool filled to its limit and one
//      more entry refused; settled through the settler multisig;
//   3. fewer than 10 players: the lock at lock time voids the pool, everyone is refunded;
//   4. a pool voided through the settler multisig after its lock, everyone refunded;
//   5. no entries root 30 minutes after lock time: a player voids the pool and is refunded;
//   6. a league: the creator's 30% of the rake through claim_creator, and the rake withdrawn by
//      the treasury through the admin multisig after its time lock.

import { createHash } from 'node:crypto';

export const USDC = 1_000_000n;
export const BPS = 10_000n;

export type Flow =
  'settle-founder' | 'settle-multisig' | 'too-few' | 'void-multisig' | 'root-timeout' | 'league';

export interface ScenarioPlan {
  /** 1 to 6, as numbered in the specification. */
  number: number;
  key: string;
  title: string;
  flow: Flow;
  entryAmount: bigint;
  maxAmount: bigint;
  maxEntriesPerWallet: number;
  minPlayers: number;
  rakeBps: number;
  /** Share of the rake for the league's creator; only the league has a creator. */
  creatorShareBps: number;
  /** Entries each player makes, in order: [3, 3, 2] is three players with 3, 3 and 2. */
  entries: number[];
  /** Seconds from the pool's creation to its lock time. */
  lockInSeconds: number;
  /** Entries the program must refuse, with the error it answers. */
  refused: { player: number; index: number; error: string }[];
}

/** Players are numbered from 1; every scenario draws from the same set of test wallets. */
export const PLAYER_COUNT = 25;

const repeat = (count: number, times: number) => Array.from({ length: times }, () => count);

export const SCENARIOS: readonly ScenarioPlan[] = [
  {
    number: 1,
    key: 'public-5',
    title: '$5 public pool, settled with the founder’s signature',
    flow: 'settle-founder',
    entryAmount: 5n * USDC,
    maxAmount: 1_000n * USDC,
    maxEntriesPerWallet: 3,
    minPlayers: 10,
    rakeBps: 1_000,
    creatorShareBps: 0,
    entries: repeat(1, 20),
    lockInSeconds: 3_600,
    refused: [],
  },
  {
    number: 2,
    key: 'three-brackets',
    title: 'Three brackets from one wallet, a pool filled to its limit',
    flow: 'settle-multisig',
    entryAmount: 5n * USDC,
    // 20 entries of $5: the 21st does not fit.
    maxAmount: 100n * USDC,
    maxEntriesPerWallet: 3,
    minPlayers: 2,
    rakeBps: 1_000,
    creatorShareBps: 0,
    entries: [3, 3, 3, 3, 3, 3, 2],
    lockInSeconds: 3_600,
    refused: [
      { player: 1, index: 3, error: 'TooManyEntries' },
      { player: 8, index: 0, error: 'PoolFull' },
    ],
  },
  {
    number: 3,
    key: 'too-few',
    title: 'Nine players where ten are needed: voided at lock, refunded',
    flow: 'too-few',
    entryAmount: 5n * USDC,
    maxAmount: 1_000n * USDC,
    maxEntriesPerWallet: 3,
    minPlayers: 10,
    rakeBps: 1_000,
    creatorShareBps: 0,
    entries: repeat(1, 9),
    lockInSeconds: 300,
    refused: [],
  },
  {
    number: 4,
    key: 'void-after-lock',
    title: 'Voided through the settler multisig after the lock, refunded',
    flow: 'void-multisig',
    entryAmount: 1n * USDC,
    maxAmount: 1_000n * USDC,
    maxEntriesPerWallet: 3,
    minPlayers: 10,
    rakeBps: 1_000,
    creatorShareBps: 0,
    entries: repeat(1, 25),
    lockInSeconds: 3_600,
    refused: [],
  },
  {
    number: 5,
    key: 'root-timeout',
    title: 'No entries root 30 minutes after lock time: a player voids, refunded',
    flow: 'root-timeout',
    entryAmount: 1n * USDC,
    maxAmount: 1_000n * USDC,
    maxEntriesPerWallet: 3,
    minPlayers: 10,
    rakeBps: 1_000,
    creatorShareBps: 0,
    entries: repeat(1, 12),
    lockInSeconds: 300,
    refused: [],
  },
  {
    number: 6,
    key: 'league',
    title: 'League: 30% of the rake to its creator, the rake withdrawn by the treasury',
    flow: 'league',
    entryAmount: 10n * USDC,
    maxAmount: 1_000n * USDC,
    maxEntriesPerWallet: 1,
    minPlayers: 2,
    rakeBps: 1_000,
    creatorShareBps: 3_000,
    entries: repeat(1, 20),
    lockInSeconds: 3_600,
    refused: [],
  },
];

/** Every entry of a scenario: which player makes it and its number for that player. */
export function entriesOf(plan: ScenarioPlan): { player: number; index: number }[] {
  return plan.entries.flatMap((count, i) =>
    Array.from({ length: count }, (_, index) => ({ player: i + 1, index })),
  );
}

export const totalEntries = (plans: readonly ScenarioPlan[] = SCENARIOS) =>
  plans.reduce((sum, plan) => sum + entriesOf(plan).length, 0);

/** The program's rake split (`split_rake`): both shares rounded down. */
export function splitRake(totalEntered: bigint, rakeBps: number, creatorShareBps: number) {
  const rake = (totalEntered * BigInt(rakeBps)) / BPS;
  const creator = (rake * BigInt(creatorShareBps)) / BPS;
  return { rake, creator, treasury: rake - creator };
}

/** How the payouts of a settled pool are shared: the best fifth of entries, as in the rules. */
const PRIZE_WEIGHTS = [40n, 25n, 20n, 15n];

/**
 * The payout of each winning wallet in a settled pool. The test run has no brackets to score, so
 * the first entries win, weighted 40/25/20/15 (rules: the best 20% are paid). A wallet with two
 * winning entries gets one leaf with both amounts, since the program pays a wallet once per pool.
 * The amounts add up to exactly what the program expects: entries minus the rake.
 */
export function payouts(plan: ScenarioPlan): { player: number; amount: bigint }[] {
  const entries = entriesOf(plan);
  const total = plan.entryAmount * BigInt(entries.length);
  const { rake } = splitRake(total, plan.rakeBps, plan.creatorShareBps);
  const pot = total - rake;
  const winners = entries.slice(0, PRIZE_WEIGHTS.length);
  const weight = PRIZE_WEIGHTS.slice(0, winners.length).reduce((a, b) => a + b, 0n);
  const amounts = winners.map((_, i) => (pot * PRIZE_WEIGHTS[i]!) / weight);
  amounts[0]! += pot - amounts.reduce((a, b) => a + b, 0n);
  const byPlayer = new Map<number, bigint>();
  winners.forEach((w, i) => byPlayer.set(w.player, (byPlayer.get(w.player) ?? 0n) + amounts[i]!));
  return [...byPlayer].map(([player, amount]) => ({ player, amount }));
}

/** A 16-byte id from a label, the same on every run with the same tag. */
export function id16(tag: string, label: string): Uint8Array {
  return createHash('sha256')
    .update(`bracket-oracle-stage3:${tag}:${label}`)
    .digest()
    .subarray(0, 16);
}

/**
 * The leaves of a pool's entries root, in the engine's shape (`entriesRoot`): one per entry,
 * with a stand-in prediction hash, since the test run has no brackets.
 */
export function entryLeaves(
  tag: string,
  plan: ScenarioPlan,
  wallet: (player: number) => string,
): { contest: string; entry: string; wallet: string; revision: number; prediction: string }[] {
  const contest = `stage3-${tag}-${plan.key}`;
  return entriesOf(plan).map(({ player, index }) => ({
    contest,
    entry: `${plan.key}-p${String(player).padStart(2, '0')}-e${index}`,
    wallet: wallet(player),
    revision: 1,
    prediction: createHash('sha256')
      .update(`bracket-oracle-stage3:${tag}:${plan.key}:${player}:${index}`)
      .digest('hex'),
  }));
}

/** The USDC each player needs for every entry the run makes, refused ones aside. */
export function playerNeeds(plans: readonly ScenarioPlan[] = SCENARIOS): Map<number, bigint> {
  const needs = new Map<number, bigint>();
  for (const plan of plans) {
    for (const { player } of entriesOf(plan)) {
      needs.set(player, (needs.get(player) ?? 0n) + plan.entryAmount);
    }
  }
  return needs;
}
