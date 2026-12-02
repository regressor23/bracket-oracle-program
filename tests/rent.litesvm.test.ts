import { payoutProof, payoutsRoot, type PayoutsRoot } from '@bracket-oracle/engine';
import type { Address, KeyPairSigner } from '@solana/kit';
import { beforeEach, describe, expect, it } from 'vitest';
import { Chain, events, USDC } from './support/chain.js';
import {
  ANCHOR,
  claim,
  claimAddress,
  closePool,
  createPool,
  enter,
  entryAddress,
  expectCode,
  expectOk,
  lockPool,
  newPlayer,
  poolAddress,
  publicPool,
  reclaimRent,
  setUpPlatform,
  settle,
  vaultAddress,
  voidPool,
  type Platform,
  type Player,
} from './support/program.js';

// Stage 3, decision of 2 December 2026: `reclaim_rent` gives back the rent of the entries and
// claim records of a closed pool, and of the entries of a settled one (review finding 3).

const START = 1_765_000_000n;

describe('reclaim_rent', () => {
  let chain: Chain;
  let platform: Platform;
  let pool: Address;
  let players: Player[];
  let root: PayoutsRoot;
  let stranger: KeyPairSigner;

  /** A pool of three players, settled with two winners who both claimed. */
  async function claimedPool(id?: Partial<Parameters<typeof publicPool>[1]>) {
    const params = publicPool(chain, { minPlayers: 1, ...id });
    const at = poolAddress(params.poolId);
    expectOk(await createPool(chain, platform, params));
    const entrants: Player[] = [];
    for (let i = 0; i < 3; i += 1) {
      const player = await newPlayer(chain, platform);
      expectOk(await enter(chain, platform, at, player, 0));
      entrants.push(player);
    }
    chain.setTime(params.lockAt);
    expectOk(await lockPool(chain, platform, at));
    const paid = payoutsRoot([
      { pool: at, wallet: entrants[0]!.signer.address, amount: (9n * USDC).toString() },
      { pool: at, wallet: entrants[1]!.signer.address, amount: 4_500_000n.toString() },
    ]);
    expectOk(await settle(chain, platform, at, paid.root, 13_500_000n));
    for (const [player, amount] of [
      [entrants[0]!, 9n * USDC],
      [entrants[1]!, 4_500_000n],
    ] as const) {
      const proof = payoutProof(paid, player.signer.address).proof;
      expectOk(await claim(chain, platform, at, player.signer.address, amount, proof));
    }
    chain.setTime(START);
    return { at, entrants, paid };
  }

  beforeEach(async () => {
    chain = await Chain.start();
    chain.setTime(START);
    platform = await setUpPlatform(chain);
    stranger = await chain.signer();
    ({ at: pool, entrants: players, paid: root } = await claimedPool());
  });

  it('gives every entry’s and claim record’s rent back to the fee payer once the pool is closed', async () => {
    expectOk(await closePool(chain, platform, pool));
    const accounts = [
      ...players.map((p) => ({ entry: entryAddress(pool, p.signer.address, 0) })),
      { claimStatus: claimAddress(pool, players[0]!.signer.address) },
      { claimStatus: claimAddress(pool, players[1]!.signer.address) },
    ];
    for (const target of accounts) {
      const address =
        (target as { entry?: Address }).entry ?? (target as { claimStatus: Address }).claimStatus;
      const rent = chain.lamports(address);
      const before = chain.lamports(platform.feePayer.address);
      const sent = await reclaimRent(chain, platform, pool, { ...target, sender: stranger });
      expectOk(sent);
      expect(chain.svm.getAccount(address).exists).toBe(false);
      expect(chain.lamports(platform.feePayer.address)).toBe(before + rent);
      expect(events(sent)[0]?.name).toBe('rentReclaimed');
    }
  });

  it('gives an entry’s rent back once the pool is settled, a claim record’s only once it is closed', async () => {
    // The pool is settled, not closed: entries are spent, claim records still stop a second claim.
    const entry = entryAddress(pool, players[2]!.signer.address, 0);
    const before = chain.lamports(platform.feePayer.address);
    const rent = chain.lamports(entry);
    expectOk(await reclaimRent(chain, platform, pool, { entry, sender: stranger }));
    expect(chain.lamports(platform.feePayer.address)).toBe(before + rent);

    const claimStatus = claimAddress(pool, players[0]!.signer.address);
    expectCode(await reclaimRent(chain, platform, pool, { claimStatus }), 'PoolNotClosed');
    expect(chain.svm.getAccount(claimStatus).exists).toBe(true);
  });

  it('keeps the entries of open, locked and voided pools', async () => {
    const params = publicPool(chain, { minPlayers: 1 });
    const at = poolAddress(params.poolId);
    expectOk(await createPool(chain, platform, params));
    const player = await newPlayer(chain, platform);
    expectOk(await enter(chain, platform, at, player, 0));
    const entry = entryAddress(at, player.signer.address, 0);
    expectCode(await reclaimRent(chain, platform, at, { entry }), 'PoolNotClosed');
    chain.setTime(params.lockAt);
    expectOk(await lockPool(chain, platform, at));
    expectCode(await reclaimRent(chain, platform, at, { entry }), 'PoolNotClosed');
    // A voided pool still owes the refund that this entry records.
    expectOk(await voidPool(chain, at, platform.settler));
    expectCode(await reclaimRent(chain, platform, at, { entry }), 'PoolNotClosed');
    expect(chain.svm.getAccount(entry).exists).toBe(true);
  });

  it('closes exactly one account per call, once', async () => {
    expectOk(await closePool(chain, platform, pool));
    const entry = entryAddress(pool, players[0]!.signer.address, 0);
    const claimStatus = claimAddress(pool, players[0]!.signer.address);
    expectCode(await reclaimRent(chain, platform, pool, {}), 'ReclaimOneAccount');
    expectCode(
      await reclaimRent(chain, platform, pool, { entry, claimStatus }),
      'ReclaimOneAccount',
    );
    expectOk(await reclaimRent(chain, platform, pool, { entry }));
    expect((await reclaimRent(chain, platform, pool, { entry })).ok).toBe(false);
  });

  it('sends the rent only to whoever paid it, and only for accounts of this pool', async () => {
    expectOk(await closePool(chain, platform, pool));
    const entry = entryAddress(pool, players[0]!.signer.address, 0);
    const wrongPayer = await reclaimRent(chain, platform, pool, {
      entry,
      rentPayer: stranger.address,
    });
    expect(wrongPayer.code).toBe(ANCHOR.constraintHasOne);

    // An entry of another pool, still open for claims, named with this closed pool.
    const other = await claimedPool();
    const foreign = await reclaimRent(chain, platform, pool, {
      entry: entryAddress(other.at, other.entrants[2]!.signer.address, 0),
    });
    expect(foreign.ok).toBe(false);
    expect(
      chain.svm.getAccount(entryAddress(other.at, other.entrants[2]!.signer.address, 0)).exists,
    ).toBe(true);
  });

  it('never reopens a claim: the closed pool pays nothing more', async () => {
    expectOk(await closePool(chain, platform, pool));
    const winner = players[0]!;
    expectOk(
      await reclaimRent(chain, platform, pool, {
        claimStatus: claimAddress(pool, winner.signer.address),
      }),
    );
    const proof = payoutProof(root, winner.signer.address).proof;
    // The claim record is gone, but so is the closed pool's vault: nothing can be paid again.
    const again = await claim(chain, platform, pool, winner.signer.address, 9n * USDC, proof);
    expect(again.ok).toBe(false);
    expect(again.code).toBe(ANCHOR.accountNotInitialized);
    expect(chain.svm.getAccount(vaultAddress(pool)).exists).toBe(false);
  });
});
