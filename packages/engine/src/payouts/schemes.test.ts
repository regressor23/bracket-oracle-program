import { describe, expect, it } from 'vitest';
import { rankEntries } from '../scoring/rank.js';
import { CENT, PayoutError, poolPayouts, publicPoolPlaces, splitRake } from './public-pool.js';
import { PAYOUT_SCHEMES, isPayoutScheme, poolPlaces, type PayoutScheme } from './schemes.js';

const USDC = 1_000_000n;
const RAKE_BPS = 1_000;
const CREATOR_BPS = 3_000;
const MAX_PLACES = 500;
const SCHEMES = Object.keys(PAYOUT_SCHEMES) as PayoutScheme[];
/** Every fee a league can have, and three odd ones whose shares do not end on a whole cent. */
const FEES = [
  ...Array.from({ length: 25 }, (_, i) => BigInt(i + 1) * USDC),
  370_000n,
  1_110_000n,
  3_330_000n,
];
const sum = (xs: readonly bigint[]) => xs.reduce((a, b) => a + b, 0n);
const usd = (dollars: number) => BigInt(Math.round(dollars * 100)) * CENT;

describe('payout schemes of a league', () => {
  it('pay the example of ADR 0017: 20 players at $5, 60/30/10, $3 to the creator', () => {
    expect(poolPlaces('top-3', 20, 5n * USDC, RAKE_BPS)).toEqual([usd(54), usd(27), usd(9)]);
    expect(splitRake(100n * USDC, RAKE_BPS, CREATOR_BPS)).toEqual({
      rake: usd(10),
      creator: usd(3),
      treasury: usd(7),
    });
  });

  it('winner takes all pays one place, the best 20% pays the public curve', () => {
    expect(poolPlaces('winner-takes-all', 2, 25n * USDC, RAKE_BPS)).toEqual([usd(45)]);
    expect(poolPlaces('top-20-percent', 100, 5n * USDC, RAKE_BPS)).toEqual(
      publicPoolPlaces(100, 5n * USDC, RAKE_BPS),
    );
  });

  it('gives first place what rounding to the cent leaves', () => {
    // Three entries of $0.37: $1.11 in, a rake of $0.111 and a prize pool of $0.999.
    expect(poolPlaces('top-3', 3, 370_000n, RAKE_BPS)).toEqual([619_000n, 290_000n, 90_000n]);
  });

  it.each(SCHEMES)(
    '%s: payouts and the rake equal the entries, for every fee and size up to 500',
    (scheme) => {
      for (const fee of FEES) {
        for (let n = PAYOUT_SCHEMES[scheme].minEntries; n <= MAX_PLACES; n += 1) {
          const total = fee * BigInt(n);
          const { rake, creator, treasury } = splitRake(total, RAKE_BPS, CREATOR_BPS);
          const places = poolPlaces(scheme, n, fee, RAKE_BPS);
          const ok =
            sum(places) + creator + treasury === total &&
            creator + treasury === rake &&
            places.length <= n &&
            places.every((p, i) => p > 0n && (i === 0 || (p % CENT === 0n && p <= places[i - 1]!)));
          // One assertion per pool would be 41,000 of them; name the pool that fails instead.
          if (!ok) throw new Error(`${scheme}, ${n} entries of ${fee}: ${places.join(', ')}`);
        }
      }
    },
  );

  it.each(SCHEMES)('%s: ties split the places they cover and nothing is lost', (scheme) => {
    const wallet = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
    for (const n of [10, 11, 20, 47]) {
      const ranked = rankEntries(
        Array.from({ length: n }, (_, i) => ({
          id: `e${String(i).padStart(3, '0')}`,
          points: Math.floor(i / 4) * 5,
          tiebreak: null,
        })),
        null,
      );
      const places = poolPlaces(scheme, n, 5n * USDC, RAKE_BPS);
      const paid = poolPayouts(
        ranked.map((r) => ({ id: r.id, wallet, place: r.place })),
        places,
      );
      expect(sum(paid.entries.map((e) => e.amount))).toBe(sum(places));
      const leaders = ranked.filter((r) => r.place.from === 1);
      const shared = sum(places.slice(0, leaders.length));
      const amounts = leaders.map((r) => paid.entries.find((e) => e.id === r.id)!.amount);
      expect(sum(amounts)).toBe(shared);
      for (const a of amounts) expect(a - shared / BigInt(leaders.length) <= 1n).toBe(true);
    }
  });

  it('refuses a league short of its players, and what is not a scheme', () => {
    expect(() => poolPlaces('winner-takes-all', 1, 5n * USDC, RAKE_BPS)).toThrow(
      /at least 2 entries, not 1/,
    );
    expect(() => poolPlaces('top-3', 2, 5n * USDC, RAKE_BPS)).toThrow(/at least 3 entries/);
    expect(() => poolPlaces('top-20-percent', 9, 5n * USDC, RAKE_BPS)).toThrow(
      /at least 10 entries/,
    );
    expect(() => poolPlaces('top-3', 3.5, 5n * USDC, RAKE_BPS)).toThrow(/whole number/);
    expect(() => poolPlaces('top-3', 3, 5n * USDC + 1n, RAKE_BPS)).toThrow(/whole cents/);
    expect(() => poolPlaces('top-5' as PayoutScheme, 9, USDC, RAKE_BPS)).toThrow(PayoutError);
    expect(isPayoutScheme('top-3')).toBe(true);
    expect(isPayoutScheme('toString')).toBe(false);
    expect(isPayoutScheme(3)).toBe(false);
  });
});
