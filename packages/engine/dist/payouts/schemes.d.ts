/**
 * Payout schemes a league's creator chooses from (rules, «Виплати в приватних лігах», ADR 0017).
 * A league pays what the program leaves after its rake, like any paid pool; the creator's part
 * comes out of the rake, so it never changes a payout.
 *
 * Each scheme needs a number of players for its places to mean something. With fewer at lock the
 * league is voided and every entry goes back in full, so `poolPlaces` refuses to pay it.
 */
export declare const PAYOUT_SCHEMES: {
    /** The whole prize pool to first place. */
    readonly 'winner-takes-all': {
        readonly minEntries: 2;
    };
    /** 60%, 30% and 10% of the prize pool. */
    readonly 'top-3': {
        readonly minEntries: 3;
    };
    /** The public pool's curve: the best fifth, each at least 1.5 entries. */
    readonly 'top-20-percent': {
        readonly minEntries: 10;
    };
};
export type PayoutScheme = keyof typeof PAYOUT_SCHEMES;
/** The shares of `top-3`, in basis points of the prize pool. */
export declare const TOP_3_SHARES_BPS: readonly [6000, 3000, 1000];
export declare function isPayoutScheme(value: unknown): value is PayoutScheme;
/**
 * The amount of each paid place, first place first, under a scheme. Every amount is rounded down
 * to the cent and what the rounding leaves goes to first place, as in public pools, so the places
 * add up to the prize pool exactly.
 */
export declare function poolPlaces(scheme: PayoutScheme, entries: number, entryAmount: bigint, rakeBps: number): bigint[];
//# sourceMappingURL=schemes.d.ts.map