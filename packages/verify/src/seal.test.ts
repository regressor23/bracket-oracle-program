import {
  entriesRoot,
  entriesRootMemo,
  entryProof,
  hashCanonical,
  type EntryLeaf,
} from '@bracket-oracle/engine';
import { describe, expect, it, vi } from 'vitest';
import { run, type RpcCall } from './run.js';

const CONTEST = '00000000-0000-4000-8000-0000000000c1';
const SIGNER = 'BrAcKeTsigner1111111111111111111111111111111';
const SIGNATURE = '3'.repeat(88);
const WALLETS = [
  '5tKpW9qRz3LmVb7cXy2NdA8sHj4eUo6gFiT1kQwE',
  'GrDMoeqMLFjeXQ24H56S1RLgT4R76jsuWCd6SvXyGPQ5',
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
const memo = entriesRootMemo({ contest: CONTEST, root: tree.root, count: 2 });
const proof = entryProof(tree, leaves[0]!.entry);

const seal = (overrides: Record<string, unknown> = {}) => ({
  contest: CONTEST,
  root: tree.root,
  count: 2,
  memo,
  anchor: { cluster: 'devnet', signature: SIGNATURE, signer: SIGNER, chain: { status: 'match' } },
  entries: [{ leaf: leaves[0], hash: proof.hash, proof: proof.proof, document: documents[0] }],
  ...overrides,
});

function chain(onchainMemo = memo, err: unknown = null): RpcCall {
  return vi.fn(async () => ({
    slot: 431_000_123,
    blockTime: 1_796_335_200,
    meta: { err },
    transaction: {
      message: {
        accountKeys: [{ pubkey: SIGNER, signer: true }],
        instructions: [
          { programId: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', parsed: onchainMemo },
        ],
      },
    },
  }));
}

const verify = (input: unknown, call: RpcCall = chain()) =>
  run(['seal', 'receipt.json'], async () => JSON.stringify(input), call);

describe('bracket-oracle-verify seal', () => {
  it('passes a receipt whose bracket, proof and anchor all check, reading the chain itself', async () => {
    const call = chain();
    const result = await verify(seal(), call);
    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('the bracket is the document the wallet signed');
    expect(result.stdout).toContain('its proof folds to the root');
    expect(result.stdout).toContain('matches the anchored root');
    expect(call).toHaveBeenCalledWith('https://api.devnet.solana.com', 'getTransaction', [
      SIGNATURE,
      { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 0 },
    ]);
  });

  it('does not take the platform’s word for the chain: a different memo on-chain fails', async () => {
    const other = entriesRootMemo({ contest: CONTEST, root: tree.root, count: 3 });
    const result = await verify(seal(), chain(other));
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('does not match the anchored count');
  });

  it('fails a bracket that is not the signed one and a leaf missing from the root', async () => {
    const [mine] = seal().entries as { document: unknown }[];
    const changed = await verify(
      seal({ entries: [{ ...mine, document: { ...documents[0], picks: { i: 7 } } }] }),
    );
    expect(changed.code).toBe(1);
    expect(changed.stderr).toContain('the bracket does not hash to its leaf');
    const dropped = await verify(seal({ root: entriesRoot(leaves.slice(1)).root }));
    expect(dropped.stderr).toContain('the leaf is not in the root');
  });

  it('says when the root is not anchored yet, and when the file has no entries of yours', async () => {
    const pending = await verify(seal({ anchor: null, entries: [] }));
    expect(pending.code).toBe(1);
    expect(pending.stdout).toContain('download the receipt while signed in');
    expect(pending.stderr).toContain('not anchored on Solana yet');
  });

  it('uses the RPC in the file and refuses something that is not a seal', async () => {
    const call = chain();
    await verify({ ...seal(), rpc: 'https://rpc.example' }, call);
    expect(call).toHaveBeenCalledWith('https://rpc.example', 'getTransaction', expect.any(Array));
    const wrong = await verify({ signature: SIGNATURE });
    expect(wrong.code).toBe(1);
    expect(wrong.stderr).toContain('expected a seal');
  });
});
