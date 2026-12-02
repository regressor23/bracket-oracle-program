import { readFileSync } from 'node:fs';
import { bytesToHex } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { MerkleError, verifyProof } from './merkle.js';
import {
  PAYOUT_LEAF_DOMAIN,
  payoutLeafBytes,
  payoutLeafHash,
  payoutProof,
  payoutsRoot,
  type PayoutLeaf,
} from './payouts.js';

/**
 * The vectors in `roots/payout-vectors.json` come from `roots/generate-payout-vectors.py`, which
 * uses only Python's standard library; the Anchor program's Rust tests read the same file. So the
 * engine, the program and a third implementation agree on every byte.
 */
const vectors = JSON.parse(
  readFileSync(new URL('../../roots/payout-vectors.json', import.meta.url), 'utf8'),
) as {
  cases: {
    name: string;
    leaves: PayoutLeaf[];
    tree: { wallet: string; bytes: string; hash: string; proof: string[] }[];
    root: string;
    total: string;
  }[];
};

describe('payouts root test vectors', () => {
  it.each(vectors.cases.map((c) => [c.name, c] as const))('%s', (_, vector) => {
    const root = payoutsRoot(vector.leaves);
    expect(root.root).toBe(vector.root);
    expect(root.total).toBe(vector.total);
    expect(root.leaves.map((l) => l.leaf.wallet)).toEqual(vector.tree.map((t) => t.wallet));
    for (const [i, expected] of vector.tree.entries()) {
      const leaf = root.leaves[i]!.leaf;
      expect(bytesToHex(payoutLeafBytes(leaf))).toBe(expected.bytes);
      expect(payoutLeafHash(leaf)).toBe(expected.hash);
      const proof = payoutProof(root, expected.wallet);
      expect(proof.proof).toEqual(expected.proof);
      expect(verifyProof(proof.hash, proof.proof, root.root)).toBe(true);
    }
  });
});

describe('payout leaves', () => {
  const [five] = vectors.cases.filter((c) => c.leaves.length === 5);
  const leaves = five!.leaves;

  it('are the domain, the pool, the wallet and the amount as u64 little-endian', () => {
    const bytes = payoutLeafBytes({ ...leaves[0]!, amount: '258' });
    expect(bytes.length).toBe(PAYOUT_LEAF_DOMAIN.length + 72);
    expect(new TextDecoder().decode(bytes.slice(0, PAYOUT_LEAF_DOMAIN.length))).toBe(
      'bracket-oracle:payout:v1',
    );
    expect(Array.from(bytes.slice(-8))).toEqual([2, 1, 0, 0, 0, 0, 0, 0]);
  });

  it('give the same root in any input order', () => {
    expect(payoutsRoot([...leaves].reverse()).root).toBe(five!.root);
  });

  it('change the root when any amount changes', () => {
    const changed = leaves.map((leaf, i) => (i === 2 ? { ...leaf, amount: '34810001' } : leaf));
    expect(payoutsRoot(changed).root).not.toBe(five!.root);
  });

  it('do not prove another amount for the same wallet', () => {
    const root = payoutsRoot(leaves);
    const proof = payoutProof(root, leaves[1]!.wallet);
    const inflated = payoutLeafHash({ ...leaves[1]!, amount: '99999999' });
    expect(verifyProof(inflated, proof.proof, root.root)).toBe(false);
  });

  it('refuse a wallet twice, two pools, zero or negative amounts and bad addresses', () => {
    const [first, second] = leaves;
    const cases: unknown[][] = [
      [first, { ...second, wallet: first!.wallet }],
      [first, { ...second, pool: second!.wallet }],
      [{ ...first, amount: '0' }],
      [{ ...first, amount: '-5' }],
      [{ ...first, amount: '05' }],
      [{ ...first, amount: '18446744073709551616' }],
      [{ ...first, wallet: 'not-an-address' }],
      [{ ...first, extra: true }],
      [],
    ];
    for (const input of cases) expect(() => payoutsRoot(input)).toThrow(MerkleError);
  });

  it('refuse a total above u64', () => {
    const big = { ...leaves[0]!, amount: '18446744073709551615' };
    expect(() => payoutsRoot([big, leaves[1]!])).toThrow(/exceeds/);
  });

  it('name the wallet that has no proof', () => {
    expect(() => payoutProof(payoutsRoot(leaves), leaves[0]!.pool)).toThrow(/not in this root/);
  });
});
