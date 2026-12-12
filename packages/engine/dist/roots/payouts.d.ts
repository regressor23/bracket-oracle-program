import { z } from 'zod';
import { type MerkleTree } from './merkle.js';
/**
 * The payouts root (stage 3): after a round, one leaf per winning wallet of a pool with the
 * amount it may claim. The settler multisig records the root in the pool; the program pays each
 * wallet once, against a proof checked with the same tree rules as the entries root.
 *
 * A leaf is fixed bytes, so the program can rebuild it without JSON:
 *
 *   "bracket-oracle:payout:v1" (UTF-8) || pool (32 bytes) || wallet (32 bytes) || amount (u64 LE)
 *
 * hashed as a merkle leaf: SHA-256(0x00 || bytes). Leaves are sorted by wallet bytes, ascending;
 * a wallet appears once and every amount is positive. Amounts are USDC base units (6 decimals),
 * written as decimal strings so they survive JSON.
 */
export declare const PAYOUT_LEAF_DOMAIN = "bracket-oracle:payout:v1";
export declare const payoutLeafSchema: z.ZodObject<{
    pool: z.ZodString;
    wallet: z.ZodString;
    amount: z.ZodString;
}, z.core.$strict>;
export type PayoutLeaf = z.infer<typeof payoutLeafSchema>;
/** The exact bytes of a payout leaf. */
export declare function payoutLeafBytes(leaf: PayoutLeaf): Uint8Array;
export declare function payoutLeafHash(leaf: PayoutLeaf): string;
export interface PayoutsRoot {
    root: string;
    /** Sum of all amounts, as a decimal string. */
    total: string;
    /** The leaves in tree order, with their hashes. */
    leaves: {
        leaf: PayoutLeaf;
        hash: string;
    }[];
    tree: MerkleTree;
}
/** The payouts root of one pool. Every leaf is checked, all name the same pool, a wallet once. */
export declare function payoutsRoot(input: readonly unknown[]): PayoutsRoot;
export interface PayoutProof {
    root: string;
    leaf: PayoutLeaf;
    hash: string;
    /** Sibling hashes from the leaf up to the root: the `proof` argument of `claim`. */
    proof: string[];
}
/** The proof that a wallet may claim its amount from the pool. */
export declare function payoutProof(root: PayoutsRoot, wallet: string): PayoutProof;
//# sourceMappingURL=payouts.d.ts.map