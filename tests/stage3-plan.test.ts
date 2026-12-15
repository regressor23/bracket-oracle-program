// The stage 3 devnet run's plan (stage 3, task 7): what the six scenarios do, checked without a
// network. The run itself goes through CI on a local validator and then on devnet.

import { entriesRoot, payoutsRoot } from '@bracket-oracle/engine';
import { Keypair } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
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
} from './stage3/plan.ts';
import { timeLockLeft } from './stage3/squads.ts';

const wallets = Array.from({ length: PLAYER_COUNT + 1 }, () =>
  Keypair.generate().publicKey.toBase58(),
);
const wallet = (n: number) => wallets[n]!;

describe('the six scenarios', () => {
  it('make at least 100 entries in at least five pools, as the specification asks', () => {
    expect(SCENARIOS.map((s) => s.number)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(totalEntries()).toBeGreaterThanOrEqual(100);
    expect(SCENARIOS.filter((s) => entriesOf(s).length > 0).length).toBeGreaterThanOrEqual(5);
  });

  it('stay inside the launch limits of the config', () => {
    for (const s of SCENARIOS) {
      expect(s.entryAmount).toBeLessThanOrEqual(25n * USDC);
      expect(s.maxAmount).toBeLessThanOrEqual(5_000n * USDC);
      expect(s.rakeBps).toBeLessThanOrEqual(1_000);
      expect(s.creatorShareBps).toBeLessThanOrEqual(3_000);
      expect(entriesOf(s).length * Number(s.entryAmount)).toBeLessThanOrEqual(Number(s.maxAmount));
      expect(Math.max(...s.entries)).toBeLessThanOrEqual(s.maxEntriesPerWallet);
      expect(s.entries.length).toBeLessThanOrEqual(PLAYER_COUNT);
    }
    // All pools open at once must fit the open-amount limit of $20,000.
    expect(SCENARIOS.reduce((sum, s) => sum + s.maxAmount, 0n)).toBeLessThanOrEqual(20_000n * USDC);
  });

  it('cover each path of the specification', () => {
    const flow = (n: number) => SCENARIOS.find((s) => s.number === n)!;
    expect(flow(1)).toMatchObject({ flow: 'settle-founder', entryAmount: 5n * USDC });
    // Scenario 2: a fourth bracket from one wallet, and one entry past the pool's limit.
    expect(flow(2).entries[0]).toBe(3);
    expect(flow(2).refused.map((r) => r.error)).toEqual(['TooManyEntries', 'PoolFull']);
    expect(entriesOf(flow(2)).length * Number(flow(2).entryAmount)).toBe(Number(flow(2).maxAmount));
    // Scenario 3: fewer players than the minimum.
    expect(flow(3).entries.length).toBeLessThan(flow(3).minPlayers);
    // Scenarios 4 and 5 have enough players: only the settler or the timeout voids them.
    expect(flow(4).entries.length).toBeGreaterThanOrEqual(flow(4).minPlayers);
    expect(flow(5).entries.length).toBeGreaterThanOrEqual(flow(5).minPlayers);
    // Scenario 6: a league with the creator's 30% of the rake.
    expect(flow(6)).toMatchObject({ flow: 'league', creatorShareBps: 3_000 });
  });
});

describe('money', () => {
  it('splits the rake as the program does, rounding both shares down', () => {
    expect(splitRake(200n * USDC, 1_000, 3_000)).toEqual({
      rake: 20n * USDC,
      creator: 6n * USDC,
      treasury: 14n * USDC,
    });
    expect(splitRake(3n, 1_000, 3_000)).toEqual({ rake: 0n, creator: 0n, treasury: 0n });
    expect(splitRake(55n, 1_000, 3_000)).toEqual({ rake: 5n, creator: 1n, treasury: 4n });
  });

  it('pays out exactly the entries minus the rake in every settled pool', () => {
    for (const s of SCENARIOS) {
      const total = s.entryAmount * BigInt(entriesOf(s).length);
      const { rake } = splitRake(total, s.rakeBps, s.creatorShareBps);
      const paid = payouts(s);
      expect(
        paid.reduce((sum, p) => sum + p.amount, 0n),
        `S${s.number}`,
      ).toBe(total - rake);
      // One leaf per wallet: the program pays a wallet once per pool.
      expect(new Set(paid.map((p) => p.player)).size).toBe(paid.length);
      expect(paid.every((p) => p.amount > 0n)).toBe(true);
    }
  });

  it('merges two winning brackets of one wallet into one payout', () => {
    // Scenario 2: player 1 holds the first three entries, so three of the four prizes.
    const paid = payouts(SCENARIOS[1]!);
    expect(paid.map((p) => p.player)).toEqual([1, 2]);
    expect(paid[0]!.amount).toBe(76_500_000n);
  });

  it('gives each player enough test USDC for every entry', () => {
    const needs = playerNeeds();
    expect(needs.get(1)).toBe(
      5n * USDC + 15n * USDC + 1n * USDC + 1n * USDC + 10n * USDC + 5n * USDC,
    );
    expect([...needs.keys()].every((n) => n >= 1 && n <= PLAYER_COUNT)).toBe(true);
  });
});

describe('roots and ids', () => {
  it('builds an entries root the engine and the verify CLI accept', () => {
    for (const s of SCENARIOS) {
      const leaves = entryLeaves('test', s, wallet);
      expect(leaves).toHaveLength(entriesOf(s).length);
      expect(new Set(leaves.map((l) => l.entry)).size).toBe(leaves.length);
      expect(entriesRoot(leaves).root).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('builds a payouts root from the planned payouts', () => {
    const pool = Keypair.generate().publicKey.toBase58();
    const root = payoutsRoot(
      payouts(SCENARIOS[5]!).map((p) => ({
        pool,
        wallet: wallet(p.player),
        amount: p.amount.toString(),
      })),
    );
    expect(root.total).toBe((180n * USDC).toString());
  });

  it('keeps pool ids stable for a tag and different between tags', () => {
    expect(Buffer.from(id16('a', 'x'))).toEqual(Buffer.from(id16('a', 'x')));
    expect(Buffer.from(id16('a', 'x'))).not.toEqual(Buffer.from(id16('b', 'x')));
    expect(id16('a', 'x')).toHaveLength(16);
  });
});

describe('the admin time lock', () => {
  it('counts from the approval by the cluster clock', () => {
    const approved = { index: 1n, state: 'approved' as const, approved: [], approvedAt: 1_000 };
    expect(timeLockLeft(approved, 300, 1_100)).toBe(200);
    expect(timeLockLeft(approved, 300, 1_400)).toBe(0);
    expect(timeLockLeft({ ...approved, state: 'active', approvedAt: null }, 300, 1_400)).toBe(300);
  });
});
