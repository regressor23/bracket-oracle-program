import { CENT, PayoutError, publicPoolPlaces, splitRake } from './public-pool.js';

/**
 * Payout schemes a league's creator chooses from (rules, «Виплати в приватних лігах», ADR 0017).
 * A league pays what the program leaves after its rake, like any paid pool; the creator's part
 * comes out of the rake, so it never changes a payout.
 *
 * Each scheme needs a number of players for its places to mean something. With fewer at lock the
 * league is voided and every entry goes back in full, so `poolPlaces` refuses to pay it.
 */
export const PAYOUT_SCHEMES = {
  /** The whole prize pool to first place. */
  'winner-takes-all': { minEntries: 2 },
  /** 60%, 30% and 10% of the prize pool. */
  'top-3': { minEntries: 3 },
  /** The public pool's curve: the best fifth, each at least 1.5 entries. */
  'top-20-percent': { minEntries: 10 },
} as const;

export type PayoutScheme = keyof typeof PAYOUT_SCHEMES;

/** The shares of `top-3`, in basis points of the prize pool. */
export const TOP_3_SHARES_BPS = [6_000, 3_000, 1_000] as const;

export function isPayoutScheme(value: unknown): value is PayoutScheme {
  return typeof value === 'string' && Object.hasOwn(PAYOUT_SCHEMES, value);
}

/**
 * The amount of each paid place, first place first, under a scheme. Every amount is rounded down
 * to the cent and what the rounding leaves goes to first place, as in public pools, so the places
 * add up to the prize pool exactly.
 */
export function poolPlaces(
  scheme: PayoutScheme,
  entries: number,
  entryAmount: bigint,
  rakeBps: number,
): bigint[] {
  if (!isPayoutScheme(scheme)) throw new PayoutError(`unknown payout scheme "${String(scheme)}"`);
  if (!Number.isInteger(entries) || entries < 0) {
    throw new PayoutError(`the number of entries must be a whole number, not ${entries}`);
  }
  const { minEntries } = PAYOUT_SCHEMES[scheme];
  if (entries < minEntries) {
    throw new PayoutError(`${scheme} needs at least ${minEntries} entries, not ${entries}`);
  }
  if (scheme === 'top-20-percent') return publicPoolPlaces(entries, entryAmount, rakeBps);

  if (entryAmount <= 0n || entryAmount % CENT !== 0n) {
    throw new PayoutError('the entry amount must be a positive number of whole cents');
  }
  const total = entryAmount * BigInt(entries);
  const prizePool = total - splitRake(total, rakeBps).rake;
  if (scheme === 'winner-takes-all') return [prizePool];

  const amounts = TOP_3_SHARES_BPS.map(
    (bps) => ((prizePool * BigInt(bps)) / 10_000n / CENT) * CENT,
  );
  const paid = amounts.reduce((sum, a) => sum + a, 0n);
  amounts[0] = amounts[0]! + (prizePool - paid);
  return amounts;
}
