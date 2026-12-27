import { payoutsRoot } from '@bracket-oracle/engine';
import { describe, expect, it } from 'vitest';
import { run } from './run.js';

const POOL = '8RDMewh6hyF8dhHxsKDZZrhjnqkymtxLyHnHZaADciLv';
const A = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const B = 'EigmdisgqPwCKSqdeLsvuWboEkNag7MTx4ekPH5gzGsX';
const C = 'GH7qFWQaNV6JKnmKhNHRPH7u3EQjUaTd9jJ5F2bZhTMc';

// Ten $5 entries: a $45 prize pool and two paid places. A leads; B and C tie on points for
// second, and C's tie-break is closer to the 22 maps played.
const entries = [
  { id: 'e0', wallet: A, points: 900, tiebreak: 20 },
  { id: 'e1', wallet: B, points: 800, tiebreak: 30 },
  { id: 'e2', wallet: C, points: 800, tiebreak: 23 },
  ...Array.from({ length: 7 }, (_, i) => ({
    id: `e${i + 3}`,
    wallet: A,
    points: 100 + i,
    tiebreak: null,
  })),
];
const pool = { entryAmount: '5000000', rakeBps: 1000, actualMaps: 22, entries, pool: POOL };
const expectedRoot = payoutsRoot([
  { pool: POOL, wallet: A, amount: '29260000' },
  { pool: POOL, wallet: C, amount: '15740000' },
]).root;

const files: Record<string, string> = {
  'pool.json': JSON.stringify({ ...pool, root: expectedRoot }),
  'pool-wrong.json': JSON.stringify({ ...pool, root: '0'.repeat(64) }),
  'pool-tied.json': JSON.stringify({ ...pool, actualMaps: null }),
  'pool-small.json': JSON.stringify({ ...pool, entries: entries.slice(0, 4) }),
  // B's bracket has no points and no tie-break; eight entries were paid past the site, with no
  // bracket at all (ADR 0016 addendum). They rank after B, so B alone takes second place.
  'pool-unbound.json': JSON.stringify({
    ...pool,
    entries: [
      { id: 'e0', wallet: A, points: 900, tiebreak: 20 },
      { id: 'e1', wallet: B, points: 0, tiebreak: null },
      ...Array.from({ length: 8 }, (_, i) => ({
        id: `u${i}`,
        wallet: C,
        points: 0,
        tiebreak: null,
        unbound: true,
      })),
    ],
  }),
};

// A league of 20 at $5 with 60/30/10 and 30% of the rake to its creator (ADR 0017): A leads,
// B and C tie on second even after the tie-break, so they share $27 and $9.
const D = 'DwXGxth8bn4W4DoPpaHRuDmbd1zKDd474yqz2RpKfS41';
const league = {
  entryAmount: '5000000',
  rakeBps: 1000,
  creatorShareBps: 3000,
  scheme: 'top-3',
  actualMaps: 22,
  pool: POOL,
  entries: [
    { id: 'l0', wallet: A, points: 900, tiebreak: 22 },
    { id: 'l1', wallet: B, points: 700, tiebreak: 21 },
    { id: 'l2', wallet: C, points: 700, tiebreak: 23 },
    ...Array.from({ length: 17 }, (_, i) => ({
      id: `l${i + 3}`,
      wallet: D,
      points: 600 - i * 10,
      tiebreak: 22,
    })),
  ],
};
const leagueRoot = payoutsRoot([
  { pool: POOL, wallet: A, amount: '54000000' },
  { pool: POOL, wallet: B, amount: '18000000' },
  { pool: POOL, wallet: C, amount: '18000000' },
]).root;
files['league.json'] = JSON.stringify({ ...league, root: leagueRoot });
files['league-winner.json'] = JSON.stringify({ ...league, scheme: 'winner-takes-all' });
files['league-short.json'] = JSON.stringify({ ...league, entries: league.entries.slice(0, 2) });
files['league-unknown.json'] = JSON.stringify({ ...league, scheme: 'top-5' });
files['league-share.json'] = JSON.stringify({ ...league, creatorShareBps: '30%' });

const read = async (path: string) => {
  const content = files[path];
  if (content === undefined) throw new Error('ENOENT');
  return content;
};

describe('verify pool-payouts for a league', () => {
  it("reproduces the payouts root and the creator's part of the rake", async () => {
    const result = await run(['pool-payouts', 'league.json'], read);
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    expect(result.stdout.split('\n')).toEqual([
      '20 entries of 5000000, 100000000 in total',
      'rake 10000000, prize pool 90000000, 3 paid places',
      'scheme top-3',
      "creator's part of the rake 3000000, treasury 7000000",
      `  ${A} 54000000`,
      `  ${B} 18000000`,
      `  ${C} 18000000`,
      `payouts root ${leagueRoot}`,
      'matches the published root',
    ]);
  });

  it('pays the winner alone under winner-takes-all', async () => {
    const result = await run(['pool-payouts', 'league-winner.json'], read);
    expect(result.code).toBe(0);
    expect(result.stdout.split('\n').slice(1, 5)).toEqual([
      'rake 10000000, prize pool 90000000, 1 paid place',
      'scheme winner-takes-all',
      "creator's part of the rake 3000000, treasury 7000000",
      `  ${A} 90000000`,
    ]);
  });

  it('refuses a league short of players, an unknown scheme and a share that is not a number', async () => {
    for (const [file, message] of [
      ['league-short.json', /top-3 needs at least 3 entries, not 2/],
      ['league-unknown.json', /winner-takes-all, top-3, top-20-percent/],
      ['league-share.json', /"creatorShareBps" as a number/],
    ] as const) {
      const result = await run(['pool-payouts', file], read);
      expect(result.code).toBe(1);
      expect(result.stderr).toMatch(message);
    }
  });
});

describe('verify pool-payouts', () => {
  it('ranks the entries, pays the places of the curve and prints the payouts root', async () => {
    const result = await run(['pool-payouts', 'pool.json'], read);
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    expect(result.stdout.split('\n')).toEqual([
      '10 entries of 5000000, 50000000 in total',
      'rake 5000000, prize pool 45000000, 2 paid places',
      `  ${A} 29260000`,
      `  ${C} 15740000`,
      `payouts root ${expectedRoot}`,
      'matches the published root',
    ]);
  });

  it('splits second place while the tie-break is not known', async () => {
    const result = await run(['pool-payouts', 'pool-tied.json'], read);
    expect(result.stdout.split('\n').slice(2, 5)).toEqual([
      `  ${A} 29260000`,
      `  ${B} 7870000`,
      `  ${C} 7870000`,
    ]);
  });

  it('ranks entries without a bracket after every bracket', async () => {
    const result = await run(['pool-payouts', 'pool-unbound.json'], read);
    expect(result.code).toBe(0);
    const root = payoutsRoot([
      { pool: POOL, wallet: A, amount: '29260000' },
      { pool: POOL, wallet: B, amount: '15740000' },
    ]).root;
    expect(result.stdout.split('\n').slice(2)).toEqual([
      `  ${A} 29260000`,
      `  ${B} 15740000`,
      `payouts root ${root}`,
    ]);
  });

  it('fails on a different published root and on a pool with no paid place', async () => {
    const wrong = await run(['pool-payouts', 'pool-wrong.json'], read);
    expect(wrong.code).toBe(1);
    expect(wrong.stderr).toBe(`does not match the published root ${'0'.repeat(64)}`);
    const small = await run(['pool-payouts', 'pool-small.json'], read);
    expect(small.code).toBe(1);
    expect(small.stderr).toMatch(/4 entries leave no paid place/);
  });
});
