import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { run } from './run.js';

const vectors = createRequire(import.meta.url)(
  '@bracket-oracle/engine/roots/payout-vectors.json',
) as {
  cases: {
    leaves: { pool: string; wallet: string; amount: string }[];
    tree: { wallet: string; proof: string[] }[];
    root: string;
    total: string;
  }[];
};

const five = vectors.cases.find((c) => c.leaves.length === 5)!;
const third = five.tree[2]!;
const thirdLeaf = five.leaves.find((leaf) => leaf.wallet === third.wallet)!;

const files: Record<string, string> = {
  'payouts.json': JSON.stringify({
    leaves: five.leaves,
    root: five.root,
    total: five.total,
    wallet: third.wallet,
  }),
  'payouts-wrong.json': JSON.stringify({ leaves: five.leaves, root: '0'.repeat(64), total: '1' }),
  'claim.json': JSON.stringify({ leaf: thirdLeaf, proof: third.proof, root: five.root }),
  'claim-inflated.json': JSON.stringify({
    leaf: { ...thirdLeaf, amount: '999999999' },
    proof: third.proof,
    root: five.root,
  }),
  'twice.json': JSON.stringify({ leaves: [five.leaves[0], five.leaves[0]] }),
};

const read = async (path: string) => {
  const content = files[path];
  if (content === undefined) throw new Error('ENOENT');
  return content;
};

describe('verify payouts', () => {
  it('recomputes a pool’s payouts root and total and prints a proof', async () => {
    const result = await run(['payouts', 'payouts.json'], read);
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    expect(result.stdout.split('\n')).toEqual([
      `payouts root ${five.root}`,
      `5 wallets, ${five.total} in total`,
      'matches the published root',
      'matches the published total',
      `proof of ${third.wallet}:`,
      ...third.proof.map((h) => `  ${h}`),
    ]);
  });

  it('fails when the published root or total differs', async () => {
    const result = await run(['payouts', 'payouts-wrong.json'], read);
    expect(result.code).toBe(1);
    expect(result.stderr.split('\n')).toEqual([
      `does not match the published root ${'0'.repeat(64)}`,
      'does not match the published total 1',
    ]);
  });

  it('checks a claim proof from the leaf itself', async () => {
    expect(await run(['payouts', 'claim.json'], read)).toMatchObject({
      code: 0,
      stdout: `proof valid: ${third.wallet} may claim ${thirdLeaf.amount} under root ${five.root}`,
    });
    const inflated = await run(['payouts', 'claim-inflated.json'], read);
    expect(inflated.code).toBe(1);
    expect(inflated.stderr).toMatch(/^proof invalid: /);
  });

  it('refuses a wallet listed twice', async () => {
    const result = await run(['payouts', 'twice.json'], read);
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/appears more than once/);
  });
});
