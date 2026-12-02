import { base58 } from '@scure/base';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { z } from 'zod';
import { leafHash, merkleProof, merkleTree, MerkleError, type MerkleTree } from './merkle.js';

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

export const PAYOUT_LEAF_DOMAIN = 'bracket-oracle:payout:v1';
const DOMAIN_BYTES = utf8ToBytes(PAYOUT_LEAF_DOMAIN);
const U64_MAX = (1n << 64n) - 1n;

const address = z
  .string()
  .regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, 'a base58 Solana address')
  .refine((value) => {
    try {
      return base58.decode(value).length === 32;
    } catch {
      return false;
    }
  }, 'a base58 Solana address of 32 bytes');

export const payoutLeafSchema = z.strictObject({
  /** The pool account address, base58. */
  pool: address,
  /** The wallet that may claim, base58. */
  wallet: address,
  /** USDC base units as a decimal string: positive, at most u64. */
  amount: z
    .string()
    .regex(/^[1-9][0-9]*$/, 'a positive integer without leading zeros')
    .refine((value) => BigInt(value) <= U64_MAX, 'at most 2^64 - 1'),
});
export type PayoutLeaf = z.infer<typeof payoutLeafSchema>;

/** The exact bytes of a payout leaf. */
export function payoutLeafBytes(leaf: PayoutLeaf): Uint8Array {
  const parsed = payoutLeafSchema.parse(leaf);
  const bytes = new Uint8Array(DOMAIN_BYTES.length + 32 + 32 + 8);
  bytes.set(DOMAIN_BYTES, 0);
  bytes.set(base58.decode(parsed.pool), DOMAIN_BYTES.length);
  bytes.set(base58.decode(parsed.wallet), DOMAIN_BYTES.length + 32);
  new DataView(bytes.buffer).setBigUint64(DOMAIN_BYTES.length + 64, BigInt(parsed.amount), true);
  return bytes;
}

export function payoutLeafHash(leaf: PayoutLeaf): string {
  return leafHash(payoutLeafBytes(leaf));
}

export interface PayoutsRoot {
  root: string;
  /** Sum of all amounts, as a decimal string. */
  total: string;
  /** The leaves in tree order, with their hashes. */
  leaves: { leaf: PayoutLeaf; hash: string }[];
  tree: MerkleTree;
}

const walletKey = (leaf: PayoutLeaf) => bytesToHex(base58.decode(leaf.wallet));

/** The payouts root of one pool. Every leaf is checked, all name the same pool, a wallet once. */
export function payoutsRoot(input: readonly unknown[]): PayoutsRoot {
  if (input.length === 0) throw new MerkleError('a payouts root needs at least one leaf');
  const leaves = input.map((raw, i) => {
    const parsed = payoutLeafSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      throw new MerkleError(`leaf ${i}: ${issue.path.join('.') || '<root>'}: ${issue.message}`);
    }
    return parsed.data;
  });
  const pools = new Set(leaves.map((l) => l.pool));
  if (pools.size > 1)
    throw new MerkleError(`leaves of ${pools.size} pools; a root covers one pool`);
  const sorted = leaves
    .map((leaf) => ({ leaf, key: walletKey(leaf) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i]!.key === sorted[i - 1]!.key) {
      throw new MerkleError(`wallet ${sorted[i]!.leaf.wallet} appears more than once`);
    }
  }
  const total = sorted.reduce((sum, { leaf }) => sum + BigInt(leaf.amount), 0n);
  if (total > U64_MAX) throw new MerkleError('the total of all payouts exceeds 2^64 - 1');
  const hashed = sorted.map(({ leaf }) => ({ leaf, hash: payoutLeafHash(leaf) }));
  const tree = merkleTree(hashed.map((l) => l.hash));
  return { root: tree.root, total: total.toString(), leaves: hashed, tree };
}

export interface PayoutProof {
  root: string;
  leaf: PayoutLeaf;
  hash: string;
  /** Sibling hashes from the leaf up to the root: the `proof` argument of `claim`. */
  proof: string[];
}

/** The proof that a wallet may claim its amount from the pool. */
export function payoutProof(root: PayoutsRoot, wallet: string): PayoutProof {
  const index = root.leaves.findIndex((l) => l.leaf.wallet === wallet);
  if (index < 0) throw new MerkleError(`wallet ${wallet} is not in this root`);
  const { leaf, hash } = root.leaves[index]!;
  return { root: root.root, leaf, hash, proof: merkleProof(root.tree, index) };
}
