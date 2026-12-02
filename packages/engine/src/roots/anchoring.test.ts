import { describe, expect, it, vi } from 'vitest';
import {
  DEVNET_GENESIS_HASH,
  createAnchorer,
  memoTexts,
  type AnchorState,
  type AnchorerDeps,
  type MemoTransaction,
  type RecordAnchorResult,
  type RootAnchor,
} from './anchoring.js';

const contestId = '0f8e2c1a-3b4d-4e5f-8a9b-0c1d2e3f4a5b';
const root = 'ab'.repeat(32);
const memo = `bracket-oracle:entries-root:v1:${contestId}:${root}:3`;
const workerKey = 'AnchorWorker1111111111111111111111111111111';
const handKey = 'UUT3oQsGLf31VdpT9yGhH6rh2jMWH1MjyZ5oGhTCPEC';
const now = new Date('2026-12-02T03:56:00.000Z');
const sent = 'Sent'.padEnd(88, '1');

function setup(
  options: {
    state?: AnchorState | null;
    history?: Record<string, MemoTransaction[]>;
    genesis?: string;
    writer?: boolean;
  } = {},
) {
  const recorded: RootAnchor[] = [];
  let state: AnchorState | null =
    options.state === undefined ? { contestId, root, count: 3, anchor: null } : options.state;
  const store = {
    due: vi.fn(async () => (state && !state.anchor ? [{ contestId }] : [])),
    state: vi.fn(async () => state),
    record: vi.fn(
      async (_id: string, r: string, anchor: RootAnchor): Promise<RecordAnchorResult> => {
        if (!state) return { recorded: false, reason: 'not-found' };
        if (state.anchor) return { recorded: false, reason: 'already', anchor: state.anchor };
        if (r !== state.root) return { recorded: false, reason: 'root-mismatch' };
        recorded.push(anchor);
        state = { ...state, anchor };
        return { recorded: true };
      },
    ),
  };
  const history = options.history ?? {};
  const reader = {
    genesisHash: vi.fn(async () => options.genesis ?? DEVNET_GENESIS_HASH),
    transactionsOf: vi.fn(async (owner: string) => history[owner] ?? []),
  };
  const writer =
    options.writer === false ? null : { address: workerKey, sendMemo: vi.fn(async () => sent) };
  const deps: AnchorerDeps = { store, reader, writer, knownSigners: [handKey], now: () => now };
  return { anchorer: createAnchorer(deps), reader, writer, recorded };
}

describe('memo texts from an RPC', () => {
  it('reads one memo and several, by their length prefixes', () => {
    expect(memoTexts(`[${memo.length}] ${memo}`)).toEqual([memo]);
    expect(memoTexts('[4] a; b; [2] cd')).toEqual(['a; b', 'cd']);
    expect(memoTexts(null)).toEqual([]);
    expect(memoTexts('no prefix')).toEqual(['no prefix']);
  });
});

describe('anchoring a locked round', () => {
  it('sends the memo when no signer has it yet, and records the transaction', async () => {
    const { anchorer, writer, recorded } = setup();
    expect(await anchorer.anchor(contestId)).toEqual({
      contestId,
      status: 'sent',
      signature: sent,
      signer: workerKey,
    });
    expect(writer!.sendMemo).toHaveBeenCalledWith(memo);
    expect(recorded).toEqual([{ signature: sent, signer: workerKey, at: now }]);
  });

  it('records the first of the memos anchored by hand instead of sending another', async () => {
    const line = `[${memo.length}] ${memo}`;
    const { anchorer, writer } = setup({
      history: {
        [handKey]: [
          { signature: 'newer', memo: line, failed: false },
          { signature: 'older', memo: line, failed: false },
          { signature: 'deploy', memo: null, failed: false },
        ],
      },
    });
    expect(await anchorer.anchor(contestId)).toMatchObject({
      status: 'found',
      signature: 'older',
      signer: handKey,
    });
    expect(writer!.sendMemo).not.toHaveBeenCalled();
  });

  it('ignores a failed transaction and a memo for another count', async () => {
    const other = memo.replace(':3', ':4');
    const { anchorer, writer } = setup({
      history: {
        [workerKey]: [
          { signature: 'failed', memo: `[${memo.length}] ${memo}`, failed: true },
          { signature: 'other', memo: `[${other.length}] ${other}`, failed: false },
        ],
      },
    });
    expect((await anchorer.anchor(contestId)).status).toBe('sent');
    expect(writer!.sendMemo).toHaveBeenCalledOnce();
  });

  it('does nothing for a round that is anchored, empty or not locked', async () => {
    const anchored = setup({
      state: { contestId, root, count: 3, anchor: { signature: 's', signer: workerKey, at: now } },
    });
    expect(await anchored.anchorer.anchor(contestId)).toEqual({ contestId, status: 'anchored' });
    const empty = setup({ state: { contestId, root, count: 0, anchor: null } });
    expect(await empty.anchorer.anchor(contestId)).toEqual({ contestId, status: 'empty' });
    const open = setup({ state: null });
    expect(await open.anchorer.anchor(contestId)).toEqual({ contestId, status: 'not-locked' });
    for (const s of [anchored, empty, open]) expect(s.writer!.sendMemo).not.toHaveBeenCalled();
  });

  it('without a key, only looks for anchors sent by hand', async () => {
    const { anchorer, reader, recorded } = setup({ writer: false });
    expect(await anchorer.anchor(contestId)).toEqual({ contestId, status: 'waiting-for-key' });
    expect(reader.transactionsOf).toHaveBeenCalledWith(handKey, 1000);
    expect(recorded).toEqual([]);
  });

  it('refuses to send anywhere but devnet, and checks the cluster once', async () => {
    const mainnet = setup({ genesis: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' });
    await expect(mainnet.anchorer.anchor(contestId)).rejects.toThrow(/not devnet/);
    expect(mainnet.writer!.sendMemo).not.toHaveBeenCalled();

    const devnet = setup();
    await devnet.anchorer.anchor(contestId);
    expect(devnet.reader.genesisHash).toHaveBeenCalledOnce();
  });
});

describe('the anchor sweep', () => {
  it('anchors what is due and reports failures without stopping', async () => {
    const ok = setup();
    expect(await ok.anchorer.sweep()).toEqual({
      outcomes: [expect.objectContaining({ contestId, status: 'sent' })],
      failed: [],
    });
    expect(await ok.anchorer.sweep()).toEqual({ outcomes: [], failed: [] });

    const broken = setup();
    broken.reader.transactionsOf.mockRejectedValueOnce(new Error('rate limited'));
    expect(await broken.anchorer.sweep()).toEqual({
      outcomes: [],
      failed: [{ contestId, error: 'rate limited' }],
    });
  });
});
