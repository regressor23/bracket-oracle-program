import { entriesRootMemo } from './memo.js';

/**
 * How the platform anchors entries roots on Solana (Solana hackathon work, December 2026), public
 * so anyone can see exactly what runs: right after a round locks, and again every few minutes for
 * any round still without an anchor, the platform's worker calls `anchor` or `sweep` below.
 *
 * Idempotent: before sending, it looks for the exact memo among the recent transactions of every
 * known signer (its own key, and the key that anchored rounds by hand from GitHub Actions), and
 * records a transaction it finds instead of sending another one. It sends only to Solana devnet
 * until stage 3 keeps the root in the pool account. A round nobody entered is not anchored.
 *
 * Storage and the Solana client are passed in: the platform's are Postgres and `@solana/kit`.
 */

/** Genesis hash of Solana devnet: anchors go there and nowhere else until stage 3. */
export const DEVNET_GENESIS_HASH = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';

/** How far back to look for an anchor already sent, per signer. RPCs allow up to 1000. */
export const SIGNATURES_TO_SCAN = 1000;

export interface RootAnchor {
  signature: string;
  signer: string;
  at: Date;
}

export interface AnchorState {
  contestId: string;
  root: string;
  /** Entries in the root. */
  count: number;
  anchor: RootAnchor | null;
}

export type RecordAnchorResult =
  | { recorded: true }
  | { recorded: false; reason: 'not-found' | 'already' | 'root-mismatch'; anchor?: RootAnchor };

export interface AnchorStore {
  /** Locked rounds with entries and no anchor yet. */
  due(): Promise<readonly { contestId: string }[]>;
  /** A locked round's root, count and anchor; null before lock. */
  state(contestId: string): Promise<AnchorState | null>;
  /** Records the first anchor of `root`; refuses another root or a second anchor. */
  record(contestId: string, root: string, anchor: RootAnchor): Promise<RecordAnchorResult>;
}

export interface MemoTransaction {
  signature: string;
  /** The transaction's memos as RPCs report them: "[length] text", joined by "; ". */
  memo: string | null;
  failed: boolean;
}

export interface SolanaReader {
  genesisHash(): Promise<string>;
  /** Recent transactions that involve the address, newest first. */
  transactionsOf(address: string, limit: number): Promise<readonly MemoTransaction[]>;
}

export interface MemoWriter {
  /** The address that signs and pays for the memo transactions. */
  address: string;
  /** Sends one memo transaction, waits until it is confirmed and returns its signature. */
  sendMemo(text: string): Promise<string>;
}

export interface AnchorerDeps {
  store: AnchorStore;
  reader: SolanaReader;
  /** Null without a key: then only anchors sent by hand are recorded. */
  writer: MemoWriter | null;
  /** Other addresses whose memos count as anchors, besides the writer's own. */
  knownSigners: readonly string[];
  now?: () => Date;
}

export type AnchorOutcome =
  | { contestId: string; status: 'not-locked' | 'empty' | 'anchored' | 'waiting-for-key' }
  | { contestId: string; status: 'found' | 'sent'; signature: string; signer: string };

export interface AnchorSweep {
  outcomes: AnchorOutcome[];
  failed: { contestId: string; error: string }[];
}

/** Splits an RPC memo field into memo texts: "[4] a; b; [2] cd" → ["a; b", "cd"]. */
export function memoTexts(field: string | null): string[] {
  if (!field) return [];
  const texts: string[] = [];
  let rest = field;
  while (rest.length > 0) {
    const match = /^\[(\d+)\] /.exec(rest);
    if (!match) return texts.length ? texts : [field];
    const start = match[0].length;
    const length = Number(match[1]);
    texts.push(rest.slice(start, start + length));
    rest = rest.slice(start + length).replace(/^; /, '');
  }
  return texts;
}

export function createAnchorer(deps: AnchorerDeps) {
  const clock = deps.now ?? (() => new Date());
  const signers = [
    ...new Set([...(deps.writer ? [deps.writer.address] : []), ...deps.knownSigners]),
  ];
  let devnet: Promise<void> | undefined;

  async function requireDevnet() {
    devnet ??= deps.reader.genesisHash().then((hash) => {
      if (hash !== DEVNET_GENESIS_HASH) {
        throw new Error(
          `the Solana RPC is not devnet (genesis ${hash}); entries roots go to devnet`,
        );
      }
    });
    try {
      await devnet;
    } catch (error) {
      devnet = undefined;
      throw error;
    }
  }

  async function find(text: string) {
    for (const signer of signers) {
      const transactions = await deps.reader.transactionsOf(signer, SIGNATURES_TO_SCAN);
      // Oldest first: if a memo went out twice, the first one is the anchor.
      const found = [...transactions]
        .reverse()
        .find((t) => !t.failed && memoTexts(t.memo).includes(text));
      if (found) return { signature: found.signature, signer };
    }
    return null;
  }

  async function anchor(contestId: string): Promise<AnchorOutcome> {
    const state = await deps.store.state(contestId);
    if (!state) return { contestId, status: 'not-locked' };
    if (state.anchor) return { contestId, status: 'anchored' };
    if (state.count === 0) return { contestId, status: 'empty' };

    const text = entriesRootMemo({ contest: contestId, root: state.root, count: state.count });
    const record = async (found: RootAnchor) => {
      const result = await deps.store.record(contestId, state.root, found);
      if (!result.recorded && result.reason !== 'already') {
        throw new Error(`could not record the anchor of contest ${contestId}: ${result.reason}`);
      }
    };

    const found = await find(text);
    if (found) {
      await record({ ...found, at: clock() });
      return { contestId, status: 'found', ...found };
    }
    if (!deps.writer) return { contestId, status: 'waiting-for-key' };

    await requireDevnet();
    const signature = await deps.writer.sendMemo(text);
    await record({ signature, signer: deps.writer.address, at: clock() });
    return { contestId, status: 'sent', signature, signer: deps.writer.address };
  }

  /** Anchors every round that is due; one failure does not stop the others. */
  async function sweep(): Promise<AnchorSweep> {
    const result: AnchorSweep = { outcomes: [], failed: [] };
    for (const due of await deps.store.due()) {
      try {
        result.outcomes.push(await anchor(due.contestId));
      } catch (error) {
        result.failed.push({
          contestId: due.contestId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return result;
  }

  return { anchor, sweep };
}
