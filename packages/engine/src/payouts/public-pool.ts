/**
 * Payouts of a public paid pool (rules, «Виплати в публічних пулах», stage 4): the best fifth of
 * the entries are paid, each at least 1.5 entries, and the rest of the prize pool falls along
 * a curve with exponent 1.4. With N entries of E, prize pool P and K = ⌊N / 5⌋ places:
 *
 *   V_i = 1.5·E + (P − 1.5·E·K) · i^−1.4 / Σ_{j=1..K} j^−1.4
 *
 * Every amount is rounded down to the cent and what the rounding leaves goes to first place, so
 * the places add up to the prize pool exactly. P is what the program leaves after its rake
 * (`split_rake`: ⌊entries × rake_bps / 10,000⌋), so payouts + rake = entries, as `settle`
 * requires. Amounts are USDC base units (6 decimals).
 *
 * The curve is computed in IEEE 754 doubles and floored to the cent. The verify CLI runs this
 * same code, so anyone recomputing a pool gets the same amounts.
 */

export class PayoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PayoutError';
  }
}

/** USDC base units in one cent. */
export const CENT = 10_000n;
const BPS = 10_000n;

/** Rules of the public pool: the paid share of entries, the curve and the smallest payout. */
export const PUBLIC_POOL = {
  /** K = ⌊entries / 5⌋: the best 20% are paid. */
  paidShareDenominator: 5,
  curveExponent: 1.4,
  /** The smallest payout, in entries: 1.5 × the entry amount. */
  floorInEntries: { numerator: 3n, denominator: 2n },
} as const;

/** The program's rake split (`split_rake`): both shares rounded down. */
export function splitRake(
  totalEntered: bigint,
  rakeBps: number,
  creatorShareBps = 0,
): { rake: bigint; creator: bigint; treasury: bigint } {
  if (totalEntered < 0n) throw new PayoutError('the entries total cannot be negative');
  for (const [name, bps] of [
    ['rake', rakeBps],
    ['creator share', creatorShareBps],
  ] as const) {
    if (!Number.isInteger(bps) || bps < 0 || bps > 10_000) {
      throw new PayoutError(`the ${name} must be 0 to 10,000 basis points, not ${bps}`);
    }
  }
  const rake = (totalEntered * BigInt(rakeBps)) / BPS;
  const creator = (rake * BigInt(creatorShareBps)) / BPS;
  return { rake, creator, treasury: rake - creator };
}

/**
 * The amount of each paid place, first place first, of a public pool with `entries` entries of
 * `entryAmount` base units and the given rake. They add up to the prize pool exactly.
 */
export function publicPoolPlaces(entries: number, entryAmount: bigint, rakeBps: number): bigint[] {
  if (!Number.isInteger(entries) || entries < 0) {
    throw new PayoutError(`the number of entries must be a whole number, not ${entries}`);
  }
  if (entryAmount <= 0n || entryAmount % CENT !== 0n) {
    throw new PayoutError('the entry amount must be a positive number of whole cents');
  }
  const places = Math.floor(entries / PUBLIC_POOL.paidShareDenominator);
  if (places === 0) {
    throw new PayoutError(
      `a public pool pays its best fifth; ${entries} entries leave no paid place`,
    );
  }
  const total = entryAmount * BigInt(entries);
  const prizePool = total - splitRake(total, rakeBps).rake;
  const floor =
    (entryAmount * PUBLIC_POOL.floorInEntries.numerator) / PUBLIC_POOL.floorInEntries.denominator;
  const curvePool = prizePool - floor * BigInt(places);
  if (curvePool < 0n) {
    throw new PayoutError('the prize pool does not cover 1.5 entries for every paid place');
  }
  const weights = Array.from({ length: places }, (_, i) => (i + 1) ** -PUBLIC_POOL.curveExponent);
  const weightSum = weights.reduce((sum, w) => sum + w, 0);
  const amounts = weights.map((w) => {
    const exact = Number(floor) + (Number(curvePool) * w) / weightSum;
    return (BigInt(Math.floor(exact)) / CENT) * CENT;
  });
  const paid = amounts.reduce((sum, a) => sum + a, 0n);
  amounts[0] = amounts[0]! + (prizePool - paid);
  return amounts;
}

/** An entry of the pool and the places it holds (a shared place covers several). */
export interface PlacedEntry {
  id: string;
  /** The wallet that paid the entry, base58. */
  wallet: string;
  /** Places held, for example { from: 2, to: 3 } for two entries tied on second. */
  place: { from: number; to: number };
}

export interface EntryPayout {
  id: string;
  wallet: string;
  amount: bigint;
}

/**
 * What each entry and each wallet is paid. Entries sharing places split the sum of those places
 * equally; the base units the split leaves go one each to the tied entries in id order. A
 * wallet's paid entries add up to one amount, since the program pays a wallet once per pool.
 * Wallets are listed only with a positive amount.
 */
export function poolPayouts(
  entries: readonly PlacedEntry[],
  places: readonly bigint[],
): { entries: EntryPayout[]; wallets: { wallet: string; amount: bigint }[] } {
  const covered = new Set<number>();
  const groups = new Map<string, PlacedEntry[]>();
  for (const entry of entries) {
    const { from, to } = entry.place;
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from) {
      throw new PayoutError(`entry ${entry.id} holds no valid place`);
    }
    const key = `${from}-${to}`;
    const group = groups.get(key) ?? [];
    group.push(entry);
    groups.set(key, group);
  }
  const amounts = new Map<string, bigint>();
  for (const [key, group] of groups) {
    const { from, to } = group[0]!.place;
    if (group.length !== to - from + 1) {
      throw new PayoutError(`places ${key} are held by ${group.length} entries`);
    }
    for (let p = from; p <= to; p += 1) {
      if (covered.has(p)) throw new PayoutError(`place ${p} is held twice`);
      covered.add(p);
    }
    const sum = places.slice(from - 1, to).reduce((a, b) => a + b, 0n);
    const each = sum / BigInt(group.length);
    let left = sum - each * BigInt(group.length);
    const ordered = [...group].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const entry of ordered) {
      amounts.set(entry.id, each + (left > 0n ? 1n : 0n));
      if (left > 0n) left -= 1n;
    }
  }
  for (let p = 1; p <= Math.min(places.length, entries.length); p += 1) {
    if (!covered.has(p)) throw new PayoutError(`paid place ${p} is held by no entry`);
  }
  const perEntry = entries.map((e) => ({ id: e.id, wallet: e.wallet, amount: amounts.get(e.id)! }));
  const byWallet = new Map<string, bigint>();
  for (const e of perEntry) byWallet.set(e.wallet, (byWallet.get(e.wallet) ?? 0n) + e.amount);
  const wallets = [...byWallet]
    .filter(([, amount]) => amount > 0n)
    .map(([wallet, amount]) => ({ wallet, amount }));
  return { entries: perEntry, wallets };
}
