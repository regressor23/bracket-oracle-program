import { describe, expect, it } from 'vitest';
import { rankEntries } from '../scoring/rank.js';
import {
  CENT,
  PayoutError,
  poolPayouts,
  publicPoolPlaces,
  splitRake,
  type PlacedEntry,
} from './public-pool.js';

const USDC = 1_000_000n;
const usd = (dollars: string) => {
  const [whole, cents = '0'] = dollars.split('.');
  return BigInt(whole!) * USDC + BigInt(cents.padEnd(2, '0')) * CENT;
};
const sum = (xs: readonly bigint[]) => xs.reduce((a, b) => a + b, 0n);

describe('the payout curve of a public pool', () => {
  it('pays the example of the rules to the cent: a $5 pool of 100 entries', () => {
    const places = publicPoolPlaces(100, 5n * USDC, 1_000);
    expect(places).toHaveLength(20);
    expect(places[0]).toBe(usd('134.76'));
    expect(places[1]).toBe(usd('55.69'));
    expect(places[2]).toBe(usd('34.81'));
    expect(places[4]).toBe(usd('20.86'));
    expect(places[9]).toBe(usd('12.56'));
    expect(places[19]).toBe(usd('9.41'));
    // Payouts and the program's rake add up to the entries exactly.
    expect(sum(places) + splitRake(500n * USDC, 1_000).rake).toBe(500n * USDC);
  });

  it('pays the best fifth, each at least 1.5 entries, falling place by place', () => {
    for (const entries of [10, 13, 37, 100, 999, 1_000]) {
      for (const entry of [1n * USDC, 5n * USDC, 25n * USDC]) {
        const places = publicPoolPlaces(entries, entry, 1_000);
        const total = entry * BigInt(entries);
        expect(places).toHaveLength(Math.floor(entries / 5));
        expect(sum(places)).toBe(total - splitRake(total, 1_000).rake);
        for (let i = 0; i < places.length; i += 1) {
          expect(places[i]! >= (entry * 3n) / 2n).toBe(true);
          if (i > 0) expect(places[i]! <= places[i - 1]!).toBe(true);
          // Only first place carries what rounding leaves; the others are whole cents.
          if (i > 0) expect(places[i]! % CENT).toBe(0n);
        }
      }
    }
  });

  it('gives first place about 24–30% of the prize pool in pools of 100 to 1,000 entries', () => {
    for (const entries of [100, 250, 500, 1_000]) {
      const places = publicPoolPlaces(entries, 5n * USDC, 1_000);
      const share = Number(places[0]!) / Number(sum(places));
      // The rules round the share; 1,000 entries give 23.95%.
      expect(share).toBeGreaterThanOrEqual(0.235);
      expect(share).toBeLessThanOrEqual(0.3);
    }
  });

  it('refuses a pool with no paid place and an entry that is not whole cents', () => {
    expect(() => publicPoolPlaces(4, 5n * USDC, 1_000)).toThrow(PayoutError);
    expect(() => publicPoolPlaces(10, 5n * USDC + 1n, 1_000)).toThrow(/whole cents/);
    expect(() => publicPoolPlaces(10, 0n, 1_000)).toThrow(/whole cents/);
    expect(() => publicPoolPlaces(10.5, 5n * USDC, 1_000)).toThrow(/whole number/);
  });
});

describe('the rake, as the program splits it', () => {
  it('rounds the rake and the creator share down', () => {
    expect(splitRake(13_000_001n, 1_000)).toEqual({
      rake: 1_300_000n,
      creator: 0n,
      treasury: 1_300_000n,
    });
    expect(splitRake(200n * USDC, 1_000, 3_000)).toEqual({
      rake: 20n * USDC,
      creator: 6n * USDC,
      treasury: 14n * USDC,
    });
    expect(() => splitRake(1n, 10_001)).toThrow(/basis points/);
  });
});

const W = {
  a: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
  b: 'EigmdisgqPwCKSqdeLsvuWboEkNag7MTx4ekPH5gzGsX',
  c: 'GH7qFWQaNV6JKnmKhNHRPH7u3EQjUaTd9jJ5F2bZhTMc',
};
const entry = (id: string, wallet: string, from: number, to = from): PlacedEntry => ({
  id,
  wallet,
  place: { from, to },
});

describe('what each entry and each wallet is paid', () => {
  const places = [500n, 300n, 200n];

  it('pays places in order and adds a wallet’s entries into one amount', () => {
    const result = poolPayouts(
      [entry('e1', W.a, 1), entry('e2', W.b, 2), entry('e3', W.a, 3), entry('e4', W.c, 4)],
      places,
    );
    expect(result.entries.map((e) => e.amount)).toEqual([500n, 300n, 200n, 0n]);
    expect(result.wallets).toEqual([
      { wallet: W.a, amount: 700n },
      { wallet: W.b, amount: 300n },
    ]);
  });

  it('splits shared places equally, the leftover units to the tied entries in id order', () => {
    const result = poolPayouts(
      [entry('e1', W.a, 1), entry('z', W.b, 2, 3), entry('y', W.c, 2, 3)],
      [500n, 301n, 200n],
    );
    expect(Object.fromEntries(result.entries.map((e) => [e.id, e.amount]))).toEqual({
      e1: 500n,
      y: 251n,
      z: 250n,
    });
  });

  it('shares only the paid places when a tie runs past the last of them', () => {
    const result = poolPayouts(
      [entry('e1', W.a, 1), entry('e2', W.b, 2), entry('e3', W.c, 3, 4), entry('e4', W.a, 3, 4)],
      places,
    );
    expect(result.entries.map((e) => e.amount)).toEqual([500n, 300n, 100n, 100n]);
    expect(sum(result.wallets.map((w) => w.amount))).toBe(sum(places));
  });

  it('refuses places that do not fit the entries', () => {
    expect(() => poolPayouts([entry('e1', W.a, 1, 2)], places)).toThrow(/held by 1 entries/);
    expect(() =>
      poolPayouts([entry('e1', W.a, 1, 2), entry('e2', W.b, 1, 2), entry('e3', W.c, 2)], places),
    ).toThrow(/place 2 is held twice/);
    expect(() => poolPayouts([entry('e1', W.a, 1), entry('e2', W.b, 3)], places)).toThrow(
      /place 2 is held by no entry/,
    );
    expect(() => poolPayouts([entry('e1', W.a, 0)], places)).toThrow(/no valid place/);
  });

  it('pays the whole prize pool from a ranked pool, ties and all', () => {
    const wallets = [W.a, W.b, W.c];
    const ranked = rankEntries(
      Array.from({ length: 53 }, (_, i) => ({
        id: `entry-${String(i).padStart(2, '0')}`,
        points: (i * 7) % 11,
        tiebreak: i % 3 === 0 ? null : 20 + (i % 5),
      })),
      22,
    );
    const placed = ranked.map((r, i) => ({ id: r.id, wallet: wallets[i % 3]!, place: r.place }));
    const prizes = publicPoolPlaces(53, 5n * USDC, 1_000);
    const result = poolPayouts(placed, prizes);
    expect(sum(result.entries.map((e) => e.amount))).toBe(sum(prizes));
    expect(sum(result.wallets.map((w) => w.amount))).toBe(sum(prizes));
  });
});
