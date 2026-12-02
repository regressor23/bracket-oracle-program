import type { BN } from '@anchor-lang/core';
import { payoutProof, payoutsRoot, type PayoutsRoot } from '@bracket-oracle/engine';
import type { Address, KeyPairSigner } from '@solana/kit';
import { beforeEach, describe, expect, it } from 'vitest';
import { Chain, events, USDC } from './support/chain.js';
import {
  ANCHOR,
  claim,
  claimAddress,
  CONFIG,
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
  setUpPlatform,
  settle,
  usdcAta,
  vaultAddress,
  voidPool,
  type Platform,
  type Player,
  type PoolParams,
} from './support/program.js';

// Stage 3, task 4: `settle` and `claim`, with payout roots built by the engine.

interface PoolAccount {
  status: Record<string, unknown>;
  totalEntered: BN;
  payoutsRoot: number[];
  payoutsTotal: BN;
  paidOut: BN;
  rakeAmount: BN;
  settleDeadline: BN;
}

const START = 1_765_000_000n;

describe('settle and claim', () => {
  let chain: Chain;
  let platform: Platform;
  let params: PoolParams;
  let pool: Address;
  let players: Player[];
  let stranger: KeyPairSigner;

  /** Opens a pool, takes one entry from each of `count` players and locks it. */
  async function lockedPool(count: number, changes: Partial<PoolParams> = {}) {
    params = publicPool(chain, { minPlayers: 1, ...changes });
    pool = poolAddress(params.poolId);
    expectOk(await createPool(chain, platform, params));
    players = [];
    for (let i = 0; i < count; i += 1) {
      const player = await newPlayer(chain, platform);
      expectOk(await enter(chain, platform, pool, player, 0));
      players.push(player);
    }
    chain.setTime(params.lockAt);
    expectOk(await lockPool(chain, platform, pool));
  }

  /** The payouts root that splits `total` between the given players. */
  function payouts(winners: [Player, bigint][]): PayoutsRoot {
    return payoutsRoot(
      winners.map(([player, amount]) => ({
        pool,
        wallet: player.signer.address,
        amount: amount.toString(),
      })),
    );
  }

  beforeEach(async () => {
    chain = await Chain.start();
    chain.setTime(START);
    platform = await setUpPlatform(chain);
    stranger = await chain.signer();
  });

  const state = () => chain.fetch<PoolAccount>('pool', pool)!;
  const openAmount = () => chain.fetch<{ openAmount: BN }>('config', CONFIG)!.openAmount.toString();
  const feeVault = () => chain.token(feeVaultAddress(platform.mint)).amount;
  const vault = () => chain.token(vaultAddress(pool)).amount;
  const balance = async (player: Player) =>
    chain.token(await usdcAta(chain, platform, player.signer.address)).amount;

  describe('settle', () => {
    it('takes 10% rake into the fee vault and keeps exactly the payouts in the pool', async () => {
      await lockedPool(10);
      // $50 in, $5 rake, $45 to three winners.
      const root = payouts([
        [players[0]!, 25n * USDC],
        [players[1]!, 12n * USDC],
        [players[2]!, 8n * USDC],
      ]);
      expect(root.total).toBe((45n * USDC).toString());
      const sent = await settle(chain, platform, pool, root.root, 45n * USDC);
      expectOk(sent);

      expect(state().status).toEqual({ settled: {} });
      expect(Buffer.from(state().payoutsRoot).toString('hex')).toBe(root.root);
      expect(state().rakeAmount.toString()).toBe((5n * USDC).toString());
      expect(feeVault()).toBe(5n * USDC);
      expect(vault()).toBe(45n * USDC);
      expect(openAmount()).toBe('0');
      const [event] = events(sent);
      expect(event?.name).toBe('poolSettled');
      expect((event?.data['treasuryShare'] as BN).toString()).toBe((5n * USDC).toString());
    });

    it('gives a league creator 30% of the rake', async () => {
      const creator = await chain.signer();
      const creatorToken = await usdcAta(chain, platform, creator.address);
      await lockedPool(7, {
        creator: creator.address,
        creatorShareBps: 3_000,
        entryAmount: 10n * USDC,
        maxEntriesPerWallet: 1,
        minPlayers: 2,
        maxAmount: 1_000n * USDC,
      });
      // $70 in, $7 rake: $2.10 to the creator, $4.90 to the treasury, $63 to the winner.
      const root = payouts([[players[0]!, 63n * USDC]]);
      expectCode(
        await settle(chain, platform, pool, root.root, 63n * USDC),
        'MissingCreatorAccount',
      );
      expectOk(await settle(chain, platform, pool, root.root, 63n * USDC, { creatorToken }));
      expect(chain.token(creatorToken).amount).toBe(2_100_000n);
      expect(feeVault()).toBe(4_900_000n);
      expect(vault()).toBe(63n * USDC);
    });

    it('rounds the rake down, so payouts take the odd units', async () => {
      await lockedPool(3, { entryAmount: 1_000_003n, maxAmount: 1_000n * USDC });
      // 3,000,009 in: 300,000 rake (300,000.9 rounded down), 2,700,009 to payouts.
      const root = payouts([[players[0]!, 2_700_009n]]);
      expectCode(await settle(chain, platform, pool, root.root, 2_700_008n), 'PayoutsMismatch');
      expectOk(await settle(chain, platform, pool, root.root, 2_700_009n));
      expect(feeVault()).toBe(300_000n);
      expect(vault()).toBe(2_700_009n);
    });

    it('refuses payouts that do not add up to the entries minus the rake', async () => {
      await lockedPool(10);
      const root = payouts([[players[0]!, 45n * USDC]]);
      for (const total of [45n * USDC + 1n, 45n * USDC - 1n, 50n * USDC, 0n]) {
        expectCode(await settle(chain, platform, pool, root.root, total), 'PayoutsMismatch');
      }
      expect(state().status).toEqual({ locked: {} });
      expect(vault()).toBe(50n * USDC);
    });

    it('refuses anyone but the settler, and an empty root', async () => {
      await lockedPool(2);
      const root = payouts([[players[0]!, 9n * USDC]]);
      for (const by of [platform.operator, platform.admin, stranger]) {
        expectCode(
          await settle(chain, platform, pool, root.root, 9n * USDC, { settler: by }),
          'NotSettler',
        );
      }
      expectCode(
        await settle(chain, platform, pool, '00'.repeat(32), 9n * USDC),
        'EmptyPayoutsRoot',
      );
    });

    it('settles only a locked pool, once, before the scheduled final + 21 days', async () => {
      await lockedPool(2);
      const root = payouts([[players[0]!, 9n * USDC]]);
      const deadline = BigInt(state().settleDeadline.toString());
      chain.setTime(deadline);
      expectCode(await settle(chain, platform, pool, root.root, 9n * USDC), 'SettleDeadlinePassed');
      chain.setTime(deadline - 1n);
      expectOk(await settle(chain, platform, pool, root.root, 9n * USDC));
      expectCode(await settle(chain, platform, pool, root.root, 9n * USDC), 'PoolNotLocked');
      // A settled pool can no longer be voided, even after the deadline.
      chain.setTime(deadline + 1n);
      expectCode(await voidPool(chain, pool, stranger), 'PoolNotVoidable');

      // An open pool and a voided pool cannot be settled either.
      const open = publicPool(chain, { minPlayers: 1 });
      expectOk(await createPool(chain, platform, open));
      const openRoot = payoutsRoot([
        { pool: poolAddress(open.poolId), wallet: players[0]!.signer.address, amount: '1' },
      ]);
      expectCode(
        await settle(chain, platform, poolAddress(open.poolId), openRoot.root, 0n),
        'PoolNotLocked',
      );
      expectOk(await voidPool(chain, poolAddress(open.poolId), platform.settler));
      expectCode(
        await settle(chain, platform, poolAddress(open.poolId), openRoot.root, 0n),
        'PoolNotLocked',
      );
    });

    it('still works while the program is paused', async () => {
      await lockedPool(2);
      await pause(chain, platform);
      const root = payouts([[players[0]!, 9n * USDC]]);
      expectOk(await settle(chain, platform, pool, root.root, 9n * USDC));
    });
  });

  describe('claim', () => {
    let root: PayoutsRoot;
    const amounts = [25n * USDC, 12n * USDC, 8n * USDC];

    beforeEach(async () => {
      await lockedPool(10);
      root = payouts(amounts.map((amount, i) => [players[i]!, amount]));
      expectOk(await settle(chain, platform, pool, root.root, 45n * USDC));
    });

    const proofOf = (player: Player) => payoutProof(root, player.signer.address).proof;

    it('pays every winner once, sent by anyone, until the vault is empty', async () => {
      for (const [i, amount] of amounts.entries()) {
        const player = players[i]!;
        const before = await balance(player);
        const sent = await claim(
          chain,
          platform,
          pool,
          player.signer.address,
          amount,
          proofOf(player),
          {
            sender: stranger,
          },
        );
        expectOk(sent);
        expect((await balance(player)) - before).toBe(amount);
        expect(events(sent)[0]?.name).toBe('claimed');
        expect(
          chain.fetch('claimStatus', claimAddress(pool, player.signer.address)),
        ).not.toBeNull();
      }
      expect(vault()).toBe(0n);
      expect(state().paidOut.toString()).toBe(state().payoutsTotal.toString());
    });

    it('never pays a wallet twice', async () => {
      const player = players[0]!;
      expectOk(
        await claim(chain, platform, pool, player.signer.address, amounts[0]!, proofOf(player)),
      );
      const again = await claim(
        chain,
        platform,
        pool,
        player.signer.address,
        amounts[0]!,
        proofOf(player),
      );
      expect(again.ok).toBe(false);
      expect(await balance(player)).toBe(amounts[0]!);
      expect(vault()).toBe(20n * USDC);
    });

    it('refuses another amount, another wallet’s proof and a wallet without a payout', async () => {
      const [first, second] = players;
      expectCode(
        await claim(
          chain,
          platform,
          pool,
          first!.signer.address,
          amounts[0]! + 1n,
          proofOf(first!),
        ),
        'InvalidProof',
      );
      expectCode(
        await claim(chain, platform, pool, first!.signer.address, amounts[1]!, proofOf(second!)),
        'InvalidProof',
      );
      const loser = players[5]!;
      expectCode(
        await claim(chain, platform, pool, loser.signer.address, amounts[0]!, proofOf(first!)),
        'InvalidProof',
      );
      expect(vault()).toBe(45n * USDC);
    });

    it('pays only into the winner’s own USDC account', async () => {
      const player = players[0]!;
      const thief = await usdcAta(chain, platform, stranger.address);
      const sent = await claim(
        chain,
        platform,
        pool,
        player.signer.address,
        amounts[0]!,
        proofOf(player),
        {
          walletToken: thief,
        },
      );
      expect(sent.ok).toBe(false);
      expect(sent.code).toBe(ANCHOR.constraintTokenOwner);
      expect(chain.token(thief).amount).toBe(0n);
    });

    it('refuses proofs longer than 20 hashes', async () => {
      const player = players[0]!;
      const long = [
        ...proofOf(player),
        ...new Array(21 - proofOf(player).length).fill('11'.repeat(32)),
      ];
      expectCode(
        await claim(chain, platform, pool, player.signer.address, amounts[0]!, long),
        'ProofTooLong',
      );
    });

    it('still works while the program is paused', async () => {
      await pause(chain, platform);
      const player = players[2]!;
      expectOk(
        await claim(chain, platform, pool, player.signer.address, amounts[2]!, proofOf(player)),
      );
    });
  });

  it('pays nothing from a pool that is not settled', async () => {
    await lockedPool(2);
    const root = payouts([[players[0]!, 9n * USDC]]);
    const proof = payoutProof(root, players[0]!.signer.address).proof;
    expectCode(
      await claim(chain, platform, pool, players[0]!.signer.address, 9n * USDC, proof),
      'PoolNotSettled',
    );
    expect(vault()).toBe(10n * USDC);
  });
});
