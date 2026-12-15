import type { BN } from '@anchor-lang/core';
import {
  merkleProof,
  merkleTree,
  payoutLeafHash,
  payoutProof,
  payoutsRoot,
  type PayoutsRoot,
} from '@bracket-oracle/engine';
import type { Address, KeyPairSigner } from '@solana/kit';
import { beforeEach, describe, expect, it } from 'vitest';
import { Chain, events, USDC } from './support/chain.js';
import {
  ANCHOR,
  claim,
  claimAddress,
  claimCreator,
  closePool,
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
  setTokenOwner,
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
  creatorOwed: BN;
}

const START = 1_765_000_000n;
const U64_MAX = 2n ** 64n - 1n;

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
  const balanceOf = async (wallet: Address) =>
    chain.token(await usdcAta(chain, platform, wallet)).amount;
  const balance = (player: Player) => balanceOf(player.signer.address);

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

    it('keeps a league creator’s 30% of the rake in the vault', async () => {
      const creator = await chain.signer();
      await lockedPool(7, {
        creator: creator.address,
        creatorShareBps: 3_000,
        entryAmount: 10n * USDC,
        maxEntriesPerWallet: 1,
        minPlayers: 2,
        maxAmount: 1_000n * USDC,
      });
      // $70 in, $7 rake: $2.10 owed to the creator, $4.90 to the treasury, $63 to the winner.
      const root = payouts([[players[0]!, 63n * USDC]]);
      const sent = await settle(chain, platform, pool, root.root, 63n * USDC);
      expectOk(sent);
      expect(state().creatorOwed.toString()).toBe('2100000');
      expect(feeVault()).toBe(4_900_000n);
      expect(vault()).toBe(63n * USDC + 2_100_000n);
      const [event] = events(sent);
      expect((event?.data['creatorShare'] as BN).toString()).toBe('2100000');
      expect((event?.data['treasuryShare'] as BN).toString()).toBe('4900000');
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

  // A settlement checks only the declared total (payouts + rake = entries): the root itself is
  // a merkle tree the program cannot sum. These guards hold even when a wrong root gets signed.
  describe('a wrong payouts root', () => {
    it('cannot pay out more than the declared total', async () => {
      await lockedPool(10);
      // $50 in, $5 rake, $45 declared, but the root promises $30 to each of two wallets.
      const [first, second] = players;
      const wrong = payouts([
        [first!, 30n * USDC],
        [second!, 30n * USDC],
      ]);
      expectOk(await settle(chain, platform, pool, wrong.root, 45n * USDC));
      const proof = (player: Player) => payoutProof(wrong, player.signer.address).proof;

      expectOk(
        await claim(chain, platform, pool, first!.signer.address, 30n * USDC, proof(first!)),
      );
      expectCode(
        await claim(chain, platform, pool, second!.signer.address, 30n * USDC, proof(second!)),
        'ClaimExceedsPayouts',
      );
      expect(state().paidOut.toString()).toBe((30n * USDC).toString());
      expect(await balance(second!)).toBe(0n);
      expect(vault()).toBe(15n * USDC);
      expect(chain.fetch('claimStatus', claimAddress(pool, second!.signer.address))).toBeNull();
    });

    it('cannot overflow the amount paid out', async () => {
      await lockedPool(10);
      const [first, second] = players;
      // The engine refuses such a root (its total exceeds 2^64 - 1), so the tree is built by hand.
      const leaves = [
        { pool, wallet: first!.signer.address, amount: (10n * USDC).toString() },
        { pool, wallet: second!.signer.address, amount: U64_MAX.toString() },
      ];
      const tree = merkleTree(leaves.map((leaf) => payoutLeafHash(leaf)));
      expectOk(await settle(chain, platform, pool, tree.root, 45n * USDC));

      expectOk(
        await claim(chain, platform, pool, first!.signer.address, 10n * USDC, merkleProof(tree, 0)),
      );
      expectCode(
        await claim(chain, platform, pool, second!.signer.address, U64_MAX, merkleProof(tree, 1)),
        'MathOverflow',
      );
      expect(state().paidOut.toString()).toBe((10n * USDC).toString());
      expect(await balance(second!)).toBe(0n);
      expect(vault()).toBe(35n * USDC);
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

  describe('claim_creator', () => {
    let creator: KeyPairSigner;

    /** A settled $10 league of 7 with a 30% creator share and one $63 winner. */
    async function settledLeague() {
      creator = await chain.signer();
      await lockedPool(7, {
        creator: creator.address,
        creatorShareBps: 3_000,
        entryAmount: 10n * USDC,
        maxEntriesPerWallet: 1,
        minPlayers: 2,
        maxAmount: 1_000n * USDC,
      });
      const root = payouts([[players[0]!, 63n * USDC]]);
      expectOk(await settle(chain, platform, pool, root.root, 63n * USDC));
      return root;
    }

    it('pays the creator its share once, sent by anyone', async () => {
      await settledLeague();
      const sent = await claimCreator(chain, platform, pool, creator.address, { sender: stranger });
      expectOk(sent);
      expect(await balanceOf(creator.address)).toBe(2_100_000n);
      expect(state().creatorOwed.toString()).toBe('0');
      expect(vault()).toBe(63n * USDC);
      const [event] = events(sent);
      expect(event?.name).toBe('creatorPaid');
      expect((event?.data['amount'] as BN).toString()).toBe('2100000');
      expectCode(
        await claimCreator(chain, platform, pool, creator.address),
        'NothingOwedToCreator',
      );
    });

    it('pays only into the creator’s own associated token account', async () => {
      await settledLeague();
      const strangerAta = await usdcAta(chain, platform, stranger.address);
      const toStranger = await claimCreator(chain, platform, pool, creator.address, {
        creatorToken: strangerAta,
      });
      expect(toStranger.code).toBe(ANCHOR.constraintTokenOwner);
      const creatorSide = await chain.createTokenAccount(creator.address, platform.mint, 0n);
      const notTheAta = await claimCreator(chain, platform, pool, creator.address, {
        creatorToken: creatorSide,
      });
      expect(notTheAta.code).toBe(ANCHOR.constraintAssociated);
      expect(state().creatorOwed.toString()).toBe('2100000');
    });

    it('waits for settlement, and a public pool has no creator to pay', async () => {
      creator = await chain.signer();
      await lockedPool(3, { creator: creator.address, creatorShareBps: 3_000 });
      expectCode(await claimCreator(chain, platform, pool, creator.address), 'PoolNotSettled');

      await lockedPool(10);
      const root = payouts([[players[0]!, 45n * USDC]]);
      expectOk(await settle(chain, platform, pool, root.root, 45n * USDC));
      expect(state().creatorOwed.toString()).toBe('0');
      // The pool's creator is the default key, so no wallet's account can stand in for it.
      const noCreator = await claimCreator(chain, platform, pool, creator.address);
      expect(noCreator.code).toBe(ANCHOR.constraintTokenOwner);
    });

    it('keeps the pool open until the creator is paid', async () => {
      const root = await settledLeague();
      const proof = payoutProof(root, players[0]!.signer.address).proof;
      expectOk(await claim(chain, platform, pool, players[0]!.signer.address, 63n * USDC, proof));
      expectCode(await closePool(chain, platform, pool), 'PoolNotFinished');
      expectOk(await claimCreator(chain, platform, pool, creator.address));
      expectOk(await closePool(chain, platform, pool));
    });

    // Review finding 1 (December 2026): a creator who hands its USDC account to another key can no
    // longer stop the settlement; it delays only its own payment.
    it('cannot be used by the creator to stop a settlement', async () => {
      creator = await chain.signer();
      const creatorAta = await usdcAta(chain, platform, creator.address);
      await lockedPool(7, {
        creator: creator.address,
        creatorShareBps: 3_000,
        entryAmount: 10n * USDC,
        maxEntriesPerWallet: 1,
        minPlayers: 2,
        maxAmount: 1_000n * USDC,
      });
      const parking = await chain.signer();
      expectOk(await setTokenOwner(chain, creatorAta, creator, parking.address));

      const root = payouts([[players[0]!, 63n * USDC]]);
      expectOk(await settle(chain, platform, pool, root.root, 63n * USDC));
      const proof = payoutProof(root, players[0]!.signer.address).proof;
      expectOk(await claim(chain, platform, pool, players[0]!.signer.address, 63n * USDC, proof));
      expect(await balance(players[0]!)).toBe(63n * USDC);

      const blocked = await claimCreator(chain, platform, pool, creator.address);
      expect(blocked.code).toBe(ANCHOR.constraintTokenOwner);
      // Once the creator takes its account back, it is paid like anyone else.
      expectOk(await setTokenOwner(chain, creatorAta, parking, creator.address));
      expectOk(await claimCreator(chain, platform, pool, creator.address));
      expect(chain.token(creatorAta).amount).toBe(2_100_000n);
    });
  });
});
