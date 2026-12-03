# Bracket Oracle

**Call a whole CS2, Dota 2 or LoL bracket before the first match, and prove you did.** Every bracket
is signed by the player's Solana wallet and sealed on Solana at lock. Prize pools in USDC will be
held by the open-source Anchor program in this repository, not by us.

<p align="center">
  <img src="https://raw.githubusercontent.com/regressor23/bracket-oracle-media/main/demo/bracket-oracle-demo.gif" width="260" alt="Filling the playoff bracket of a CS2 Major on a phone: quarterfinals, semifinals, the final and its exact score">
</p>

## Why it exists

Fans already call whole tournament brackets: in group chats, screenshots and spreadsheets. Once
friends put something at stake, two things break. Nobody can prove when a bracket was made, or that
it wasn't edited after the first match. And someone has to hold the prize pot while everyone else
trusts them.

## How it works for a player

1. Pick a round: the group stage is one round, the playoffs another. A round takes about two
   minutes on a phone.
2. Save the bracket. Your wallet signs it: free, no transaction. Sign-in with email or Google comes
   with an embedded wallet.
3. Five minutes before the first match the round locks. Every bracket goes into one merkle root
   written to Solana, and a card under the round checks, in your own browser, that yours is in it.
4. Points update on a live leaderboard as each series is confirmed.
5. Next, USDC pools: entry fees sit in a vault owned by the program, winners claim with a merkle
   proof, and if we miss a deadline anyone can cancel the pool so every player takes their entry
   back.

Live now: a free test on the CS2 Major in Singapore, 2–13 December 2026, at
https://bracket-oracleweb-staging.up.railway.app.

## Who it's for

Fans of tier-1 esports, and the streamers who run leagues for their chats. These events draw
millions of live viewers: more than 2.75 million at the peak of the IEM Cologne Major 2026
([CGMagazine](https://www.cgmagonline.com/?p=1181892)), about 1.8 million at The International 2026
([Esports Charts, via Esports.ru](https://esports.ru/dota-2/news/ti2026-zanyal-top7-po-zritelyam/)).
Co-streamers carried about half of the watch time of The International 2025
([Vox Booster](https://voxbooster.com/blog/dota-2-statistics-2026)), so a streamer's league is the
way in.

## This repository

This repository is public on purpose: everything needed to check a pool's result without trusting
us lives here.

| Path                      | What                                                                                               |
| ------------------------- | -------------------------------------------------------------------------------------------------- |
| `programs/bracket_oracle` | Anchor program that holds pool funds and settles them by merkle root                               |
| `packages/engine`         | Canonical JSON, hashing and [format templates](packages/engine/formats); scoring and payouts next  |
| `packages/verify`         | `bracket-oracle-verify` CLI: recompute hashes, formats, roots, payouts, anchors and seals yourself |
| `packages/anchor`         | `bracket-oracle-anchor` CLI: anchor a contest's entries root on Solana as an SPL Memo              |
| `tests`                   | Integration tests that run the program in LiteSVM and on a local validator                         |

## How verification will work

1. Every saved bracket is canonical JSON signed by the player; its SHA-256 is the receipt.
2. At lock, the program records the merkle root of all brackets in the pool.
3. After the round, the engine in this repository scores every bracket from public results and
   computes payouts; the program records the payouts root, settled by a 2-of-3 multisig.
4. Anyone can download the published JSON, run `bracket-oracle-verify`, and compare both roots
   with the values on-chain.

Status: stage 3 in progress since 2 December 2026. All fourteen instructions are in place, fuzzed
and built verifiably, and three independent reviews have read the program; their findings and the
fixes are in [docs/reviews/2026-12-stage3](docs/reviews/2026-12-stage3/README.md). The devnet run
follows; until then devnet still runs the stage 0 skeleton. The full reference — accounts, every
check and error, invariants — is in [docs/program.md](docs/program.md).

## The program so far

| Instruction         | Signed by                                           | What it does                                                                                                                                                                                                                                                                                            |
| ------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `initialize_config` | the program's upgrade authority, once               | records the roles, the USDC mint (classic SPL Token, 6 decimals) and the limits                                                                                                                                                                                                                         |
| `update_config`     | admin: a Squads multisig with a timelock            | changes the settler, operator, treasury, limits or the pause; never the admin or the mint                                                                                                                                                                                                               |
| `pause`             | settler: a Squads multisig 2 of 3, no timelock      | stops new pools and entries at once; only the admin lifts the pause                                                                                                                                                                                                                                     |
| `create_pool`       | operator (the backend's key)                        | opens a USDC pool and its vault; entry fee, limit, rake, creator share, entries per wallet, minimum of players, lock and final are fixed for good                                                                                                                                                       |
| `enter`             | the player, with the platform's fee payer           | moves one entry fee into the pool's vault before lock; up to three entries per wallet, numbered in order; the player needs no SOL                                                                                                                                                                       |
| `lock`              | operator                                            | records the entries root before lock time + 30 minutes, naming the entry count and total it was built from; from lock time on, with fewer players than the pool's minimum, it voids the pool instead                                                                                                    |
| `void`              | settler at any time; anyone after a missed deadline | voids an open or locked pool and releases its reservation in the open limit                                                                                                                                                                                                                             |
| `refund`            | anyone                                              | pays one entry of a voided pool back to the USDC associated account of its wallet and closes the entry; the rent goes back to whoever paid it                                                                                                                                                           |
| `settle`            | settler: a Squads multisig 2 of 3                   | records the payouts root of a locked pool before the scheduled final + 21 days; the program computes the rake (⌊entries × rake / 10,000⌋) and accepts the root only if payouts + rake = entries exactly; the treasury's part goes to the rake vault, a league creator's share waits in the pool's vault |
| `claim`             | anyone, with the platform's fee payer               | pays a wallet its amount from a settled pool against a merkle proof of its payout leaf, once, into the wallet's own USDC account                                                                                                                                                                        |
| `claim_creator`     | anyone                                              | pays a settled league's creator its share of the rake, once, into the creator's own USDC account; a creator who cannot be paid holds up only this payment, never the settlement                                                                                                                         |
| `withdraw_fees`     | treasury: the admin multisig's vault                | moves rake from the rake vault to the treasury's own USDC account                                                                                                                                                                                                                                       |
| `close`             | operator                                            | once every payout and the creator's share are paid, or every entry refunded, closes the pool's vault (anything left in it goes to the rake vault, the rent to whoever paid it) and marks the pool Closed; the pool account stays as the public record of both roots, so its id can never be reused      |
| `reclaim_rent`      | anyone                                              | closes one entry of a settled or closed pool, or one claim record of a closed pool, and sends its rent back to whoever paid it: a settled pool never refunds, and a closed one pays nothing more                                                                                                        |

The operator is the backend's hot key: it can create and lock pools but holds no other role and
never chooses where money goes — creator shares are capped at the config's limit (30% of the rake)
and no role key can be a creator. Limits at launch: $25 per entry, $5,000 per pool, $20,000 across
open and locked pools; every such pool reserves its whole limit against the $20,000 until it is
settled or voided.
Deadlines are fixed in the code (`constants.rs`): the entries root must reach the pool within
30 minutes of lock, and settlement must happen within 21 days of the scheduled final; after either
deadline anyone can void the pool and every player takes their entry back. A pool locks at most
60 days after it opens and its final is at most 45 days after lock. The pause stops only new pools
and entries: lock, void, refunds, settlement, claims, creator payments, rake withdrawal and closing
always work. Payout leaves and
their proofs are described in [packages/engine/roots](packages/engine/roots/README.md#payout-leaves);
the engine, the program and a Python script reproduce the same test vectors.

## Anchoring entries roots today

Until stage 3 records the entries root inside a pool account, the root of every contest is anchored
on Solana devnet right after lock, as one SPL Memo transaction signed by the platform key:

```text
bracket-oracle:entries-root:v1:<contest>:<root>:<count>
```

The memo format lives in the engine (`entriesRootMemo`, `parseEntriesRootMemo`). Anyone can read
an anchored root back and compare it with the values the platform reports:

```bash
# anchored.json: { "signature": "<transaction>", "contest": "<id>", "root": "<hex>", "count": <n> }
node packages/verify/dist/cli.js onchain anchored.json
```

The command reads the transaction from devnet (or from `"rpc"`), checks that it succeeded and who
signed it (`"signer"`), and compares root, contest and entry count. Given `"leaves"` instead, it
recomputes the root from them. The leaves of live rounds are not published yet; they will be, with
the USDC pools of stage 3. Until then the whole round trip, leaves included, runs in CI on a local
validator (`tests/anchor-root.test.ts`).

Since December 2026 the platform's worker anchors every root right after lock, with its own devnet
key, and records the transaction (see «Sealed on Solana» below). The first roots were anchored by
hand from Actions → **Anchor entries root**, with the contest id, root and entry count the platform
recorded at lock; the job signs with the devnet deployer key and reads the root back with the
verify CLI. That workflow stays as a fallback. Locally:

```bash
node packages/anchor/dist/cli.js --leaves leaves.json --dry-run          # print the memo
node packages/anchor/dist/cli.js --contest <id> --root <hex> --count <n> \
  --keypair ~/.config/solana/devnet.json --rpc https://api.devnet.solana.com
```

## Sealed on Solana — Solana hackathon, 1–8 December 2026

Bracket Oracle's entry to the Solana Foundation hackathon «Perps and Prediction Markets». After a
round locks, every player can check that their bracket is in a root the platform wrote to Solana
before the first match, and that nobody changed it afterwards, us included.

**What a player sees.** Below a locked round, a «Sealed on Solana» card runs three checks in the
player's browser with this repository's engine:

1. **Your bracket is the one your wallet signed**: the prediction document hashes to the leaf.
2. **Your bracket is in the round's root**: the leaf, hashed in the browser, folds with its merkle
   proof to the root.
3. **The root is on Solana devnet**: the anchor transaction carries
   `bracket-oracle:entries-root:v1:<contest>:<root>:<count>` for that root and count.

The card links to the transaction in Solana Explorer and offers the receipt as JSON, which anyone
can check without the app:

```bash
node packages/verify/dist/cli.js seal receipt.json   # reads the transaction from devnet itself
```

**Built from 1 December 2026**

- Engine 0.8.0 (this repository):
  - `checkRoundSeal` — the three checks above, used by the app's card and by the CLI;
  - `createAnchorer` — how the platform anchors roots: idempotent, it records a memo already sent
    instead of sending another, and refuses any cluster but devnet;
  - `memoTexts` — reads memo fields from RPC answers.
- `bracket-oracle-verify seal` (this repository) — checks a receipt end to end and reads the anchor
  from the chain rather than taking the platform's word for it.
- In the private app (Next.js, Fastify, BullMQ):
  - a worker job anchors every round at lock, plus a sweep every 10 minutes;
  - the API serves a locked round's seal with the signed-in player's proofs;
  - the «Sealed on Solana» card and its receipt download.

**How Solana is used.** Players sign in with a Solana wallet (or an embedded one) and sign their
bracket as a message: free, no transaction. At lock, the round's entries root goes to Solana devnet
as an SPL Memo, read back through a Solana RPC by the API and by `bracket-oracle-verify`. Next, in
stage 3: USDC pools in this repository's Anchor program, with the entries root stored in the pool
account.

Live app: https://bracket-oracleweb-staging.up.railway.app — the free test on the PGL Major
Singapore (CS2) runs 2–13 December.

Demo video (0:51): https://www.youtube.com/watch?v=z-4wjiEtwRQ

**Sealed so far**

| Round                                      | Contest                                | Entries | Transaction                                                                                                                                         |
| ------------------------------------------ | -------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| PGL Major Singapore 2026, Groups (Stage 3) | `847c4a95-3789-48e7-ac77-e5593820747a` | 2       | [5KFemdnh…](https://explorer.solana.com/tx/5KFemdnhKT8r46mLfcTNEQBkLmuuMWDRNUc8G4X5PbUM9qG5uzg7HwSNtKEViJZpWZYamdNNV4LRRMm5JCMBstap?cluster=devnet) |

The Groups round locked on 2 December at 03:55 UTC. The worker anchored its root at 12:03 UTC, a
minute after its devnet key was configured; it signs as
`Arwt5nahPffeybxsMFHVr4DcshNoXPuS42PjhAmpfAXx`. From the next round on it anchors right at lock.

## Dev3pack Global Hackathon, 27–29 November 2026

Bracket Oracle is our submission. Players call a whole tier-1 Dota 2, CS2 or LoL bracket before the
first match, sign it with their Solana wallet and climb a leaderboard; USDC pools come next. The web
app (Next.js, Fastify API, BullMQ worker) lives in a private repository. This repository holds
everything needed to check a result without trusting us.

Live app: https://bracket-oracleweb-staging.up.railway.app, where the free test on the CS2 Major
runs in December.

Demo video (2:45): https://www.youtube.com/watch?v=WUKwOveWRLo

**Built before the hackathon (October – November 2026)**

- Anchor program skeleton (`initialize_config`) on devnet, with CI and a manual deploy workflow.
- Engine 0.1 – 0.6: canonical JSON and SHA-256 receipts; format templates for The International,
  CS2 Majors, BLAST Slam, PGL Wallachia, LoL Worlds and MSI; prediction documents the player's
  wallet signs; scoring, tie-breaks and ranking; the entries merkle root at lock.
- `bracket-oracle-verify`: hashes, formats, outcomes, scores and roots from published JSON.
- In the private app: sign-in with email, Google or a Solana wallet; wallet-signed brackets with
  server receipts; the entries root computed at every lock; live leaderboards; push reminders.

**Built for the hackathon (from 23 November 2026)**

- The Apache-2.0 licence.
- Engine 0.7.0: the entries-root memo format.
- `packages/anchor` and the **Anchor entries root** workflow: the root at lock goes to Solana devnet
  as an SPL Memo signed by the platform key.
- `bracket-oracle-verify onchain`: reads that transaction back and recomputes the root.
- An integration test of the whole round trip on a local validator in CI.

**Anchored on devnet**

The first roots anchored this way come from the two rounds of the warm-up test on staging (the CS2
Major template), locked on 27 November 2026. Both transactions are signed by the devnet deployer
`UUT3oQsGLf31VdpT9yGhH6rh2jMWH1MjyZ5oGhTCPEC`, and the workflow read each one back with
`bracket-oracle-verify onchain`.

| Round   | Contest                                | Entries | Transaction                                                                                                                                         |
| ------- | -------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Groups  | `c7aec749-0bd5-46df-a705-2e2ce2faaacf` | 3       | [53rx5wyx…](https://explorer.solana.com/tx/53rx5wyxB1QKoUCrQbP1pP1JE5nhKoNTJRU2Nj7SMVofRSL7rEqAGJRxP5QonXv1Vjx3rhXxDuKaEqM35wMPMRKL?cluster=devnet) |
| Bracket | `13c9e6d4-3d4c-42f0-8440-3def20ab85f7` | 1       | [f2Ykz4qN…](https://explorer.solana.com/tx/f2Ykz4qNpJaSQcyVAnkYDzTywbgcRWvJzdVvnTn9n8xshFRgM617aSybzcWRSMLAAwPbXf4hp7TU9YxsEJWYyac?cluster=devnet)  |

## Develop

```bash
pnpm install && pnpm test && pnpm build   # engine and verify CLI (Node.js 22)
cargo test                                # program logic on the host
anchor build                              # SBF build (Agave CLI + Anchor 1.2.1)
anchor test --skip-build --validator legacy   # LiteSVM and local-validator tests in tests/
cd trident-tests && trident fuzz run fuzz_pools   # Trident 0.12, after cargo build-sbf (SBPF v0)
```

### Fuzzing

`trident-tests/fuzz_pools` drives every instruction in random order with random — often invalid —
inputs and signers, on the SBF build, and checks after each step that the program accepted exactly
what the rules allow and that the eight invariants of the stage 3 spec hold: the vault holds what
entered minus what left, statuses only move forward, payouts plus rake equal the entries, voided
pools take no rake and refund each entry once, one claim per wallet for exactly its leaf, the open
limit is reserved and respected, and no token appears or vanishes. Payout roots and the rake are
recomputed there on their own, without the program's code. CI runs 2,000 iterations of 300 steps
on every change; locally, `FUZZ_ITERATIONS` and `FUZZ_FLOWS` set the size. In CI the fuzzer runs
the verifiable build — the very bytes a deploy ships (SBPF v0, which Trident's runtime loads;
`anchor build` targets SBPF v3).

### Verifiable build

The program that goes on chain is built with
[solana-verify](https://github.com/solana-foundation/solana-verifiable-build) in the Solana
Foundation's Docker image for Agave 4.1.2 (pinned in `Cargo.toml`), so the same commit always gives
the same bytes. CI builds it on every change and prints its executable hash in the job summary; the
devnet deploy ships exactly that build and fails if the hash on chain differs.

```bash
solana-verify build --library-name bracket_oracle             # needs Docker
solana-verify get-executable-hash target/deploy/bracket_oracle.so
solana-verify verify-from-repo -u devnet --program-id 8RDMewh6hyF8dhHxsKDZZrhjnqkymtxLyHnHZaADciLv \
  https://github.com/regressor23/bracket-oracle-program --commit-hash <commit> --library-name bracket_oracle
```

| Cluster | Program                                        | Build                                             | Executable hash |
| ------- | ---------------------------------------------- | ------------------------------------------------- | --------------- |
| devnet  | `8RDMewh6hyF8dhHxsKDZZrhjnqkymtxLyHnHZaADciLv` | stage 0 skeleton, `anchor build` (not verifiable) | —               |

The devnet row changes when the stage 3 program is deployed (task 7 of stage 3). After changing an
instruction, regenerate the types with `trident fuzz refresh fuzz_pools`.

```bash
node packages/verify/dist/cli.js hash my-bracket.json
node packages/verify/dist/cli.js format packages/engine/formats/ti.json
```

## Releasing the engine

The private monorepo installs `@bracket-oracle/engine` straight from a tag of this repository
(`github:regressor23/bracket-oracle-program#v<version>&path:packages/engine`), so a release is a tag,
not an npm publish.

1. Bump `version` in `packages/engine/package.json` and `ENGINE_VERSION` in
   `packages/engine/src/index.ts` together; CI fails when they differ.
2. Merge to `main`.
3. Run **Release engine** from the Actions tab. It checks the versions, builds and tests the engine,
   commits `packages/engine/dist` on top of `main` and pushes the tag `v<version>` pointing at that
   commit. An existing tag is never moved.
4. In the monorepo, change the tag in the pnpm catalog and update the lockfile.

## Devnet

Program address: `8RDMewh6hyF8dhHxsKDZZrhjnqkymtxLyHnHZaADciLv`
([Solana Explorer](https://explorer.solana.com/address/8RDMewh6hyF8dhHxsKDZZrhjnqkymtxLyHnHZaADciLv?cluster=devnet)).

Deploys run only from `main`, through the manual **Deploy to devnet** workflow (Actions → Deploy to
devnet → Run workflow). It builds the program, checks that the program keypair matches
`declare_id!`, checks the deployer balance and deploys; the first run creates the program, later
runs upgrade it. The workflow reads two repository secrets that never enter this repository:

| Secret                    | What                                                        |
| ------------------------- | ----------------------------------------------------------- |
| `DEVNET_DEPLOYER_KEYPAIR` | Pays for the deploy and stays the program upgrade authority |
| `DEVNET_PROGRAM_KEYPAIR`  | Keypair of the program address above                        |

Both hold the JSON array written by `solana-keygen`. Fund the deployer with devnet SOL at
[faucet.solana.com](https://faucet.solana.com). These are devnet-only keys; mainnet keys never go
through CI, and mainnet upgrades will go through a Squads multisig.

## Security

Please report vulnerabilities privately — see [SECURITY.md](SECURITY.md).

## License

Copyright 2026 the Bracket Oracle authors. Licensed under the [Apache License, Version 2.0](LICENSE):
the program, the engine, the verify CLI and the tests in this repository may be used, changed and
redistributed under its terms.
