# The Bracket Oracle program

An escrow for USDC bracket pools: players pay entries into a pool before lock, the platform
records a merkle root of every bracket at lock and a merkle root of the payouts after the round,
and each winner takes their payout against a proof. A pool that cannot be played fairly is voided
and every entry goes back in full.

- Program: `8RDMewh6hyF8dhHxsKDZZrhjnqkymtxLyHnHZaADciLv` (devnet). Source:
  [`programs/bracket_oracle`](../programs/bracket_oracle/src). IDL: `target/idl/bracket_oracle.json`
  after `anchor build`.
- Anchor 1.2.1, classic SPL Token only, one currency (USDC, 6 decimals). The only cross-program
  calls go to the token program.
- Not audited externally before the public launch; instead the program limits what a bug can cost
  (limits, deadlines anyone can enforce, a small surface), every rule is tested and fuzzed, and the
  code went through three AI-model code reviews — see [SECURITY.md](../SECURITY.md) and
  [the December 2026 reviews](reviews/2026-12-stage3/README.md).

## Roles

| Role      | Who                                        | Signs                                                                       |
| --------- | ------------------------------------------ | --------------------------------------------------------------------------- |
| deployer  | the program's upgrade authority            | `initialize_config`, once                                                   |
| admin     | Squads multisig with a timelock            | `update_config`; program upgrades                                           |
| settler   | Squads multisig, 2 of 3, no timelock       | `settle`, `pause`, `void` at any time                                       |
| operator  | the backend's hot key; holds no other role | `create_pool`, `lock`, `close` — see below                                  |
| treasury  | the admin multisig's vault                 | `withdraw_fees`                                                             |
| fee payer | the platform's key that pays fees and rent | rent of pools, vaults, entries, claim records                               |
| anyone    | players, the backend, strangers            | `refund`, `claim`, `claim_creator`, `reclaim_rent`; `void` after a deadline |

Players sign only `enter`. They need no SOL: the fee payer pays the network fee and the rent.

The operator is the only hot key, so it never chooses where money goes. It sets a pool's
parameters, but a league creator's share is capped by the config (30% of the rake at launch) and no
role key can be a creator; `close` only sweeps tokens sent to a vault directly into the rake vault.
It can still cause harm a pool's players see — create pools nobody asked for, lock early with a
root that misses brackets — and the settler can void any such pool with full refunds.

## Accounts

| Account     | Seeds                               | Bytes | Holds                                                                                      |
| ----------- | ----------------------------------- | ----- | ------------------------------------------------------------------------------------------ |
| Config      | `config`                            | 268   | roles, USDC mint, limits, total reserved by open pools, pause, bumps                       |
| Pool        | `pool`, pool id (16-byte UUID)      | 308   | fixed parameters, deadlines, status, both roots, every counter, the creator's unpaid share |
| Vault       | `vault`, pool                       | 165   | the pool's USDC; authority: the pool PDA                                                   |
| Rake vault  | `fees`, mint                        | 165   | collected rake; authority: the config PDA                                                  |
| Entry       | `entry`, pool, wallet, number (0–2) | 114   | one paid entry: wallet, number, amount, rent payer                                         |
| ClaimStatus | `claim`, pool, wallet               | 113   | one paid claim: wallet, amount, rent payer                                                 |

A pool account is never deleted. After `close` it stays, with status `Closed`, as the public record
of its entries root and payouts root — and so a pool id can never be used twice. Its rent (about
0.003 SOL) is therefore never returned; the vault's is, at `close`.

## Lifecycle

```text
create_pool → Open ── lock ──→ Locked ── settle ──→ Settled ── close ──→ Closed
                │                │                                  ↑
                └─ lock (too few players) / void ─→ Voided ── close ┘
                                 └──────── void ──→ Voided
```

Statuses only move forward. `refund` pays out of `Voided`, `claim` and `claim_creator` out of
`Settled`. `reclaim_rent` returns the rent of an entry once its pool is `Settled` or `Closed`, and of
a claim record once its pool is `Closed`.

## Deadlines and limits

| Rule               | Value                                        | Where                              |
| ------------------ | -------------------------------------------- | ---------------------------------- |
| Pool opens         | at most 60 days before `lock_at`             | `create_pool`                      |
| Round              | scheduled final at most 45 days after lock   | `create_pool`                      |
| Entries close      | at `lock_at`, to the second                  | `enter`                            |
| Entries root       | before `lock_at` + 30 minutes                | `lock`; after it anyone may void   |
| Settlement         | before the scheduled final + 21 days         | `settle`; after it anyone may void |
| Entry fee          | ≤ $25 at launch                              | config, `create_pool`              |
| Pool               | ≤ $5,000 at launch                           | config, `create_pool`, `enter`     |
| All open pools     | ≤ $20,000 at launch; each reserves its limit | config, `create_pool`              |
| Rake               | ≤ the config's largest rake (10% at launch)  | `create_pool`                      |
| Creator share      | ≤ the config's largest share (30% of rake)   | `create_pool`                      |
| Entries per wallet | 1–3, numbered in order                       | `create_pool`, `enter`             |
| Payout proof       | ≤ 20 hashes                                  | `claim`                            |

The two deadlines come from the rules decision of 2 December 2026 and are constants in
[`constants.rs`](../programs/bracket_oracle/src/constants.rs); each pool stores its own at creation.
The 60- and 45-day limits keep both deadlines within months of a pool's creation, whatever times
the operator sends. The pause stops only new pools and entries: `lock`, `void`, `refund`, `settle`,
`claim`, `claim_creator`, `withdraw_fees`, `close` and `reclaim_rent` always work, so money can
never be stuck by it.

The open-pools limit counts pools that are open or locked: each gives its reservation back when it
is settled or voided. Payouts and refunds still waiting in settled or voided vaults are not
counted, so the USDC the program holds can be larger than the limit.

## Instructions

Accounts are listed in order; **w** — writable, **s** — signer. The token, system and loader
programs are left out. Each check names the error it returns. Account checks (signers, seeds,
owners, `has_one`) run before the instruction's own checks, so when several fail, the account
check's error is the one returned.

### `initialize_config(roles, limits)`

Accounts: config (w), usdc_mint, deployer (w, s), program, program_data, fee_vault (w).

- The program data account belongs to this program and names the signer as its upgrade authority
  — `NotUpgradeAuthority`. Nobody can take the config between a deploy and the first call.
- The mint is classic SPL Token with 6 decimals — `MintDecimals` (Token-2022 fails Anchor's
  owner check).
- Every role is a real address — `MissingRole`; the operator holds no other role —
  `OperatorSharesRole`.
- Limits are positive and ordered (entry ≤ pool ≤ all open pools) — `InvalidLimits`; the largest
  rake is at most 10,000 bps — `InvalidRake`; the largest creator share is at most 10,000 bps —
  `InvalidCreatorShareLimit`.

Creates the config and the rake vault. Event: `ConfigInitialized`.

### `update_config(update)`

Accounts: config (w), admin (s).

- Signed by the admin — `NotAdmin`.
- Changes at least one field — `EmptyConfigUpdate`.
- The roles and limits after the change pass the same checks as above.

Changes the settler, operator, treasury, limits or the pause; never the admin or the mint.
Lifting the pause goes only through here. Event: `ConfigUpdated`.

### `pause()`

Accounts: config (w), settler (s).

- Signed by the settler — `NotSettler`.

Turns the pause on; pausing twice is not an error. Event: `Paused`.

### `create_pool(params)`

Accounts: config (w), pool (w), vault (w), usdc_mint, operator (s), fee_payer (w, s).

- Signed by the operator — `NotOperator`; the config's mint — `WrongMint`; not paused —
  `ProgramPaused`.
- Entry fee > 0 and within the config limit — `InvalidEntryAmount`; pool limit ≥ one entry and
  within the config limit — `InvalidPoolLimit`; rake within the config's largest — `RakeAboveMax`;
  a creator share only with a creator and ≤ 10,000 bps — `InvalidCreatorShare`, and within the
  config's largest — `CreatorShareAboveMax`; the creator is none of the four role keys —
  `CreatorIsRole`; 1–3 entries per wallet — `InvalidEntriesPerWallet`; minimum of players ≥ 1 and
  reachable within the pool limit — `InvalidMinPlayers`; lock in the future — `LockInPast` — and at
  most 60 days away — `LockTooFar`; final not before lock — `FinalBeforeLock` — and at most 45 days
  after it — `RoundTooLong`.
- The pool's limit fits in what is left of the open total — `OpenLimitReached`.

Creates the pool and its vault, stores both deadlines and reserves the pool limit. The fee payer
pays the rent and is recorded to get the vault's back at `close`. Event: `PoolCreated`.

### `enter(index)`

Accounts: config, pool (w), vault (w), entry (w), previous_entry (optional), player_token (w),
usdc_mint, player (s), fee_payer (w, s).

- The config's mint — `WrongMint`; not paused — `ProgramPaused`; the pool is open —
  `PoolNotOpen`; before `lock_at` — `EntriesClosed`.
- `index` below the pool's entries per wallet — `TooManyEntries`; the previous entry is given
  exactly when `index` > 0 — `EntryOutOfOrder` (and it must exist).
- The pool stays within its limit — `PoolFull`.
- The player's USDC account belongs to the player and holds this mint (Anchor's token checks).

Moves the entry fee into the vault with `transfer_checked` and records the entry; a wallet's first
entry counts it as a player. Event: `Entered`.

### `lock(entries_root, entry_count, total_entered)`

Accounts: config (w), pool (w), operator (s).

- Signed by the operator — `NotOperator`; the pool is open — `PoolNotOpen`; before
  `lock_at` + 30 minutes — `RootDeadlinePassed`.
- With fewer players than the pool's minimum the pool is voided instead (reason `TooFewPlayers`),
  but only from `lock_at` on — `TooEarlyToVoid`: before it the pool may still fill, and only the
  settler may cancel it.
- Otherwise the root is not empty — `EmptyEntriesRoot` — and `entry_count` and `total_entered`,
  the entries the root was built from, match the pool — `EntriesMismatch`; then the pool locks.

May come before `lock_at` when the schedule moves forward; the entries check makes sure no entry
that landed after the backend built the root is left out of it. Moves no money. Events:
`PoolLocked` or `PoolVoided`.

### `void()`

Accounts: config (w), pool (w), authority (s).

- The pool is open or locked — `PoolNotVoidable`.
- The settler may void at any time; anyone else only an open pool from `lock_at` + 30 minutes
  (`RootTimeout`) or a locked pool from the final + 21 days (`SettleTimeout`) — `VoidNotAllowed`.

Releases the pool's reservation in the open total. Event: `PoolVoided` with the reason.

### `refund()`

Accounts: config, pool (w), vault (w), entry (w), wallet_token (w), rent_payer (w), usdc_mint.

- The config's mint — `WrongMint`; the pool is voided — `PoolNotVoided`.
- The entry belongs to this pool and its rent payer is the one given (Anchor's `has_one`).
- The destination is the USDC associated token account of the entry's wallet.

Pays the entry back in full, closes the entry (so it can never be paid twice) and sends its rent to
whoever paid it. Anyone may send it. Event: `Refunded`.

### `settle(payouts_root, payouts_total)`

Accounts: config (w), pool (w), vault (w), fee_vault (w), usdc_mint, settler (s).

- Signed by the settler — `NotSettler`; the config's mint — `WrongMint`; the pool is locked —
  `PoolNotLocked`; before the final + 21 days — `SettleDeadlinePassed`; the root is not empty —
  `EmptyPayoutsRoot`.
- The program computes the rake, `⌊entries × rake_bps / 10,000⌋`, and the creator's part,
  `⌊rake × creator_share_bps / 10,000⌋`; payouts + rake must equal the entries exactly —
  `PayoutsMismatch`.

Sends the treasury's part of the rake to the rake vault and keeps the creator's part in the vault
for `claim_creator`, records the payouts root and total, and releases the reservation. No account
outside the program takes part, so nobody but the settler can stop a settlement. Event:
`PoolSettled`.

### `claim(amount, proof)`

Accounts: config, pool (w), vault (w), claim_status (w), wallet, wallet_token (w), usdc_mint,
fee_payer (w, s).

- The config's mint — `WrongMint`; the pool is settled — `PoolNotSettled`; the proof has at most
  20 hashes — `ProofTooLong`.
- The leaf the program builds from the pool, the wallet and the amount leads to the payouts root —
  `InvalidProof`.
- Paid out stays within the payouts total — `ClaimExceedsPayouts`.
- A claim record for this wallet does not exist yet (it is created here).

Pays the amount into the wallet's USDC associated token account. Anyone may send it; the fee payer
pays the claim record's rent. Event: `Claimed`.

### `claim_creator()`

Accounts: config, pool (w), vault (w), creator_token (w), usdc_mint.

- The config's mint — `WrongMint`; the pool is settled — `PoolNotSettled`; it still owes its
  creator a share — `NothingOwedToCreator`.
- The destination is the USDC associated token account of the pool's creator.

Pays the creator's share of the rake, once. Anyone may send it. A creator who cannot be paid (its
account was handed to another key or frozen) holds up only this payment and the pool's `close`.
Event: `CreatorPaid`.

### `withdraw_fees(amount)`

Accounts: config, fee_vault (w), treasury_token (w), usdc_mint, treasury (s).

- Signed by the treasury — `NotTreasury`; the config's mint — `WrongMint`; amount > 0 —
  `ZeroAmount`; at most what the rake vault holds — `InsufficientFees`.

Pays into the treasury's USDC associated token account. Event: `FeesWithdrawn`.

### `close()`

Accounts: config, pool (w), vault (w), fee_vault (w), rent_payer (w), usdc_mint, operator (s).

- Signed by the operator — `NotOperator`; the config's mint — `WrongMint`; the pool's rent payer
  is the one given.
- The pool is finished: settled with every payout claimed and the creator's share paid, or voided
  with every entry refunded — `PoolNotFinished`.

Moves anything still in the vault (tokens sent there directly) to the rake vault, closes the vault
with its rent to the rent payer, and marks the pool `Closed`. Event: `PoolClosed`.

### `reclaim_rent()`

Accounts: pool, entry (w, optional), claim_status (w, optional), rent_payer (w).

- Exactly one of entry and claim record is given — `ReclaimOneAccount`; it belongs to this pool and
  its rent payer is the one given.
- An entry needs the pool settled or closed, a claim record the pool closed — `PoolNotClosed`. A
  settled pool never refunds, so its entries are spent even while payouts are still claimed; a
  claim record is what stops a second claim until the pool closes.

Closes that account and sends its rent to whoever paid it. Anyone may send it. Event:
`RentReclaimed`.

## Payout leaf

```text
leaf = SHA-256(0x00 ‖ "bracket-oracle:payout:v1" ‖ pool (32) ‖ wallet (32) ‖ amount (u64 LE))
node = SHA-256(0x01 ‖ smaller ‖ larger)
```

One leaf per wallet; leaves sorted by wallet bytes. The engine builds roots and proofs
(`payoutsRoot`, `payoutProof`), `bracket-oracle-verify payouts` recomputes them, and
[`payout-vectors.json`](../packages/engine/roots/payout-vectors.json) is reproduced by the engine,
the program and a Python script. Details: [packages/engine/roots](../packages/engine/roots/README.md).

## Invariants

These hold after every transaction; the fuzz test (`trident-tests/fuzz_pools`) checks all of them
after every step, together with whether the program accepted exactly what the rules allow.

1. A vault holds what entered minus what was refunded, paid out and taken as rake.
2. Statuses only move forward.
3. After settlement, payouts + rake = entries, paid out ≤ payouts, and the creator is paid at most
   its share, once.
4. A voided pool takes no rake and refunds each entry at most once.
5. Tokens leave a vault only through `claim`, `refund`, `settle` (the treasury's rake),
   `claim_creator` (the creator's rake) and `close` (leftovers).
6. The operator's key sends no money anywhere it chooses: it signs no transfer, its creator shares
   are capped and never go to a role key, and `close` sweeps only into the rake vault.
7. One claim per wallet per pool, for exactly its leaf's amount.
8. Config limits are never exceeded; no entry after `lock_at`.

Plus token conservation: no USDC appears or vanishes.

## Errors

Anchor numbers custom errors from 6000.

| Code | Name                       | Message                                                                                                     |
| ---- | -------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 6000 | `NotUpgradeAuthority`      | Only the program's upgrade authority can initialize the config                                              |
| 6001 | `NotAdmin`                 | Only the admin can update the config                                                                        |
| 6002 | `NotSettler`               | Only the settler can pause the program or settle a pool                                                     |
| 6003 | `MissingRole`              | Every role needs a real address                                                                             |
| 6004 | `OperatorSharesRole`       | The operator key cannot hold another role                                                                   |
| 6005 | `InvalidLimits`            | Limits must be positive and ordered: entry ≤ pool ≤ all open pools                                          |
| 6006 | `InvalidRake`              | Rake cannot exceed 10,000 bps                                                                               |
| 6007 | `EmptyConfigUpdate`        | The config update changes nothing                                                                           |
| 6008 | `MintDecimals`             | The pool currency must have 6 decimals like USDC                                                            |
| 6009 | `NotOperator`              | Only the operator can create, lock and close pools                                                          |
| 6010 | `WrongMint`                | The mint is not the config's USDC mint                                                                      |
| 6011 | `ProgramPaused`            | New pools and entries are paused                                                                            |
| 6012 | `InvalidEntryAmount`       | The entry fee must be positive and within the config limit                                                  |
| 6013 | `InvalidPoolLimit`         | The pool limit must fit one entry and the config limit                                                      |
| 6014 | `RakeAboveMax`             | The rake is above the config's largest rake                                                                 |
| 6015 | `InvalidCreatorShare`      | A creator share needs a creator and cannot exceed 10,000 bps                                                |
| 6016 | `InvalidEntriesPerWallet`  | Entries per wallet must be 1, 2 or 3                                                                        |
| 6017 | `InvalidMinPlayers`        | The minimum of players must be at least 1 and fit in the pool limit                                         |
| 6018 | `LockInPast`               | Lock time must be in the future                                                                             |
| 6019 | `FinalBeforeLock`          | The scheduled final cannot be before the lock                                                               |
| 6020 | `OpenLimitReached`         | The pool would take the open pools above their total limit                                                  |
| 6021 | `PoolNotOpen`              | The pool is not open                                                                                        |
| 6022 | `EntriesClosed`            | Entries closed at lock time                                                                                 |
| 6023 | `TooManyEntries`           | The wallet already has the most entries this pool allows                                                    |
| 6024 | `EntryOutOfOrder`          | Entries of one wallet are numbered in order from 0                                                          |
| 6025 | `PoolFull`                 | The pool is full                                                                                            |
| 6026 | `MathOverflow`             | Arithmetic overflow                                                                                         |
| 6027 | `RootDeadlinePassed`       | The entries root came later than 30 minutes after lock time                                                 |
| 6028 | `EmptyEntriesRoot`         | The entries root cannot be empty                                                                            |
| 6029 | `VoidNotAllowed`           | Only the settler can void before a deadline has passed                                                      |
| 6030 | `PoolNotVoidable`          | Only an open or locked pool can be voided                                                                   |
| 6031 | `PoolNotVoided`            | Refunds are paid only from a voided pool                                                                    |
| 6032 | `PoolNotLocked`            | Only a locked pool can be settled                                                                           |
| 6033 | `SettleDeadlinePassed`     | Settlement came later than 21 days after the scheduled final                                                |
| 6034 | `EmptyPayoutsRoot`         | The payouts root cannot be empty                                                                            |
| 6035 | `PayoutsMismatch`          | Payouts and rake must add up to the entries exactly                                                         |
| 6036 | `NothingOwedToCreator`     | The pool owes its creator nothing                                                                           |
| 6037 | `PoolNotSettled`           | Claims are paid only from a settled pool                                                                    |
| 6038 | `ProofTooLong`             | A payout proof has at most 20 hashes                                                                        |
| 6039 | `InvalidProof`             | The proof does not lead to the payouts root                                                                 |
| 6040 | `ClaimExceedsPayouts`      | The claim would pay out more than the payouts total                                                         |
| 6041 | `NotTreasury`              | Only the treasury can withdraw the rake                                                                     |
| 6042 | `ZeroAmount`               | The amount must be positive                                                                                 |
| 6043 | `InsufficientFees`         | The rake vault holds less than that                                                                         |
| 6044 | `PoolNotFinished`          | A pool closes only after every payout was claimed or every entry refunded                                   |
| 6045 | `PoolNotClosed`            | Rent comes back from an entry once its pool is settled or closed, and from a claim record once it is closed |
| 6046 | `ReclaimOneAccount`        | Name exactly one account to close: an entry or a claim record                                               |
| 6047 | `CreatorIsRole`            | A role key cannot be a league creator                                                                       |
| 6048 | `CreatorShareAboveMax`     | The creator share is above the config's largest creator share                                               |
| 6049 | `LockTooFar`               | Lock time is more than 60 days away                                                                         |
| 6050 | `RoundTooLong`             | The scheduled final is more than 45 days after the lock                                                     |
| 6051 | `EntriesMismatch`          | The pool's entries differ from the ones the entries root was built from                                     |
| 6052 | `TooEarlyToVoid`           | Before lock time a pool short of players can be neither locked nor voided by the operator                   |
| 6053 | `InvalidCreatorShareLimit` | Creator shares cannot exceed 10,000 bps                                                                     |

## Events

Every instruction that changes state emits one: `ConfigInitialized`, `ConfigUpdated`, `Paused`,
`PoolCreated`, `Entered`, `PoolLocked`, `PoolVoided` (with the reason), `Refunded`, `PoolSettled`
(rake, creator's part kept in the vault, treasury's part), `Claimed`, `CreatorPaid`,
`FeesWithdrawn`, `PoolClosed`, `RentReclaimed`. Their fields are in the IDL.

## Verifying a deployment

The deployed program is built with [solana-verify](https://github.com/solana-foundation/solana-verifiable-build)
in the Solana Foundation's Docker image for the Agave version pinned in `Cargo.toml`
(`[workspace.metadata.cli]`), so the same commit always gives the same bytes. CI builds it on every
change and prints the executable hash in the job summary; the devnet deploy ships that build and
fails if the hash on chain differs.

```bash
# Rebuild and hash locally (needs Docker)
solana-verify build --library-name bracket_oracle --arch v3
solana-verify get-executable-hash target/deploy/bracket_oracle.so

# Hash of the program on chain
solana-verify get-program-hash -u devnet 8RDMewh6hyF8dhHxsKDZZrhjnqkymtxLyHnHZaADciLv

# Both at once, from this repository at a commit
solana-verify verify-from-repo -u devnet --program-id 8RDMewh6hyF8dhHxsKDZZrhjnqkymtxLyHnHZaADciLv \
  https://github.com/regressor23/bracket-oracle-program --commit-hash <commit> --library-name bracket_oracle \
  --arch v3
```

The verifiable build targets SBPF v3, as devnet requires since SIMD-0500 (ADR 0014); `anchor build`
targets v3 too but gives other bytes, so only the verifiable build is deployed. Trident's fuzzer
runs a v0 build of the same commit, the only version its runtime loads.
