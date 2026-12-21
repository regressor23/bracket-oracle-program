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
const read = async (path: string) => {
  const content = files[path];
  if (content === undefined) throw new Error('ENOENT');
  return content;
};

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
