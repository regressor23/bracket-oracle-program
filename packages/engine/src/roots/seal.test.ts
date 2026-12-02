import { describe, expect, it } from 'vitest';
import { hashCanonical } from '../hash.js';
import { entriesRoot, entryProof, type EntryLeaf } from './entries.js';
import { entriesRootMemo } from './memo.js';
import { checkRoundSeal, type RoundSeal } from './seal.js';

const CONTEST = '00000000-0000-4000-8000-0000000000c1';
const WALLETS = [
  '5tKpW9qRz3LmVb7cXy2NdA8sHj4eUo6gFiT1kQwE',
  'GrDMoeqMLFjeXQ24H56S1RLgT4R76jsuWCd6SvXyGPQ5',
  'UUT3oQsGLf31VdpT9yGhH6rh2jMWH1MjyZ5oGhTCPEC',
];
const documents = WALLETS.map((_, i) => ({ contest: CONTEST, revision: 1, picks: { i } }));
const leaves: EntryLeaf[] = WALLETS.map((wallet, i) => ({
  contest: CONTEST,
  entry: `00000000-0000-4000-8000-${String(100 + i).padStart(12, '0')}`,
  wallet,
  revision: 1,
  prediction: hashCanonical(documents[i]!),
}));
const tree = entriesRoot(leaves);
const memo = entriesRootMemo({ contest: CONTEST, root: tree.root, count: 3 });
const proof = entryProof(tree, leaves[2]!.entry);

function seal(overrides: Partial<RoundSeal> = {}): RoundSeal {
  return {
    contest: CONTEST,
    root: tree.root,
    count: 3,
    memo,
    anchor: { signature: '5'.repeat(88), signer: WALLETS[2]!, chain: { status: 'match' } },
    entries: [{ leaf: leaves[2]!, hash: proof.hash, proof: proof.proof, document: documents[2] }],
    ...overrides,
  };
}

describe('checking a round seal', () => {
  it('passes all three checks for an honest seal and computes the memo itself', () => {
    expect(checkRoundSeal(seal())).toEqual({
      memo,
      chain: 'match',
      entries: [{ entry: leaves[2]!.entry, wallet: WALLETS[2], document: true, included: true }],
    });
  });

  it('fails the document check when the bracket is not the one the wallet signed', () => {
    const [mine] = seal().entries;
    const changed = { ...mine!, document: { ...documents[2], picks: { i: 9 } } };
    expect(checkRoundSeal(seal({ entries: [changed] })).entries[0]).toMatchObject({
      document: false,
      included: true,
    });
    // A document that is not canonical JSON fails instead of throwing.
    const odd = { ...mine!, document: { at: new Date() } };
    expect(checkRoundSeal(seal({ entries: [odd] })).entries[0]!.document).toBe(false);
  });

  it('fails the inclusion check for a leaf left out, a wrong proof or a leaf edited after lock', () => {
    const [mine] = seal().entries;
    expect(
      checkRoundSeal(seal({ root: entriesRoot(leaves.slice(0, 2)).root })).entries[0]!.included,
    ).toBe(false);
    expect(checkRoundSeal(seal({ entries: [{ ...mine!, proof: [] }] })).entries[0]!.included).toBe(
      false,
    );
    const edited = { ...mine!, leaf: { ...mine!.leaf, revision: 2 } };
    expect(checkRoundSeal(seal({ entries: [edited] })).entries[0]!.included).toBe(false);
    const broken = { ...mine!, leaf: { ...mine!.leaf, wallet: 'not a wallet' } };
    expect(checkRoundSeal(seal({ entries: [broken] })).entries[0]!.included).toBe(false);
  });

  it('trusts its own memo over the seal’s, and reports pending and unknown chain reads', () => {
    expect(checkRoundSeal(seal({ memo: memo.replace(':3', ':4') })).chain).toBe('mismatch');
    expect(checkRoundSeal(seal({ anchor: null })).chain).toBe('pending');
    expect(checkRoundSeal(seal({ anchor: { signature: 's', signer: WALLETS[2]! } })).chain).toBe(
      'unavailable',
    );
  });
});
