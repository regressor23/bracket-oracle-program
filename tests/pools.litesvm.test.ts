import type { BN } from '@anchor-lang/core';
import type { Address } from '@solana/kit';
import { TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import type { PublicKey } from '@solana/web3.js';
import { beforeEach, describe, expect, it } from 'vitest';
import { Chain, events, PROGRAM_ID, USDC } from './support/chain.js';
import {
  ANCHOR,
  CONFIG,
  createPool,
  enter,
  entryAddress,
  expectCode,
  expectOk,
  newPlayer,
  pause,
  poolAddress,
  publicPool,
  setUpPlatform,
  vaultAddress,
  type Platform,
  type PoolParams,
} from './support/program.js';

// Stage 3, task 2: `create_pool` and `enter`.

interface PoolAccount {
  creator: PublicKey;
  rentPayer: PublicKey;
  entryAmount: BN;
  maxAmount: BN;
  rakeBps: number;
  creatorShareBps: number;
  maxEntriesPerWallet: number;
  minPlayers: number;
  lockAt: BN;
  finalAt: BN;
  rootDeadline: BN;
  settleDeadline: BN;
  status: Record<string, unknown>;
  entryCount: number;
  playerCount: number;
  totalEntered: BN;
  refunded: BN;
  paidOut: BN;
  rakeAmount: BN;
}

interface EntryAccount {
  pool: PublicKey;
  wallet: PublicKey;
  index: number;
  amount: BN;
  rentPayer: PublicKey;
}

interface ConfigAccount {
  openAmount: BN;
}

const DAY = 86_400n;
const START = 1_765_000_000n;

describe('pools', () => {
  let chain: Chain;
  let platform: Platform;

  beforeEach(async () => {
    chain = await Chain.start();
    chain.setTime(START);
    platform = await setUpPlatform(chain);
  });

  const poolOf = (params: PoolParams) =>
    chain.fetch<PoolAccount>('pool', poolAddress(params.poolId));
  const openAmount = () => chain.fetch<ConfigAccount>('config', CONFIG)!.openAmount.toString();

  /** Invariant 1 while nothing has left the vault: the vault holds exactly what was entered. */
  function expectVaultMatches(params: PoolParams) {
    const pool = poolOf(params)!;
    const vault = chain.token(vaultAddress(poolAddress(params.poolId)));
    expect(vault.amount.toString()).toBe(pool.totalEntered.toString());
  }

  describe('create_pool', () => {
    it('opens a pool with its vault, both deadlines and a reservation in the open limit', async () => {
      const params = publicPool(chain);
      const feePayerBefore = chain.lamports(platform.feePayer.address);
      const sent = await createPool(chain, platform, params);
      expectOk(sent);

      const pool = poolOf(params)!;
      expect(pool.owner).toBe(PROGRAM_ID);
      expect(pool.status).toEqual({ open: {} });
      expect(pool.entryAmount.toString()).toBe('5000000');
      expect(pool.lockAt.toString()).toBe((START + 3_600n).toString());
      expect(pool.rootDeadline.toString()).toBe((START + 3_600n + 1_800n).toString());
      expect(pool.settleDeadline.toString()).toBe(
        (START + 3n * 86_400n + 21n * 86_400n).toString(),
      );
      expect(pool.minPlayers).toBe(10);
      expect(pool.entryCount).toBe(0);
      expect(pool.rentPayer.toBase58()).toBe(platform.feePayer.address);
      expect(openAmount()).toBe((5_000n * USDC).toString());

      const vault = chain.token(vaultAddress(poolAddress(params.poolId)));
      expect(vault.programAddress).toBe(TOKEN_PROGRAM_ADDRESS);
      expect(vault.owner).toBe(poolAddress(params.poolId));
      expect(vault.mint).toBe(platform.mint);
      expect(vault.amount).toBe(0n);

      // The fee payer paid the rent and the fee; the operator paid nothing.
      expect(chain.lamports(platform.feePayer.address)).toBeLessThan(feePayerBefore);
      expect(chain.lamports(platform.operator.address)).toBe(10_000_000_000n);

      const [event] = events(sent);
      expect(event?.name).toBe('poolCreated');
      expect((event?.data['settleDeadline'] as BN).toString()).toBe(pool.settleDeadline.toString());
    });

    it('opens a league with a creator share', async () => {
      const creator = (await chain.signer()).address;
      const params = publicPool(chain, {
        creator,
        creatorShareBps: 3_000,
        maxEntriesPerWallet: 1,
        minPlayers: 2,
        maxAmount: 500n * USDC,
      });
      expectOk(await createPool(chain, platform, params));
      const pool = poolOf(params)!;
      expect(pool.creator.toBase58()).toBe(creator);
      expect(pool.creatorShareBps).toBe(3_000);
    });

    it('opens pools up to 60 days ahead with rounds of up to 45 days', async () => {
      const params = publicPool(chain, {
        lockAt: START + DAY * 60n,
        finalAt: START + DAY * 105n,
      });
      expectOk(await createPool(chain, platform, params));
    });

    it('refuses anyone but the operator', async () => {
      for (const operator of [platform.admin, platform.settler, platform.feePayer]) {
        expectCode(
          await createPool(chain, platform, publicPool(chain), { operator }),
          'NotOperator',
        );
      }
    });

    it('refuses a mint other than the config’s', async () => {
      const other = await chain.createMint(6);
      expectCode(
        await createPool(chain, platform, publicPool(chain), { mint: other }),
        'WrongMint',
      );
    });

    it('refuses new pools while paused', async () => {
      await pause(chain, platform);
      expectCode(await createPool(chain, platform, publicPool(chain)), 'ProgramPaused');
    });

    it('checks every parameter against the config and the clock', async () => {
      const creator = (await chain.signer()).address;
      const cases: [Partial<PoolParams>, string][] = [
        [{ entryAmount: 0n }, 'InvalidEntryAmount'],
        [{ entryAmount: 26n * USDC }, 'InvalidEntryAmount'],
        [{ maxAmount: 5_001n * USDC }, 'InvalidPoolLimit'],
        [{ maxAmount: 4n * USDC, minPlayers: 1 }, 'InvalidPoolLimit'],
        [{ rakeBps: 1_001 }, 'RakeAboveMax'],
        [{ creatorShareBps: 3_000 }, 'InvalidCreatorShare'],
        [{ creator, creatorShareBps: 10_001 }, 'InvalidCreatorShare'],
        [{ maxEntriesPerWallet: 0 }, 'InvalidEntriesPerWallet'],
        [{ maxEntriesPerWallet: 4 }, 'InvalidEntriesPerWallet'],
        [{ minPlayers: 0 }, 'InvalidMinPlayers'],
        [{ minPlayers: 1_001 }, 'InvalidMinPlayers'],
        [{ lockAt: START }, 'LockInPast'],
        [{ lockAt: START + 100n, finalAt: START + 99n }, 'FinalBeforeLock'],
        // Review findings 2 and 4 (December 2026).
        [{ creator, creatorShareBps: 3_001 }, 'CreatorShareAboveMax'],
        [{ creator: platform.operator.address, creatorShareBps: 3_000 }, 'CreatorIsRole'],
        [{ creator: platform.settler.address }, 'CreatorIsRole'],
        [{ creator: platform.admin.address }, 'CreatorIsRole'],
        [{ lockAt: START + DAY * 60n + 1n, finalAt: START + DAY * 61n }, 'LockTooFar'],
        [{ lockAt: START + DAY, finalAt: START + DAY * 46n + 1n }, 'RoundTooLong'],
      ];
      for (const [changes, error] of cases) {
        expectCode(await createPool(chain, platform, publicPool(chain, changes)), error);
      }
      expect(openAmount()).toBe('0');
    });

    it('keeps the limits of all open pools within $20,000', async () => {
      for (let i = 0; i < 4; i += 1) {
        expectOk(await createPool(chain, platform, publicPool(chain)));
      }
      expect(openAmount()).toBe((20_000n * USDC).toString());
      expectCode(
        await createPool(
          chain,
          platform,
          publicPool(chain, { maxAmount: 1n * USDC, minPlayers: 1, entryAmount: 1n * USDC }),
        ),
        'OpenLimitReached',
      );
    });

    it('never opens the same pool twice', async () => {
      const params = publicPool(chain);
      expectOk(await createPool(chain, platform, params));
      const again = await createPool(chain, platform, { ...params, entryAmount: 1n * USDC });
      expect(again.ok).toBe(false);
      expect(poolOf(params)!.entryAmount.toString()).toBe('5000000');
      expect(openAmount()).toBe((5_000n * USDC).toString());
    });
  });

  describe('enter', () => {
    let params: PoolParams;
    let pool: Address;

    beforeEach(async () => {
      params = publicPool(chain);
      pool = poolAddress(params.poolId);
      expectOk(await createPool(chain, platform, params));
    });

    it('moves the entry fee into the vault; the player needs no SOL', async () => {
      const player = await newPlayer(chain, platform);
      const sent = await enter(chain, platform, pool, player, 0);
      expectOk(sent);

      expect(chain.token(player.usdc).amount).toBe(95n * USDC);
      expect(chain.token(vaultAddress(pool)).amount).toBe(5n * USDC);
      expect(chain.lamports(player.signer.address)).toBe(0n);

      const entry = chain.fetch<EntryAccount>(
        'entry',
        entryAddress(pool, player.signer.address, 0),
      )!;
      expect(entry.wallet.toBase58()).toBe(player.signer.address);
      expect(entry.pool.toBase58()).toBe(pool);
      expect(entry.index).toBe(0);
      expect(entry.amount.toString()).toBe('5000000');
      expect(entry.rentPayer.toBase58()).toBe(platform.feePayer.address);

      const state = poolOf(params)!;
      expect(state.entryCount).toBe(1);
      expect(state.playerCount).toBe(1);
      expect(state.totalEntered.toString()).toBe('5000000');
      expectVaultMatches(params);

      const [event] = events(sent);
      expect(event?.name).toBe('entered');
      expect(event?.data['index']).toBe(0);
    });

    it('takes up to three entries per wallet, in order, and counts the wallet once', async () => {
      const player = await newPlayer(chain, platform);
      for (const index of [0, 1, 2]) {
        expectOk(await enter(chain, platform, pool, player, index));
      }
      expectCode(await enter(chain, platform, pool, player, 3), 'TooManyEntries');

      const state = poolOf(params)!;
      expect(state.entryCount).toBe(3);
      expect(state.playerCount).toBe(1);
      expect(chain.token(player.usdc).amount).toBe(85n * USDC);
      expectVaultMatches(params);
    });

    it('counts every wallet as one player', async () => {
      for (let i = 0; i < 4; i += 1) {
        expectOk(await enter(chain, platform, pool, await newPlayer(chain, platform), 0));
      }
      const state = poolOf(params)!;
      expect(state.playerCount).toBe(4);
      expect(state.entryCount).toBe(4);
      expectVaultMatches(params);
    });

    it('refuses a wallet’s entries out of order', async () => {
      const player = await newPlayer(chain, platform);
      // Entry 1 without entry 0: the previous entry does not exist.
      const skipped = await enter(chain, platform, pool, player, 1);
      expect(skipped.ok).toBe(false);
      expect(skipped.code).toBe(ANCHOR.accountNotInitialized);
      // Entry 1 without naming the previous entry at all.
      expectOk(await enter(chain, platform, pool, player, 0));
      expectCode(
        await enter(chain, platform, pool, player, 1, { previous: null }),
        'EntryOutOfOrder',
      );
      expect(poolOf(params)!.entryCount).toBe(1);
    });

    it('never takes the same entry twice', async () => {
      const player = await newPlayer(chain, platform);
      expectOk(await enter(chain, platform, pool, player, 0));
      const again = await enter(chain, platform, pool, player, 0);
      expect(again.ok).toBe(false);
      expect(chain.token(player.usdc).amount).toBe(95n * USDC);
      expect(poolOf(params)!.entryCount).toBe(1);
    });

    it('closes entries at lock time to the second', async () => {
      const early = await newPlayer(chain, platform);
      chain.setTime(params.lockAt - 1n);
      expectOk(await enter(chain, platform, pool, early, 0));

      chain.setTime(params.lockAt);
      const late = await newPlayer(chain, platform);
      expectCode(await enter(chain, platform, pool, late, 0), 'EntriesClosed');
      expect(chain.token(late.usdc).amount).toBe(100n * USDC);
    });

    it('refuses entries while paused', async () => {
      await pause(chain, platform);
      expectCode(
        await enter(chain, platform, pool, await newPlayer(chain, platform), 0),
        'ProgramPaused',
      );
    });

    it('refuses an entry that would take the pool above its limit', async () => {
      const small = publicPool(chain, { maxAmount: 10n * USDC, minPlayers: 2 });
      const smallPool = poolAddress(small.poolId);
      expectOk(await createPool(chain, platform, small));
      expectOk(await enter(chain, platform, smallPool, await newPlayer(chain, platform), 0));
      expectOk(await enter(chain, platform, smallPool, await newPlayer(chain, platform), 0));
      expectCode(
        await enter(chain, platform, smallPool, await newPlayer(chain, platform), 0),
        'PoolFull',
      );
      expectVaultMatches(small);
    });

    it('takes only USDC from the player’s own account into this pool’s vault', async () => {
      const player = await newPlayer(chain, platform);
      const otherMint = await chain.createMint(6);
      const wrongMint = await chain.createTokenAccount(
        player.signer.address,
        otherMint,
        100n * USDC,
      );
      const someoneElse = await newPlayer(chain, platform);

      expectCode(
        await enter(chain, platform, pool, player, 0, { playerToken: wrongMint, mint: otherMint }),
        'WrongMint',
      );
      const foreignMint = await enter(chain, platform, pool, player, 0, { playerToken: wrongMint });
      expect(foreignMint.code).toBe(ANCHOR.constraintTokenMint);
      const notTheirs = await enter(chain, platform, pool, player, 0, {
        playerToken: someoneElse.usdc,
      });
      expect(notTheirs.code).toBe(ANCHOR.constraintTokenOwner);

      const other = publicPool(chain);
      expectOk(await createPool(chain, platform, other));
      const otherVault = await enter(chain, platform, pool, player, 0, {
        vault: vaultAddress(poolAddress(other.poolId)),
      });
      expect(otherVault.code).toBe(ANCHOR.constraintSeeds);

      expect(chain.token(player.usdc).amount).toBe(100n * USDC);
      expect(chain.token(someoneElse.usdc).amount).toBe(100n * USDC);
      expect(poolOf(params)!.entryCount).toBe(0);
    });

    it('fails without enough USDC and leaves nothing behind', async () => {
      const poor = await newPlayer(chain, platform, 4n);
      const sent = await enter(chain, platform, pool, poor, 0);
      expect(sent.ok).toBe(false);
      expect(chain.fetch('entry', entryAddress(pool, poor.signer.address, 0))).toBeNull();
      expect(poolOf(params)!.entryCount).toBe(0);
    });
  });
});
