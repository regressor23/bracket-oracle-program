import type { CanonicalValue } from '../canonical.js';
import { hashCanonical } from '../hash.js';
import { entryLeafHash, type EntryLeaf } from './entries.js';
import { verifyProof } from './merkle.js';
import { entriesRootMemo } from './memo.js';

/**
 * «Sealed on Solana» (Solana hackathon work, December 2026): the checks anyone can run on a locked
 * round's seal — in the player's browser, or with `bracket-oracle-verify seal`.
 *
 * At lock the round's frozen entries become a merkle root (see `entriesRoot`), and the platform
 * anchors it on Solana devnet as one SPL Memo (see `entriesRootMemo`). A seal is what the platform
 * publishes about a locked round: the root, the entry count, the anchor transaction and, for a
 * signed-in player, their own entries with merkle proofs. Three checks follow from it:
 *
 * 1. `document`: the prediction document hashes to the leaf's `prediction`, so the bracket shown
 *    is the one the player's wallet signed;
 * 2. `included`: the leaf, hashed here, is the hash the proof starts from, and the proof folds it to
 *    the root, so the bracket is in the round;
 * 3. `chain`: the anchor transaction on Solana carries the memo for this root and count. The seal
 *    only says what the platform read from the chain; `bracket-oracle-verify seal` reads it itself.
 */

/** What a reader of the chain found: `unavailable` when it could not ask. */
export type SealChainStatus = 'match' | 'mismatch' | 'not-found' | 'unavailable';

export interface SealEntry {
  leaf: EntryLeaf;
  /** The leaf hash the proof starts from. */
  hash: string;
  /** Sibling hashes from the leaf up to the root. */
  proof: readonly string[];
  /** The prediction document the wallet signed. */
  document: unknown;
}

export interface RoundSeal {
  contest: string;
  root: string;
  /** Entries in the root. */
  count: number;
  /** The memo the platform says the anchor carries. */
  memo: string;
  anchor: {
    signature: string;
    signer: string;
    cluster?: string;
    /** What the platform read from the chain, if it says. */
    chain?: { status: SealChainStatus };
  } | null;
  entries: readonly SealEntry[];
}

export interface SealEntryCheck {
  entry: string;
  wallet: string;
  document: boolean;
  included: boolean;
}

export interface SealChecks {
  /** The memo this root and count must have, computed here rather than taken from the seal. */
  memo: string;
  /**
   * `pending` until the root is anchored. `mismatch` also when the seal's memo is not the one
   * computed here, whatever the platform read from the chain.
   */
  chain: SealChainStatus | 'pending';
  entries: SealEntryCheck[];
}

export function checkRoundSeal(seal: RoundSeal): SealChecks {
  const memo = entriesRootMemo({ contest: seal.contest, root: seal.root, count: seal.count });
  const read = seal.anchor?.chain?.status ?? 'unavailable';
  const chain: SealChecks['chain'] = !seal.anchor
    ? 'pending'
    : read === 'match' && seal.memo !== memo
      ? 'mismatch'
      : read;
  return {
    memo,
    chain,
    entries: seal.entries.map((e) => {
      let document = false;
      try {
        document = hashCanonical(e.document as CanonicalValue) === e.leaf.prediction;
      } catch {
        document = false;
      }
      let included = false;
      try {
        const hash = entryLeafHash(e.leaf);
        included = hash === e.hash && verifyProof(hash, e.proof, seal.root);
      } catch {
        included = false;
      }
      return { entry: e.leaf.entry, wallet: e.leaf.wallet, document, included };
    }),
  };
}
