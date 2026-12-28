# Bracket Oracle

**Call a whole CS2, Dota 2 or LoL bracket before the first match, and prove you did.** Every bracket
is signed by the player's Solana wallet and sealed on Solana at lock. USDC prize pools are held by
the open-source Anchor program in this repository, not by us. Everything runs on devnet today, with
test money.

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
5. A bracket can also play in a USDC pool (devnet today): entry fees sit in a vault owned by the
   program, winners are paid against a merkle proof, and if we miss a deadline anyone can cancel the
   pool so every player gets their entry back.

**First live test, done:** the PGL Major Singapore (CS2), 2–13 December 2026. Twelve invited
testers and the founder locked 16 brackets across two rounds; filling the playoff bracket on a phone
took a median of 113 seconds; both rounds locked on schedule, and both roots are sealed on Solana
devnet ([Sealed so far](#sealed-on-solana--solana-hackathon-18-december-2026)).

- Demo video (0:51): https://www.youtube.com/watch?v=z-4wjiEtwRQ
- The locked playoff round with its «Sealed on Solana» card:
  https://staging.bracket-oracle.net/tournaments/cs-go-pgl-major-singapore-2026/bracket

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
us lives here. The web app built on it is a private, commercial product: it has free pools and paid
USDC pools, and keeps 10% of the entries in the paid ones.

| Path                      | What                                                                                               |
| ------------------------- | -------------------------------------------------------------------------------------------------- |
| `programs/bracket_oracle` | Anchor program that holds pool funds and settles them by merkle root                               |
| `packages/engine`         | Canonical JSON, hashing and [format templates](packages/engine/formats), scoring and payouts       |
| `packages/verify`         | `bracket-oracle-verify` CLI: recompute hashes, formats, roots, payouts, anchors and seals yourself |
| `packages/anchor`         | `bracket-oracle-anchor` CLI: anchor a contest's entries root on Solana as an SPL Memo              |
| `tests`                   | Integration tests that run the program in LiteSVM and on a local validator                         |

## How verification works

1. Every saved bracket is canonical JSON signed by the player; its SHA-256 is the receipt.
2. At lock, the program records the merkle root of all brackets in the pool.
3. After the round, the engine in this repository scores every bracket from public results and
   computes payouts; the program records the payouts root, settled by a 2-of-3 multisig.
4. Every paid pool has a public page with its record as JSON. Anyone can download it, run
   `bracket-oracle-verify`, and compare both roots with the values on chain.

**Payouts of a public pool** (engine 0.11.0). The best fifth of the entries are paid, each at
least 1.5 entries; the rest of the prize pool falls along a curve with exponent 1.4. With N entries
of E, prize pool P (entries minus the program's rake) and K = ⌊N / 5⌋ places:

```text
V_i = 1.5·E + (P − 1.5·E·K) · i^−1.4 / Σ_{j=1..K} j^−1.4
```

Amounts are rounded down to the cent and what is left goes to first place, so the payouts and the
rake add up to the entries exactly. Entries tied after the tie-break split the places they share.
A $5 pool of 100 entries pays $134.76 for first place and $9.41 for twentieth.

```bash
node packages/verify/dist/cli.js pool-payouts pool.json   # ranked entries → places → payouts root
```

**Leagues** (engine 0.13.0). A league is a paid pool with a creator. The creator picks how it pays,
and gets up to 30% of the rake; that part never changes a payout. With fewer players at lock than
the scheme needs, the pool is voided and every entry goes back in full.

| Scheme             | Pays                                     | Players needed |
| ------------------ | ---------------------------------------- | -------------- |
| `winner-takes-all` | The whole prize pool to first place      | 2              |
| `top-3`            | 60%, 30% and 10%                         | 3              |
| `top-20-percent`   | The best fifth, by the public pool curve | 10             |

In `pool-payouts`, add `"scheme"` and `"creatorShareBps"`. Twenty players at $5 with `top-3` pay
$54, $27 and $9; the rake is $10, and $3 of it goes to the creator.

**Entries without a bracket** (engine 0.12.0). Anyone may call `enter` directly, past the site, so
a paid pool's entries root covers every `Entry` account in the pool. An entry with no bracket has a
leaf with revision 0 and the all-zero prediction hash, scores 0 and ranks after every bracket
([leaf format](packages/engine/roots/README.md)). In `pool-payouts`, mark it `"unbound": true`.

**Status, 28 December 2026.** The program runs on devnet; nothing is on mainnet yet.

- All fourteen instructions are in place, fuzzed and built verifiably. Three AI-model code reviews
  have read the program; their findings and the fixes are in
  [docs/reviews/2026-12-stage3](docs/reviews/2026-12-stage3/README.md). There is no external audit
  yet, so the program enforces hard limits and timeout refunds.
- On 15 December the program went behind two Squads multisigs and ran the six scenarios of its
  specification: 106 entries in six pools, every root recomputed from the chain
  ([the run](#the-run-of-15-december-2026)).
- On 27 December a pool of the platform's staging went through the full cycle, from entry to payout:
  12 entries of $1 from 10 wallets, $10.80 paid to the winner
  ([its public record](https://staging.bracket-oracle.net/pools/HKcRzLU694ZcJPmLqaUYnQiUyf1rsCZ5mchtNPWoLzsx)).

The full reference (accounts, every check and error, invariants) is in
[docs/program.md](docs/program.md).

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

## Anchoring entries roots

A paid pool keeps its entries root in its own account. The root of all brackets of a round, free ones
included, is anchored on Solana devnet right after lock, as one SPL Memo transaction signed by the
platform key:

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
recomputes the root from them. A round's leaves are not published: each player gets the proof of
their own bracket, and a paid pool's leaves are in its public record. The whole round trip, leaves
included, runs in CI on a local validator (`tests/anchor-root.test.ts`).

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
- The USDC pool program (this repository, 2–3 December): the 14 instructions above, 92 tests (89 in
  LiteSVM, 3 on a local validator), Trident fuzzing, three AI-model code reviews
  ([docs/reviews/2026-12-stage3](docs/reviews/2026-12-stage3/README.md)), and the devnet demo below.
- In the private app (Next.js, Fastify, BullMQ):
  - a worker job anchors every round at lock, plus a sweep every 10 minutes;
  - the API serves a locked round's seal with the signed-in player's proofs;
  - the «Sealed on Solana» card and its receipt download.

**How Solana is used.** Players sign in with a Solana wallet (or an embedded one) and sign their
bracket as a message: free, no transaction. At lock, the round's entries root goes to Solana devnet
as an SPL Memo, read back through a Solana RPC by the API and by `bracket-oracle-verify`. Next, in
stage 3: USDC pools in this repository's Anchor program, with the entries root stored in the pool
account.

Live app: https://staging.bracket-oracle.net — the free test on the PGL Major
Singapore (CS2) ran 2–13 December.

Demo video (0:51): https://www.youtube.com/watch?v=z-4wjiEtwRQ

Technical walkthrough (2:00): https://youtu.be/nahetthvXNg — the pool program's devnet run, one
settle transaction up close, and the seal check on the live round.

Submission (7 December 2026):
https://hackathons.solana.com/hackathons/perps-and-prediction-markets/projects/1d67f1b2-8029-4e2e-b54e-4a780fa0d75b

**Sealed so far**

| Round                                        | Contest                                | Entries | Transaction                                                                                                                                         |
| -------------------------------------------- | -------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| PGL Major Singapore 2026, Groups (Stage 3)   | `847c4a95-3789-48e7-ac77-e5593820747a` | 2       | [5KFemdnh…](https://explorer.solana.com/tx/5KFemdnhKT8r46mLfcTNEQBkLmuuMWDRNUc8G4X5PbUM9qG5uzg7HwSNtKEViJZpWZYamdNNV4LRRMm5JCMBstap?cluster=devnet) |
| PGL Major Singapore 2026, Bracket (playoffs) | `3b7b5b65-f2a0-4899-b293-4510bd3a49b1` | 14      | [WRVtkxsE…](https://explorer.solana.com/tx/WRVtkxsEEUtb9GUrrA9rMwFkh68K1rVtKxPxz67uPQRni9hmsWcJSPDeA9sMC1kEXQzTZQSTvAZgpu1Evjk3dcF?cluster=devnet)  |

The Groups round locked on 2 December at 03:55 UTC. The worker anchored its root at 12:03 UTC, a
minute after its devnet key was configured; it signs as
`Arwt5nahPffeybxsMFHVr4DcshNoXPuS42PjhAmpfAXx`. The Bracket round locked on 10 December at
08:55 UTC, and the worker anchored its root three seconds later.

### The pool program on devnet, 3 December

The **Devnet demo** workflow deployed this repository's program to a separate devnet address with
test keys and a test USDC mint, and ran two pools end to end: a league pool (4 entries of $5, lock,
settlement by payouts root, two claims with merkle proofs, the creator's share, the treasury's rake,
rent back, close) and a pool short of players (void and refunds). All 26 transactions are confirmed
on devnet; the payouts moved exactly $12, $6, $0.60 and $1.40.

Program: `jLhs97dwRP2t3z7xiftmzrfD989sXWdQCtMbwUAY2A9`
([Solana Explorer](https://explorer.solana.com/address/jLhs97dwRP2t3z7xiftmzrfD989sXWdQCtMbwUAY2A9?cluster=devnet)).
The stage 3 address is untouched. Devnet accepts new deploys only as SBPF v3 (SIMD-0500), so the
demo builds the program as v3; since ADR 0014 so does every build that goes on chain. CI repeats the
same path on a local validator on every change (`tests/demo/devnet-demo.ts`).

<details>
<summary>All 26 transactions</summary>

| #   | Pool        | Step                                                                      | Transaction                                                                                                                                         |
| --- | ----------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Set-up      | Fund the demo role keys with fee SOL                                      | [2DtTzb4g…](https://explorer.solana.com/tx/2DtTzb4guXSADvw9qqf7S7pJaBnCRW4tchEZ9XW1WxB7zj9kGKSDZmwRURQFdjG6ngXgyjpRvLQZjEUyjdggRGL7?cluster=devnet) |
| 2   | Set-up      | Create a test USDC mint (6 decimals)                                      | [5e6CtmX6…](https://explorer.solana.com/tx/5e6CtmX6C6H1HFrMJ21dZe54bFunxyafp4fBGkDKyHg4gEFej4wbEjcQ9uhBeZxDntvDm1r5ZHhsd5UDe6XfMtyg?cluster=devnet) |
| 3   | Set-up      | initialize_config: roles, test USDC mint, launch limits                   | [5RgfbctK…](https://explorer.solana.com/tx/5RgfbctKPKYS2oSCGnPjPJEaFPx5tikWRpZyxVHUi25QJH2Wrr6zfSFnqpAJjy9Dbf6Za1NNGL1xQjdEb4p2USAK?cluster=devnet) |
| 4   | Set-up      | Create USDC accounts for the players, the league creator and the treasury | [3QgBgver…](https://explorer.solana.com/tx/3QgBgverwaYqigbowodWNTRzsarewMseyLN7pierfWtCKfSBgkFfdRA57PasqVpDLG7y4Ek6YmnVCqsB4WmRZAEL?cluster=devnet) |
| 5   | Set-up      | Give each player $100 of test USDC                                        | [2oawUukM…](https://explorer.solana.com/tx/2oawUukMnTh3sXzALGjBj9hvjZKcm2YSEdEn1kQDAV92uNLpfezViCAptkncjhPT5PmGGCiNYGxds4AxQgD1gkAR?cluster=devnet) |
| 6   | League pool | create_pool by the operator                                               | [FEGsRrJM…](https://explorer.solana.com/tx/FEGsRrJMuzwdSAMdDtRJefTvVNbxWJJyJ3bdH8w7TRf7GD4Kc3KsEEsr1tH2ynCSrFy4bqxBi2YHNVpsPmNmxKD?cluster=devnet)  |
| 7   | League pool | player 1 enters (signs with the wallet, pays no SOL)                      | [5YsQfTeM…](https://explorer.solana.com/tx/5YsQfTeM8PZrfTQWr7XP2J6sUACW4jEh1322vVZGvD48nopNd3AwjtwtkWtns2CPLbdj3x3WDxFsnkCbeVQt6GvF?cluster=devnet) |
| 8   | League pool | player 2 enters (signs with the wallet, pays no SOL)                      | [fVvuKait…](https://explorer.solana.com/tx/fVvuKaitVQWmpDCabyEd7eNYLbppmhrcYZsn2R8NgmRqNd1iqz5Dw9fLHTXQXYkoCmpWzFt1XZACAqdcvGtGNVE?cluster=devnet)  |
| 9   | League pool | player 3 enters (signs with the wallet, pays no SOL)                      | [5Rc2918e…](https://explorer.solana.com/tx/5Rc2918eQGzNKjZRLGHs2V8kfoRaC3EYUC9x7YV4YYbc85gSCc19f3LKa6GqK6b2k4sDkSoE7x115wPxKwpEgNL2?cluster=devnet) |
| 10  | League pool | player 4 enters (signs with the wallet, pays no SOL)                      | [3BGaa134…](https://explorer.solana.com/tx/3BGaa1342qFQvUYrcHuBoTnmAuTCsmDNNqJbboUN5UmHstFSiC2HcT2be6mtaLd9kF5ePhPoStV48S4busZ83JFy?cluster=devnet) |
| 11  | League pool | lock with the entries root (4 entries, $20)                               | [2BySRmiW…](https://explorer.solana.com/tx/2BySRmiWQL2Ti3G6gh88XfeE9ME88SQY3wiwhE6pobU9XLBciAqRSfWb2LaHNHaxRvpXK9Yn5AFqjej31Cq8DtHe?cluster=devnet) |
| 12  | League pool | settle by the settler — payouts root, $18 payouts + $2 rake = $20 entries | [4aVkoAic…](https://explorer.solana.com/tx/4aVkoAicVs5DeeaEBFHj1GG6sYRKQNSHwn7gPU2i6waGL5aRDGgLVYkyX3AmNU1UZvFQ7XXxaJAuzUNXJ7Rfbi3R?cluster=devnet) |
| 13  | League pool | player 1 claims $12.00 with a merkle proof                                | [4YHGhMrP…](https://explorer.solana.com/tx/4YHGhMrPv8WPRffqL7TQG1A1kvKVyuT2Mj1iWppQEKjPWcrwZMK4NxaXnsEK8w87QAmPFMsbsb5wWgkyqfRfhgGD?cluster=devnet) |
| 14  | League pool | player 2 claims $6.00 with a merkle proof                                 | [pVdEBfft…](https://explorer.solana.com/tx/pVdEBfftRkQ1eakJeF7pnMRzrHEcHipBzerVehMfALiwgLdGUXnjxNXJizok93RPk1UupyGDAVzv6AkoLRjeqvV?cluster=devnet)  |
| 15  | League pool | claim_creator pays the league creator $0.60                               | [4rGUB52G…](https://explorer.solana.com/tx/4rGUB52G8Ev1LRBFzxwvu7Nhj69mXHw5ayoq1j1vRTnkZzAQcdHHReGe1hBUpCtG6uWYdAT2dMsioryv2HXd3dvY?cluster=devnet) |
| 16  | League pool | withdraw_fees — the treasury takes its $1.40                              | [61aUuhxP…](https://explorer.solana.com/tx/61aUuhxPkXYpHQJpthFPefdDc2iKT6X1hdCfKvb16JQFAp56bViUTgRAaeXVBoyfPBc6JjLVEZwPJGAQx8BZdsT3?cluster=devnet) |
| 17  | League pool | reclaim_rent for the 4 entries                                            | [38GcmMZg…](https://explorer.solana.com/tx/38GcmMZg7qwoyxuoN4yfjwH1Fi1W1rV3yKkbWHYg6TvhD95d4ecWSKv18CuKPEUUk8ekbh6VGQ392ziiTMwRQ6x9?cluster=devnet) |
| 18  | League pool | close the finished pool; the vault's rent goes back                       | [2JXVobmH…](https://explorer.solana.com/tx/2JXVobmHq1MV3rs7CcFGgDJG2yR6Ej1y7PqGrdqwk6HcNEJsWb6y67xBGxjEpyxdBsPn2ujcZKd3oXCPQz3AfQi3?cluster=devnet) |
| 19  | League pool | reclaim_rent for the 2 claim records                                      | [2eLg5Dyu…](https://explorer.solana.com/tx/2eLg5DyuTUEq4MqoWandrcvEWpAJTT6STTC6uYM9JpM3J2GaGsTzwgLmjnLBCz7ziCk2kUC97V5Ja5pL9BZMSVZu?cluster=devnet) |
| 20  | Short pool  | create_pool by the operator                                               | [DN8xbK5N…](https://explorer.solana.com/tx/DN8xbK5Nycb9ZvLXxvdJtzqBZyWiDc4NGgfyCjEs1ZpjSvgBrf2Wsg8dS38aquytcMrce9n1kjbzf3Wvy3RUHi4?cluster=devnet)  |
| 21  | Short pool  | player 3 enters (signs with the wallet, pays no SOL)                      | [3L21V9Pj…](https://explorer.solana.com/tx/3L21V9PjzDuCcdcUuAThY5KgdAsv1gcmxHhyrJ3RLeM9nfYnp7xKbArACRCVi3EuSM2NkjawREucqrJnaSGHxTWM?cluster=devnet) |
| 22  | Short pool  | player 4 enters (signs with the wallet, pays no SOL)                      | [2HZywLjF…](https://explorer.solana.com/tx/2HZywLjFeFwRSDs9ysdYpS7baZ4ps9AGQ8FYyQrChf1rPf8j9AnmQ4qPjaprNRjiDDuoy4jVWKMMR9aiV1nXp7pn?cluster=devnet) |
| 23  | Short pool  | void by the settler — the pool can't be played fairly                     | [2VVSrYRg…](https://explorer.solana.com/tx/2VVSrYRgwT8J791AnbvcKNKS1m3SUKGppjfg6wZYpSX23tpjBeaiXuTTYwp9BQRH9Fz9dqQZKUeEpSf81QwnftWH?cluster=devnet) |
| 24  | Short pool  | refund — player 3 gets the $5 entry back                                  | [4vraBKMZ…](https://explorer.solana.com/tx/4vraBKMZWeY2t4zLodopDvsRWFXmGkdTZYXsnfGbeJ9yAysSAv9x9qgUQLBG5uDmGJp55JqfazB57AuuGaZ1qVuF?cluster=devnet) |
| 25  | Short pool  | refund — player 4 gets the $5 entry back                                  | [ysiFYjJe…](https://explorer.solana.com/tx/ysiFYjJeLdzsLhctqNVNPrj8eGYC6tqUmHtc6b3GVD3cBSw7D2vC9tGszh23PEzjm64VAtNKTuiUU2eewYkrgbX?cluster=devnet)  |
| 26  | Short pool  | close the finished pool; the vault's rent goes back                       | [5hXJd9rj…](https://explorer.solana.com/tx/5hXJd9rjGgzN1f5Csh7wXoPUFd3bwGpRwNYkKLhPh1oDf99uptzKAeQt4NAY1sCfhkoQzmihvNJcJMiigwrHrt3a?cluster=devnet) |

</details>

## Dev3pack Global Hackathon, 27–29 November 2026

Bracket Oracle is our submission. Players call a whole tier-1 Dota 2, CS2 or LoL bracket before the
first match, sign it with their Solana wallet and climb a leaderboard; USDC pools come next. The web
app (Next.js, Fastify API, BullMQ worker) lives in a private repository. This repository holds
everything needed to check a result without trusting us.

Live app: https://staging.bracket-oracle.net, where the free test on the CS2 Major
ran 2–13 December.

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
anchor build                              # SBPF v3 build (Agave CLI 4.3 + Anchor 1.2.1)
anchor test --skip-build --validator legacy   # LiteSVM and local-validator tests in tests/
cd trident-tests && trident fuzz run fuzz_pools   # Trident 0.12, after cargo build-sbf --arch v0
```

### Fuzzing

`trident-tests/fuzz_pools` drives every instruction in random order with random — often invalid —
inputs and signers, on the SBF build, and checks after each step that the program accepted exactly
what the rules allow and that the eight invariants of the stage 3 spec hold: the vault holds what
entered minus what left, statuses only move forward, payouts plus rake equal the entries, voided
pools take no rake and refund each entry once, one claim per wallet for exactly its leaf, the open
limit is reserved and respected, and no token appears or vanishes. Payout roots and the rake are
recomputed there on their own, without the program's code. CI runs 2,000 iterations of 300 steps on
every change; locally, `FUZZ_ITERATIONS` and `FUZZ_FLOWS` set the size. Trident's runtime loads only
SBPF v0, while everything that goes on chain is v3 (ADR 0014), so the fuzzer runs a v0 build of the
same commit with the same platform-tools. CI runs the LiteSVM suite on that v0 build and on the
deployed v3 build alike, so the two cannot drift apart unnoticed. The fuzzer moves to the v3 build
once a stable Trident loads it.

### Verifiable build

The program that goes on chain is built with
[solana-verify](https://github.com/solana-foundation/solana-verifiable-build) in the Solana
Foundation's Docker image for Agave 4.3.0 (pinned in `Cargo.toml`) as SBPF v3, so the same commit
always gives the same bytes. CI builds it on every change, prints its executable hash in the job
summary and runs the whole test suite on exactly those bytes; the devnet deploy ships that build and
fails if the hash on chain differs.

```bash
solana-verify build --library-name bracket_oracle --arch v3   # needs Docker
solana-verify get-executable-hash target/deploy/bracket_oracle.so
solana-verify verify-from-repo -u devnet --program-id 8RDMewh6hyF8dhHxsKDZZrhjnqkymtxLyHnHZaADciLv \
  https://github.com/regressor23/bracket-oracle-program --commit-hash <commit> --library-name bracket_oracle \
  --arch v3
```

| Cluster | Program                                        | Build                                                   | Executable hash                                                    |
| ------- | ---------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------ |
| devnet  | `8RDMewh6hyF8dhHxsKDZZrhjnqkymtxLyHnHZaADciLv` | verifiable SBPF v3 build of `ca79db5`, 15 December 2026 | `96ed45c28fa8d55561f6e4bd630925a9599a04fd60452c6edeac5d984456236e` |

The upgrade authority of the devnet program is the admin multisig's vault since 15 December, so a
new devnet build goes on chain through a proposal in that multisig. After changing an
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
runs upgrade it. Devnet refuses new deploys and upgrades of SBPF v0, v1 and v2 programs
(SIMD-0500), so the workflow ships the verifiable SBPF v3 build; the upgrade extends the program
data account of the stage 0 skeleton (SBPF v0, 111,101 bytes) to the new size. The workflow
reads two repository secrets that never enter this repository:

| Secret                    | What                                                                  |
| ------------------------- | --------------------------------------------------------------------- |
| `DEVNET_DEPLOYER_KEYPAIR` | Pays for the deploy; upgrade authority until the stage 3 `setup` step |
| `DEVNET_PROGRAM_KEYPAIR`  | Keypair of the program address above                                  |

Both hold the JSON array written by `solana-keygen`. Fund the deployer with devnet SOL at
[faucet.solana.com](https://faucet.solana.com). These are devnet-only keys; mainnet keys never go
through CI, and mainnet upgrades will go through a Squads multisig.

### Stage 3 on devnet: multisigs and the six scenarios

The **Stage 3 on devnet** workflow (Actions → Stage 3 on devnet) puts the program behind two
[Squads v4](https://github.com/Squads-Protocol/v4) multisigs and runs the six scenarios of the stage 3
specification, at least 100 entries in at least five pools, with a test USDC mint
(`tests/stage3/devnet-stage3.ts`). Both multisigs have the same three members: two test keys of the
script and the founder's Phantom.

| Role               | Who                                                     |
| ------------------ | ------------------------------------------------------- |
| admin and treasury | vault of the admin multisig: 2 of 3, 5-minute time lock |
| settler            | vault of the settler multisig: 2 of 3, no time lock     |
| operator           | a key of the script                                     |
| upgrade authority  | vault of the admin multisig, from the `setup` step on   |

Run it after **Deploy to devnet**, one step at a time:

1. `setup` — the multisigs, the test mint, `initialize_config` and the upgrade authority moved from
   the deployer to the admin multisig. From then on **Deploy to devnet** can no longer upgrade the
   program: an upgrade is a proposal in the admin multisig.
2. `run` — the six scenarios, about 40 minutes (scenario 5 waits out the 30-minute root deadline).
   Scenario 1 stops at its settle proposal, approved by one test key.
3. The founder approves that proposal with Phantom on devnet in the Squads interface.
4. `finish` — scenario 1 settled, claimed and closed; both roots of every pool read from the chain
   and recomputed with the verify CLI.

Every step reads the chain first and does only what is missing, so a failed run can simply be run
again. CI runs the same script on a local validator with Squads cloned from devnet, a throwaway key
in the founder's place and a 20-second time lock.

#### The run of 15 December 2026

Workflow runs: [setup](https://github.com/regressor23/bracket-oracle-program/actions/runs/49506787725),
[run](https://github.com/regressor23/bracket-oracle-program/actions/runs/49507160346) and
[finish](https://github.com/regressor23/bracket-oracle-program/actions/runs/49513930596), 225
transactions in all. The program was the verifiable build of `ca79db5` (hash above).

| Account                                          | Address                                        |
| ------------------------------------------------ | ---------------------------------------------- |
| Admin multisig                                   | `8dK9rT1SYfRQq2DNQ49rQEp2Rd53H5kviNpZHBzWT1SE` |
| Admin vault (upgrade authority, admin, treasury) | `CGc6uqrV42Xe75eu6w7t8u3pWwK4STdYX47yH9UWLqGX` |
| Settler multisig                                 | `ZSJCXQZwW2tTN2t99VSP43otGbqqyVppbFMgYoeJSLE`  |
| Settler vault                                    | `5sYQJHyeVEoPiAPVtmjgH7Us9BVLSB5X3QhxfZo9ukMQ` |
| Founder's Phantom (member)                       | `EigmdisgqPwCKSqdeLsvuWboEkNag7MTx4ekPH5gzGsX` |

| Scenario | Pool                                           | Entries  | What happened                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------- | ---------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1       | `6qhLEkVzvdCiP9DgNEkP18aANGZFC8TFe2XrMVJKpwJz` | 20 × $5  | Settled through the settler multisig, transaction 4: member A and the founder's [approval from Phantom](https://explorer.solana.com/tx/5iEBKLCvLN5zsKS5uHAtkDGfPe62Aj76kU8QgaSTvqS9jHFeawqsDnXvGuoTYMemW9wpT5adT5Ksd3b5iFEQ8Vih?cluster=devnet); [executed](https://explorer.solana.com/tx/5QNrfYrHLi8hxvyrdbAA6xnVHwPigRE5FKx7fb5fcwU1pQZmpVWB7Kcwt1VR3txNUSpejrM3uborfAtChLiRgubC?cluster=devnet); four claims of $90 with merkle proofs, rake $10 |
| S2       | `8HvUJkAqyRG9ToyP7qVZ1w4PwbA7uSfbSBmCsbaf7MMb` | 20       | Three brackets from one wallet; a fourth refused with `TooManyEntries`, an entry past the limit with `PoolFull`; settled, $90 paid, rake $10                                                                                                                                                                                                                                                                                                         |
| S3       | `GGDq8bVUKVGaN4zmXBJM2rAmTm1m4yhnXdFdnjcCAkQk` | 9 × $5   | Nine of the ten needed: voided at lock, all refunded                                                                                                                                                                                                                                                                                                                                                                                                 |
| S4       | `9uQWxQguPsHKbhHyohB6K8X2XvXQ9tn4KZ1ENJNUYD7e` | 25 × $1  | Voided through the settler multisig after the lock, all refunded                                                                                                                                                                                                                                                                                                                                                                                     |
| S5       | `GRNq8h3Jqh9paYihnN6ccKi5mVNpJ21wrab4JRjotsqW` | 12 × $1  | No entries root by 30 minutes after lock time: an early void refused with `VoidNotAllowed`, then a player voided it and all were refunded                                                                                                                                                                                                                                                                                                            |
| S6       | `5PKfTn1VzNWq6nBTBbFF1rq3xR6ZRvHzo2zWU5BXYWPk` | 20 × $10 | League: settled, $180 paid, rake $20 of which `claim_creator` paid the creator $6                                                                                                                                                                                                                                                                                                                                                                    |

The treasury withdrew $24.00 of rake through the admin multisig after its 5-minute time lock. Every
pool ended closed, and `finish` read both roots of each from the chain and recomputed them with the
verify CLI: all six match. The program's upgrade authority moved to the admin vault in the
[setup step](https://explorer.solana.com/tx/6oZxyNNMKYAntSXArPfBrGG17U7ymLKEYfhC1eEPrVVgZVuzRCJ2iadFZA39mLNfUH6RYs4VFTbyaLmXzTJcR3i?cluster=devnet).

The specification also asked for scenario 1 once more on Circle's devnet USDC
(`4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`). The founder decided on 15 December to skip it:
the mint is fixed for the life of a Config, so it would need the same build at a second devnet
address, and the run above already covers every instruction with a classic SPL Token mint of the
same 6 decimals.

### Stage 4: the backend's operator key

In stage 4 the platform's backend creates, locks and closes pools itself, with its own operator key
(ADR 0015 in the private monorepo). The key becomes the program's operator through `update_config`
in the admin multisig, and nothing else in the config changes. Run **Stage 3 on devnet** with step
`operator` and the key's public address in `new_operator`:

1. The first run proposes `update_config` as member A, approves it as member A and stops: the
   summary names the transaction waiting in the admin multisig.
2. The founder approves that transaction with Phantom on devnet in the Squads interface.
3. A run after the 5-minute time lock executes it and reads the config back.

The script's own operator key stops being the operator, so the stage 3 scenarios cannot run again
on this config. CI runs the same change on a local validator at the end of the `all` step.

Done on 20 December 2026:

- [Proposal](https://github.com/regressor23/bracket-oracle-program/actions/runs/50637315854): transaction 2 of the admin multisig.
- Approvals: member A and the founder's Phantom.
- [Executed](https://explorer.solana.com/tx/32NKANNiCzE2amR9tuVunUEFU5yEuqFchURXdM9Vzp4CxpnzuqQJc4xKUBmjGbfkJokoN7dLu1VQt4xL7GPLz4Xt?cluster=devnet) after the time lock ([run](https://github.com/regressor23/bracket-oracle-program/actions/runs/50642713531)).
- The operator is now the backend's key `EN558ufT1B9cq982C6WFGZwd2GkRBTuyP7jBotuEDofD`, which then created the first three paid pools of the platform's staging.

### Stage 4: the test USDC faucet

On staging a player gets 50 test USDC a day from a "Get test USDC" button (decision 4 of 15
December 2026). The platform's API mints them with a faucet key of its own. Run **Stage 3 on devnet**
with step `mint-authority` and the key's public address in `new_mint_authority`: the deployer, the
test mint's authority so far, hands the mint to that key and sends it 0.5 SOL for fees and players'
token accounts. Nothing in the program or its config changes. The step reads the chain first, so it
is safe to run again; CI runs it at the end of the `all` step.

## Security

Please report vulnerabilities privately — see [SECURITY.md](SECURITY.md).

## License

Copyright 2026 the Bracket Oracle authors. Licensed under the [Apache License, Version 2.0](LICENSE):
the program, the engine, the verify CLI and the tests in this repository may be used, changed and
redistributed under its terms.
