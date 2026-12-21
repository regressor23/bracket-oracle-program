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
export declare class PayoutError extends Error {
    constructor(message: string);
}
/** USDC base units in one cent. */
export declare const CENT = 10000n;
/** Rules of the public pool: the paid share of entries, the curve and the smallest payout. */
export declare const PUBLIC_POOL: {
    /** K = ⌊entries / 5⌋: the best 20% are paid. */
    readonly paidShareDenominator: 5;
    readonly curveExponent: 1.4;
    /** The smallest payout, in entries: 1.5 × the entry amount. */
    readonly floorInEntries: {
        readonly numerator: 3n;
        readonly denominator: 2n;
    };
};
/** The program's rake split (`split_rake`): both shares rounded down. */
export declare function splitRake(totalEntered: bigint, rakeBps: number, creatorShareBps?: number): {
    rake: bigint;
    creator: bigint;
    treasury: bigint;
};
/**
 * The amount of each paid place, first place first, of a public pool with `entries` entries of
 * `entryAmount` base units and the given rake. They add up to the prize pool exactly.
 */
export declare function publicPoolPlaces(entries: number, entryAmount: bigint, rakeBps: number): bigint[];
/** An entry of the pool and the places it holds (a shared place covers several). */
export interface PlacedEntry {
    id: string;
    /** The wallet that paid the entry, base58. */
    wallet: string;
    /** Places held, for example { from: 2, to: 3 } for two entries tied on second. */
    place: {
        from: number;
        to: number;
    };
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
export declare function poolPayouts(entries: readonly PlacedEntry[], places: readonly bigint[]): {
    entries: EntryPayout[];
    wallets: {
        wallet: string;
        amount: bigint;
    }[];
};
//# sourceMappingURL=public-pool.d.ts.map