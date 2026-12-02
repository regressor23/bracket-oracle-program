import type { BN } from '@anchor-lang/core';
import { payoutProof, payoutsRoot, type PayoutsRoot } from '@bracket-oracle/engine';
import type { Address, KeyPairSigner } from '@solana/kit';
import { getTokenEncoder } from '@solana-program/token';
import { beforeEach, describe, expect, it } from 'vitest';
import { Chain, events, USDC } from './support/chain.js';
import {
  ANCHOR,
  claim,
  closePool,
  createPool,
  enter,
  expectCode,
  expectOk,
  feeVaultAddress,
  lockPool,
  newPlayer,
  pause,
  poolAddress,
  publicPool,
  refund,
  setUpPlatform,
  settle,
  usdcAta,
  vaultAddress,
  voidPool,
  withdrawFees,
  type Platform,
  type Player,
  type PoolParams,
} from './support/program.js';

// Stage 3, task 5: `withdraw_fees` and `close`.

interface PoolAccount {
  status: Record<string, unknown>;
  entriesRoot: number[];
  payoutsRoot: number[];
}

const START = 1_765_000_000n;

describe('withdraw_fees and close', () => {
  let chain: Chain;
  let platform: Platform;
  let params: PoolParams;
  let pool: Address;
  let players: Player[];
  let root: PayoutsRoot;
  let stranger: KeyPairSigner;

  /** A $5 pool of 10 players, locked and settled: $5 rake, $45 to two winners. */
  async function settledPool() {
    params = publicPool(chain, { minPlayers: 1 });
    pool = poolAddress(params.poolId);
    expectOk(await createPool(chain, platform, params));
    players = [];
    for (let i = 0; i < 10; i += 1) {
      const player = await newPlayer(chain, platform);
      expectOk(await enter(chain, platform, pool, player, 0));
      players.push(player);
    }
    chain.setTime(params.lockAt);
    expectOk(await lockPool(chain, platform, pool));
    root = payoutsRoot([
      { pool, wallet: players[0]!.signer.address, amount: (30n * USDC).toString() },
      { pool, wallet: players[1]!.signer.address, amount: (15n * USDC).toString() },
    ]);
    expectOk(await settle(chain, platform, pool, root.root, 45n * USDC));
  }

  async function claimAll() {
    for (const [player, amount] of [
      [players[0]!, 30n * USDC],
      [players[1]!, 15n * USDC],
    ] as const) {
      const proof = payoutProof(root, player.signer.address).proof;
      expectOk(await claim(chain, platform, pool, player.signer.address, amount, proof));
    }
  }

  /** Tokens someone sent straight to the vault, outside the program. */
  function donate(amount: bigint) {
    const account = chain.svm.getAccount(vaultAddress(pool));
    if (!account.exists) throw new Error('No vault');
    const vault = chain.token(vaultAddress(pool));
    const data = getTokenEncoder().encode({
      mint: vault.mint,
      owner: vault.owner,
      amount: vault.amount + amount,
      delegate: null,
      state: 1,
      isNative: null,
      delegatedAmount: 0n,
      closeAuthority: null,
    });
    chain.svm.setAccount({ ...account, data: new Uint8Array(data) });
  }

  beforeEach(async () => {
    chain = await Chain.start();
    chain.setTime(START);
    platform = await setUpPlatform(chain);
    stranger = await chain.signer();
  });

  const feeVault = () => chain.token(feeVaultAddress(platform.mint)).amount;
  const state = () => chain.fetch<PoolAccount>('pool', pool)!;

  describe('withdraw_fees', () => {
    beforeEach(settledPool);

    it('lets the treasury take the rake, in parts', async () => {
      const treasuryToken = await usdcAta(chain, platform, platform.admin.address);
      const sent = await withdrawFees(chain, platform, 2n * USDC);
      expectOk(sent);
      expect(chain.token(treasuryToken).amount).toBe(2n * USDC);
      expect(feeVault()).toBe(3n * USDC);
      expect((events(sent)[0]?.data['remaining'] as BN).toString()).toBe((3n * USDC).toString());

      expectOk(await withdrawFees(chain, platform, 3n * USDC));
      expect(chain.token(treasuryToken).amount).toBe(5n * USDC);
      expect(feeVault()).toBe(0n);
    });

    it('never takes more than the rake vault holds, or nothing', async () => {
      expectCode(await withdrawFees(chain, platform, 5n * USDC + 1n), 'InsufficientFees');
      expectCode(await withdrawFees(chain, platform, 0n), 'ZeroAmount');
      expect(feeVault()).toBe(5n * USDC);
    });

    it('refuses anyone but the treasury, and any account but the treasury’s', async () => {
      for (const by of [platform.settler, platform.operator, stranger]) {
        expectCode(await withdrawFees(chain, platform, 1n, { treasury: by }), 'NotTreasury');
      }
      const other = await usdcAta(chain, platform, stranger.address);
      const sent = await withdrawFees(chain, platform, 1n, { to: other });
      expect(sent.ok).toBe(false);
      expect(sent.code).toBe(ANCHOR.constraintTokenOwner);
      expect(feeVault()).toBe(5n * USDC);
    });

    it('still works while the program is paused', async () => {
      await pause(chain, platform);
      expectOk(await withdrawFees(chain, platform, 1n * USDC));
    });
  });

  describe('close', () => {
    it('closes a settled pool once every payout is claimed, and keeps its roots', async () => {
      await settledPool();
      expectCode(await closePool(chain, platform, pool), 'PoolNotFinished');
      await claimAll();

      const rentBefore = chain.lamports(platform.feePayer.address);
      const vaultRent = chain.lamports(vaultAddress(pool));
      const sent = await closePool(chain, platform, pool);
      expectOk(sent);

      expect(chain.svm.getAccount(vaultAddress(pool)).exists).toBe(false);
      expect(chain.lamports(platform.feePayer.address)).toBe(rentBefore + vaultRent);
      expect(state().status).toEqual({ closed: {} });
      expect(Buffer.from(state().payoutsRoot).toString('hex')).toBe(root.root);
      expect(state().entriesRoot).toEqual(new Array(32).fill(9));
      expect(events(sent)[0]?.name).toBe('poolClosed');
    });

    it('sends tokens sent straight to the vault to the rake vault', async () => {
      await settledPool();
      await claimAll();
      donate(7n);
      const sent = await closePool(chain, platform, pool);
      expectOk(sent);
      expect(feeVault()).toBe(5n * USDC + 7n);
      expect((events(sent)[0]?.data['leftover'] as BN).toString()).toBe('7');
    });

    it('closes a voided pool once every entry is refunded', async () => {
      params = publicPool(chain, { minPlayers: 1 });
      pool = poolAddress(params.poolId);
      expectOk(await createPool(chain, platform, params));
      const [a, b] = [await newPlayer(chain, platform), await newPlayer(chain, platform)];
      expectOk(await enter(chain, platform, pool, a, 0));
      expectOk(await enter(chain, platform, pool, b, 0));
      expectOk(await voidPool(chain, pool, platform.settler));

      expectOk(await refund(chain, platform, pool, a.signer.address, 0));
      expectCode(await closePool(chain, platform, pool), 'PoolNotFinished');
      expectOk(await refund(chain, platform, pool, b.signer.address, 0));
      expectOk(await closePool(chain, platform, pool));
      expect(state().status).toEqual({ closed: {} });
    });

    it('refuses open and locked pools, anyone but the operator and another rent payer', async () => {
      params = publicPool(chain, { minPlayers: 1 });
      pool = poolAddress(params.poolId);
      expectOk(await createPool(chain, platform, params));
      expectCode(await closePool(chain, platform, pool), 'PoolNotFinished');
      expectOk(await enter(chain, platform, pool, await newPlayer(chain, platform), 0));
      chain.setTime(params.lockAt);
      expectOk(await lockPool(chain, platform, pool));
      expectCode(await closePool(chain, platform, pool), 'PoolNotFinished');

      await settledPool();
      await claimAll();
      for (const by of [platform.settler, platform.admin, stranger]) {
        expectCode(await closePool(chain, platform, pool, { operator: by }), 'NotOperator');
      }
      const sent = await closePool(chain, platform, pool, { rentPayer: stranger.address });
      expect(sent.ok).toBe(false);
      expect(sent.code).toBe(ANCHOR.constraintHasOne);
    });

    it('leaves a closed pool closed for good', async () => {
      await settledPool();
      await claimAll();
      expectOk(await closePool(chain, platform, pool));
      expect((await closePool(chain, platform, pool)).ok).toBe(false);
      expectCode(await voidPool(chain, pool, platform.settler), 'PoolNotVoidable');
      expectCode(await lockPool(chain, platform, pool), 'PoolNotOpen');
      // The same pool id can never open again: the pool account still exists.
      expect((await createPool(chain, platform, params)).ok).toBe(false);
    });
  });
});
