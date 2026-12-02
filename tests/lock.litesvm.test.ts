import type { BN } from '@anchor-lang/core';
import type { Address, KeyPairSigner } from '@solana/kit';
import { beforeEach, describe, expect, it } from 'vitest';
import { Chain, events, USDC } from './support/chain.js';
import {
  ANCHOR,
  CONFIG,
  createPool,
  enter,
  entryAddress,
  expectCode,
  expectOk,
  lockPool,
  newPlayer,
  pause,
  poolAddress,
  publicPool,
  refund,
  setUpPlatform,
  usdcAta,
  vaultAddress,
  voidPool,
  type Platform,
  type Player,
  type PoolParams,
} from './support/program.js';

// Stage 3, task 3: `lock`, `void` and `refund`.

interface PoolAccount {
  status: Record<string, unknown>;
  entriesRoot: number[];
  totalEntered: BN;
  refunded: BN;
  rakeAmount: BN;
  rootDeadline: BN;
  settleDeadline: BN;
}

const START = 1_765_000_000n;
const ROOT = new Uint8Array(32).fill(9);

describe('lock, void and refund', () => {
  let chain: Chain;
  let platform: Platform;
  let params: PoolParams;
  let pool: Address;
  let players: Player[];
  let stranger: KeyPairSigner;

  /** A $5 pool with a minimum of `minPlayers` and `count` players, one entry each. */
  async function openPool(minPlayers: number, count: number) {
    params = publicPool(chain, { minPlayers });
    pool = poolAddress(params.poolId);
    expectOk(await createPool(chain, platform, params));
    players = [];
    for (let i = 0; i < count; i += 1) {
      const player = await newPlayer(chain, platform);
      expectOk(await enter(chain, platform, pool, player, 0));
      players.push(player);
    }
  }

  beforeEach(async () => {
    chain = await Chain.start();
    chain.setTime(START);
    platform = await setUpPlatform(chain);
    stranger = await chain.signer();
  });

  const state = () => chain.fetch<PoolAccount>('pool', pool)!;
  const openAmount = () => chain.fetch<{ openAmount: BN }>('config', CONFIG)!.openAmount.toString();
  const atLock = () => chain.setTime(params.lockAt);

  describe('lock', () => {
    it('records the root and closes the pool to entries', async () => {
      await openPool(2, 3);
      atLock();
      const sent = await lockPool(chain, platform, pool, ROOT);
      expectOk(sent);

      expect(state().status).toEqual({ locked: {} });
      expect(state().entriesRoot).toEqual(Array.from(ROOT));
      const [event] = events(sent);
      expect(event?.name).toBe('poolLocked');
      expect(event?.data['entryCount']).toBe(3);
      // The reservation stays until the pool is settled or voided.
      expect(openAmount()).toBe((5_000n * USDC).toString());

      chain.setTime(params.lockAt - 10n);
      const late = await newPlayer(chain, platform);
      expectCode(await enter(chain, platform, pool, late, 0), 'PoolNotOpen');
    });

    it('voids the pool instead when it has fewer players than its minimum', async () => {
      await openPool(10, 9);
      atLock();
      const sent = await lockPool(chain, platform, pool, ROOT);
      expectOk(sent);

      expect(state().status).toEqual({ voided: {} });
      expect(state().entriesRoot).toEqual(new Array(32).fill(0));
      expect(openAmount()).toBe('0');
      const [event] = events(sent);
      expect(event?.name).toBe('poolVoided');
      expect(event?.data['reason']).toEqual({ tooFewPlayers: {} });
    });

    it('may come before lock time, when the schedule moves forward', async () => {
      await openPool(1, 1);
      chain.setTime(params.lockAt - 600n);
      expectOk(await lockPool(chain, platform, pool, ROOT));
      expect(state().status).toEqual({ locked: {} });
    });

    // Review finding 5 (December 2026): an entry that lands between the backend's snapshot and
    // `lock` must not be left out of the entries root.
    it('refuses a root built from other entries than the pool holds', async () => {
      await openPool(1, 2);
      chain.setTime(params.lockAt - 600n);
      const late = await newPlayer(chain, platform);
      expectOk(await enter(chain, platform, pool, late, 0));
      const stale = await lockPool(chain, platform, pool, ROOT, platform.operator, {
        entryCount: 2,
        totalEntered: 10n * USDC,
      });
      expectCode(stale, 'EntriesMismatch');
      const wrongTotal = await lockPool(chain, platform, pool, ROOT, platform.operator, {
        entryCount: 3,
        totalEntered: 10n * USDC,
      });
      expectCode(wrongTotal, 'EntriesMismatch');
      const wrongCount = await lockPool(chain, platform, pool, ROOT, platform.operator, {
        entryCount: 2,
        totalEntered: 15n * USDC,
      });
      expectCode(wrongCount, 'EntriesMismatch');
      expectOk(
        await lockPool(chain, platform, pool, ROOT, platform.operator, {
          entryCount: 3,
          totalEntered: 15n * USDC,
        }),
      );
    });

    // Review finding 5: before lock time a pool that is still filling cannot be voided by the
    // operator through `lock`; only the settler may cancel it early.
    it('voids a pool short of players only from lock time on', async () => {
      await openPool(10, 9);
      chain.setTime(params.lockAt - 1n);
      expectCode(await lockPool(chain, platform, pool, ROOT), 'TooEarlyToVoid');
      expect(state().status).toEqual({ open: {} });
      atLock();
      expectOk(await lockPool(chain, platform, pool, ROOT));
      expect(state().status).toEqual({ voided: {} });
    });

    it('is refused from 30 minutes after lock time', async () => {
      await openPool(1, 1);
      chain.setTime(params.lockAt + 1_800n);
      expectCode(await lockPool(chain, platform, pool, ROOT), 'RootDeadlinePassed');
      chain.setTime(params.lockAt + 1_799n);
      expectOk(await lockPool(chain, platform, pool, ROOT));
    });

    it('refuses anyone but the operator, a second lock and an empty root', async () => {
      await openPool(1, 1);
      atLock();
      for (const by of [platform.settler, platform.admin, stranger]) {
        expectCode(await lockPool(chain, platform, pool, ROOT, by), 'NotOperator');
      }
      expectCode(await lockPool(chain, platform, pool, new Uint8Array(32)), 'EmptyEntriesRoot');
      expectOk(await lockPool(chain, platform, pool, ROOT));
      expectCode(await lockPool(chain, platform, pool, ROOT), 'PoolNotOpen');
    });

    it('still works while the program is paused', async () => {
      await openPool(1, 1);
      await pause(chain, platform);
      atLock();
      expectOk(await lockPool(chain, platform, pool, ROOT));
    });
  });

  describe('void', () => {
    it('lets the settler void an open or a locked pool at any time', async () => {
      await openPool(1, 1);
      const sent = await voidPool(chain, pool, platform.settler);
      expectOk(sent);
      expect(state().status).toEqual({ voided: {} });
      expect(openAmount()).toBe('0');
      expect(events(sent)[0]?.data['reason']).toEqual({ settler: {} });

      await openPool(1, 1);
      atLock();
      expectOk(await lockPool(chain, platform, pool, ROOT));
      expectOk(await voidPool(chain, pool, platform.settler));
      expect(state().status).toEqual({ voided: {} });
    });

    it('lets anyone void an open pool once its root is 30 minutes late', async () => {
      await openPool(1, 1);
      chain.setTime(params.lockAt + 1_799n);
      expectCode(await voidPool(chain, pool, stranger), 'VoidNotAllowed');
      expectCode(await voidPool(chain, pool, platform.operator), 'VoidNotAllowed');

      chain.setTime(params.lockAt + 1_800n);
      const sent = await voidPool(chain, pool, stranger);
      expectOk(sent);
      expect(events(sent)[0]?.data['reason']).toEqual({ rootTimeout: {} });
      expect(openAmount()).toBe('0');
    });

    it('lets anyone void a locked pool 21 days after the scheduled final', async () => {
      await openPool(1, 1);
      atLock();
      expectOk(await lockPool(chain, platform, pool, ROOT));
      const deadline = params.finalAt + 21n * 86_400n;
      expect(state().settleDeadline.toString()).toBe(deadline.toString());

      chain.setTime(deadline - 1n);
      expectCode(await voidPool(chain, pool, stranger), 'VoidNotAllowed');
      chain.setTime(deadline);
      const sent = await voidPool(chain, pool, stranger);
      expectOk(sent);
      expect(events(sent)[0]?.data['reason']).toEqual({ settleTimeout: {} });
    });

    it('never voids a pool twice, and still works while paused', async () => {
      await openPool(1, 1);
      await pause(chain, platform);
      expectOk(await voidPool(chain, pool, platform.settler));
      expectCode(await voidPool(chain, pool, platform.settler), 'PoolNotVoidable');
      expect(openAmount()).toBe('0');
    });
  });

  describe('refund', () => {
    beforeEach(async () => {
      await openPool(10, 3);
      // A second entry for the first player.
      expectOk(await enter(chain, platform, pool, players[0]!, 1));
      atLock();
      expectOk(await lockPool(chain, platform, pool, ROOT));
      expect(state().status).toEqual({ voided: {} });
    });

    it('pays every entry back to its wallet and the rent back to the fee payer', async () => {
      const feePayerBefore = chain.lamports(platform.feePayer.address);
      const entries: [Player, number][] = [
        [players[0]!, 0],
        [players[0]!, 1],
        [players[1]!, 0],
        [players[2]!, 0],
      ];
      for (const [player, index] of entries) {
        const sent = await refund(chain, platform, pool, player.signer.address, index, {
          sender: stranger,
        });
        expectOk(sent);
        expect(events(sent)[0]?.name).toBe('refunded');
        expect(chain.fetch('entry', entryAddress(pool, player.signer.address, index))).toBeNull();
      }

      for (const [i, player] of players.entries()) {
        const ata = await usdcAta(chain, platform, player.signer.address);
        expect(chain.token(ata).amount).toBe((i === 0 ? 10n : 5n) * USDC);
      }
      expect(chain.token(vaultAddress(pool)).amount).toBe(0n);
      expect(state().refunded.toString()).toBe(state().totalEntered.toString());
      expect(state().rakeAmount.toString()).toBe('0');
      // The stranger paid the fees; all four entries' rent came back to the fee payer.
      expect(chain.lamports(platform.feePayer.address)).toBeGreaterThan(feePayerBefore);
    });

    it('never pays an entry twice', async () => {
      const wallet = players[1]!.signer.address;
      expectOk(await refund(chain, platform, pool, wallet, 0));
      const again = await refund(chain, platform, pool, wallet, 0);
      expect(again.ok).toBe(false);
      expect(again.code).toBe(ANCHOR.accountNotInitialized);
      const ata = await usdcAta(chain, platform, wallet);
      expect(chain.token(ata).amount).toBe(5n * USDC);
    });

    it('pays only into the entry wallet’s own USDC account', async () => {
      const wallet = players[1]!.signer.address;
      const thief = await usdcAta(chain, platform, stranger.address);
      const sent = await refund(chain, platform, pool, wallet, 0, { walletToken: thief });
      expect(sent.ok).toBe(false);
      expect(sent.code).toBe(ANCHOR.constraintTokenOwner);
      // Even the wallet's own account that is not its associated account is refused.
      const side = await chain.createTokenAccount(wallet, platform.mint);
      const other = await refund(chain, platform, pool, wallet, 0, { walletToken: side });
      expect(other.ok).toBe(false);
      expect(other.code).toBe(ANCHOR.constraintAssociated);
      expect(chain.token(thief).amount).toBe(0n);
      expect(chain.token(vaultAddress(pool)).amount).toBe(20n * USDC);
    });

    it('sends the rent only to whoever paid it', async () => {
      const sent = await refund(chain, platform, pool, players[1]!.signer.address, 0, {
        rentPayer: stranger.address,
      });
      expect(sent.ok).toBe(false);
      expect(sent.code).toBe(ANCHOR.constraintHasOne);
    });

    it('still works while the program is paused', async () => {
      await pause(chain, platform);
      expectOk(await refund(chain, platform, pool, players[2]!.signer.address, 0));
    });
  });

  it('refuses refunds from a pool that is open or locked', async () => {
    await openPool(1, 1);
    const wallet = players[0]!.signer.address;
    expectCode(await refund(chain, platform, pool, wallet, 0), 'PoolNotVoided');
    atLock();
    expectOk(await lockPool(chain, platform, pool, ROOT));
    expectCode(await refund(chain, platform, pool, wallet, 0), 'PoolNotVoided');
    expect(chain.token(vaultAddress(pool)).amount).toBe(5n * USDC);
  });
});
