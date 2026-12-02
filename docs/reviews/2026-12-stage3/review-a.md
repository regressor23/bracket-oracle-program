> Published as written by the reviewer, at commit `041765a`. Paths under `/home/claude/work` are the reviewer's scratch space. Outcomes of each finding: [README](README.md).

# Security review A — Bracket Oracle program

Commit `041765a` (`main`), `programs/bracket_oracle/src` (Anchor 1.2.1). Reviewer A, independent.

## Summary

Every source file of the program was read in full and compared with `docs/program.md`, `SECURITY.md`,
`packages/engine/roots/README.md` and the IDL. Seven proof-of-concept tests run against the built
`target/deploy/bracket_oracle.so` in LiteSVM (USDC accounts made by the real ATA program, owners
changed with the real SPL Token program). They confirm every finding from A-1 to A-6. Counts: 0
critical, **1 high**, **2 medium**, **3 low**, **6 informational**. The most serious problem comes from
sending money straight to associated token accounts (ATAs) in the payout path. Classic SPL Token lets
the owner of an ATA hand it to another key, so the payee controls whether `settle`, `claim` and
`refund` can ever succeed. A league creator can use this to stop settlement after seeing the results
and force a void, so its own losing entry comes back and the winners get only refunds (A-1). Any
player can use it to make a pool impossible to close, so all of the pool's rent stays locked (A-3).
The "operator never moves money" claim also fails, because the operator chooses who gets the rake
(A-2). The core escrow logic holds up: access control, PDAs, arithmetic, the state machine, merkle
leaves and the deadline boundaries showed no exploitable bug.

PoCs: `/home/claude/work/reviews/poc-a/findings.litesvm.test.ts` (run `npx vitest run` in
`/home/claude/work/reviews/poc-a`; `support/` is a copy of `tests/support` with absolute paths to the
built program and IDL). All 8 tests pass. That count includes one test of a property that held up.

---

## Findings

### A-1 — A league creator can block settlement and force a void after seeing results

- **Severity:** high
- **Confidence:** confirmed by a PoC (`findings.litesvm.test.ts`, test "A-1").
- **Location:** `instructions/settle.rs:29-35` (`creator_token` must be the creator's ATA, owned by
  `pool.creator`); `instructions/settle.rs:71-83` (when `creator_share > 0`, settlement can't go
  ahead without that account).

**What is wrong.** When a pool has a creator share, `settle` pushes that share to
`associated_token::authority = pool.creator`. Anchor checks two things: the account's
token-owner field equals `pool.creator` (`ConstraintTokenOwner`), and its address is the ATA address
(`ConstraintAssociated`). The creator controls that token account. In classic SPL Token,
`SetAuthority(AccountOwner)` works on ATAs, because the ATA program's `InitializeImmutableOwner` is a
no-op there. So the creator can hand the ATA to a second key it holds. After that, no account passes
the constraint. The real ATA's owner is wrong. Any other account has the wrong address. The ATA
address is occupied, so the ATA can't be created again. Leaving the account out fails with
`MissingCreatorAccount`. Settlement becomes impossible until the creator chooses to give it back. Pool
parameters can't change, so the settler's only options are to void the pool now or wait until anyone
can void it at `final_at` + 21 days.

**Attack.** A user creates a league with `creator_share_bps > 0` and plays in it, from its own wallet
or several sybil wallets. After the final, once results are public and before the settler's
transaction lands (the rules allow up to 2 days for results plus a dispute window), the creator checks
whether it won. If it lost, it sends one `SetAuthority` to move its USDC ATA to a parking key. Settle
now fails. The pool is voided and every entry, including the creator's, is refunded. The creator
moves its ATA back and takes its refund. The real winners get their entry fee back instead of their
payout. If the creator won, it does nothing. The creator gets a free option on every league it runs,
at no cost, up to the $5,000 pool limit. It can also hold the settlement hostage until the 21-day
deadline to extort the winners. The PoC runs exactly this scenario. Settle fails with 2015 using the
ATA, with 2009 using another creator-owned account, and with `MissingCreatorAccount` with no account.
Re-creating the ATA fails. After the void, the creator ends with its full $100 again and the winner
gets $10 back instead of $45. A creator whose USDC account Circle has frozen breaks settlement the
same way without any intent.

**Fix.** Settlement must not depend on any account a third party controls. Preferred: pull model. At
settle, move the creator share into a program-owned escrow (for example a token account PDA
`["creator", creator, mint]` with the config as authority, or a counter on a per-creator record in the
fee vault). Add a `claim_creator_share` instruction that pays it out later. A smaller fix: accept any
USDC token account owned by the creator (`token::mint`, `token::authority = pool.creator`) instead of
the ATA only. The settler can always create such an account with `InitializeAccount3`, which needs no
signature from the owner. This does not cover frozen accounts.

### A-2 — A compromised operator key decides who gets the rake (breaks "the operator moves no money")

- **Severity:** medium
- **Confidence:** confirmed by a PoC (test "A-2").
- **Location:** `state.rs:369-373` (the only check: share ≤ 10,000 bps and a non-default creator);
  `instructions/create_pool.rs:66-75`; `instructions/settle.rs:60-91`; `docs/program.md:24` and `:265`
  (invariant 6).

**What is wrong.** `create_pool` is signed by the operator alone. It takes `creator` and
`creator_share_bps` (0..=10,000) from the operator without any limit from the config. Nothing on-chain
tells a public pool apart from a league. The pool's parameters are fixed, so at `settle` the settler
can only pay `creator_share` to that creator's ATA or void the pool. Anyone holding the operator key
can therefore send up to 100 % of the rake (≤ `max_rake_bps`, 10 % of the entries at launch) to an
address it controls. That contradicts the threat model ("must never be able to move money"),
invariant 6 and the roles table. `close` also moves tokens (leftovers to the rake vault) on the
operator's signature alone, which is harmless but again contradicts invariant 6 as written.

**Attack.** The attacker has the operator key. It creates pools that look normal, with
`creator = attacker` and `creator_share_bps = 10000`. Players enter them, for example because the
backend is also compromised, or because the attacker takes pool ids the backend will create next and
the backend treats an existing pool as already created. The settler signs settle with the root that
the engine computed. The creator account is just one more account in the transaction, and
`MissingCreatorAccount` forces it to be passed. The whole rake goes to the attacker. In the PoC the
fee vault receives $0 and the attacker $5 out of a $50 pool.

**Fix.** Add `max_creator_share_bps` to the config (30 % per the product) and check it in
`create_pool`. Better still, have a registry approved by the admin or settler: a creator share is
valid only for a creator recorded in a PDA the operator can't write. The settler's tooling should show
and check `pool.creator` / `creator_share_bps` before signing. Correct the docs: the operator
chooses who gets the rake and triggers the leftover sweep.

### A-3 — Any participant can make a pool impossible to close, so its rent stays locked

- **Severity:** medium
- **Confidence:** confirmed by a PoC (two tests "A-3").
- **Location:** `instructions/refund.rs:34-40` and `instructions/claim.rs:36-42` (destination must
  be the payee's ATA, owned by the payee); `state.rs:245-251` (`is_finished` needs every entry refunded
  or every payout claimed); `instructions/close_pool.rs:42-45`; `instructions/reclaim_rent.rs:40-43`.

**What is wrong.** The same root cause as A-1, at the level of a single payee. A player or winner who
hands its ATA to another key (or burns it) makes its own `refund` or `claim` fail with
`ConstraintTokenOwner`, and nobody else can fix that. `close` needs `refunded == total_entered` or
`paid_out == payouts_total`. There is no claim window, no sweep, and no override by the settler or
admin. So the pool stays `Settled` or `Voided` forever. The vault rent, the rent of every other entry
and claim record (`reclaim_rent` needs `Closed`) and the stuck amount all stay locked. Making a
claim or refund permissionless does not help, because the destination is locked. The griefer loses
nothing for good: it keeps the parking key, can restore the ATA at any time and take its money, and so
holds the pool's rent hostage for free. Circle freezing a winner's or player's USDC account has the
same effect without any intent.

**Scenario.** In a voided $1-entry pool, one of five players moves its ATA to a burn key. Four
refunds go through, the fifth fails (2015), and `close` → `PoolNotFinished`. The PoC asserts that the
vault keeps $1 and the entry account stays. The same happens in a settled pool with an unclaimed
winner. Rent per entry is about 0.00168 SOL, so a full $5,000 pool of $1 entries locks about 8.4 SOL
of the fee payer's rent per pool. One entry per pool is enough to do it to every pool.

**Fix.** (1) Accept any USDC token account owned by the payee (`token::authority = wallet`). Anyone
can create a fresh one with `InitializeAccount3`, so the payee can't block its own destination. (2)
Add a long claim/refund window (for example 180 days after settle or void). After it, `close` may
move whatever is still owed into a per-wallet escrow PDA, or record it as a liability in a dormant
escrow the wallet can still withdraw from. That way rent recovery never depends on payees. (3)
Consider letting anyone call `close` (A-10).

### A-4 — The operator can void a healthy open pool, or end its entries, at any time before lock_at

- **Severity:** low
- **Confidence:** confirmed by a PoC (test "A-4").
- **Location:** `instructions/lock.rs:32-50`.

**What is wrong.** `lock` only requires `now < root_deadline`. It may run long before `lock_at` (an
intended feature for when the schedule moves forward). If `player_count < min_players` at that moment,
it **voids** the pool (`TooFewPlayers`). A compromised operator key can therefore void any filling
pool hours before its lock, a power the docs give only to the settler ("the settler may void at any
time"). With enough players it can instead stop entries early. No money moves to the attacker, but
pools can be denied at will. In the PoC, 9 of 10 players have entered an hour before lock and the
operator voids the pool.

**Fix.** Run the minimum-players void only when `now >= lock_at`. Before `lock_at`, return an error.
Or let only the settler lock early, since early lock is rare and timing-sensitive.

### A-5 — `max_open_amount` does not limit how much USDC the program holds

- **Severity:** low
- **Confidence:** confirmed by a PoC (test "A-5").
- **Location:** `instructions/create_pool.rs:54-63` (comment: "so the total at risk never passes the
  config's"); `state.rs:69-76`; releases at `settle.rs:99`, `void_pool.rs:39`, `lock.rs:41`.

**What is wrong.** The reservation is released at settle or void, but the vault still holds all
unclaimed payouts or unrefunded entries until they are paid out. New pools then reserve the same
limit again. The USDC exposed to a program bug (the stated reason for the beta limits:
"limits what a bug can cost") therefore grows with every round that isn't fully paid out. In the
PoC, $36,000 of unclaimed payouts sit in vaults while `open_amount = 0`, and four more $5,000 pools
could open. A-3 makes "never fully claimed" something an attacker can cause.

**Fix.** Keep a `held_amount` counter (add on `enter`; subtract on `refund`, `claim`, the rake at
`settle`, and `close`) and limit `create_pool`/`enter` by it, or fix the comment and docs. Do not
just move the release to `close`: with A-3, griefers could then use up the open limit for good.

### A-6 — Operator-chosen deadlines have no upper bound, which weakens the "anyone can void" safety net

- **Severity:** low
- **Confidence:** confirmed by a PoC (test "A-6").
- **Location:** `state.rs:385-389` (only `lock_at > now` and `final_at >= lock_at`).

**What is wrong.** Both deadlines come from operator-chosen `lock_at`/`final_at`, with no maximum.
A compromised operator can (a) create pools whose root deadline or settle deadline is decades away,
so only the settler can ever void them and players' entries depend on the settler alone. It can
also (b) fill `max_open_amount` with four $5,000 pools that lock in 100 years, so no real pool can
open until the settler voids each one. The PoC shows `OpenLimitReached` for new pools and
`VoidNotAllowed` for strangers a year later.

**Fix.** Add constants or config limits such as `lock_at - now ≤ 60 days` and
`final_at - lock_at ≤ 60 days`.

### A-7 — A settlement mistake can't be corrected and may strand funds (informational)

- **Location:** `instructions/settle.rs:56-65`, `instructions/claim.rs:67-74`, `state.rs:245-251`.
- `payouts_total` is not tied to the sum of the leaves, which the program can't check. If the leaves
  add up to less, the difference stays in the vault forever and the pool never closes. If they add
  up to more, the last claimers fail with `ClaimExceedsPayouts`. A `Settled` pool can't be voided or
  settled again. Recovery needs a program upgrade. Fix: the claim window and sweep from A-3; the
  settler's tooling must recompute the total with `bracket-oracle-verify payouts` before signing.

### A-8 — The roots' timing and content are not checked on-chain (informational)

- **Location:** `instructions/settle.rs:48-59`, `instructions/lock.rs:52-57`.
- `settle` accepts a root at any time after lock, including before `final_at`. `lock` accepts any
  non-zero 32 bytes, unrelated to `entry_count`/`total_entered`. Both are fully trusted to the settler
  and operator plus off-chain publishing. Consider `now >= final_at` for settle (if the final moves
  earlier, the settler can void) and committing `entry_count` with the entries root.

### A-9 — The pause can't stop money leaving (informational)

- **Location:** `instructions/pause.rs`, `docs/program.md:73-74`.
- The intent is that funds can never get stuck. As a side effect, the only fast incident lever stops
  nothing that moves money (`claim`, `settle`, `refund`, `withdraw_fees`, `close`), and upgrades wait
  for the admin timelock. A bug in a payout path, or a compromised settler (2 of 3), can't be stopped
  quickly. Consider a settler freeze on outflows that expires by itself (for example 72 hours, at most
  once per N days), so it can't trap funds for good.

### A-10 — `close` depends on the operator's hot key (informational)

- **Location:** `instructions/close_pool.rs:14-19, 37`.
- `close` is deterministic: it needs a finished pool, leftovers go to the rake vault and rent to the
  recorded payer. Yet only the operator may call it. Making it permissionless removes a dependency
  on the hot key and lets anyone start rent recovery.

### A-11 — The entry cutoff relies on the cluster clock (informational)

- **Location:** `instructions/enter.rs:64-67`.
- `Clock::unix_timestamp` is a stake-weighted estimate and can drift from wall time. If `lock_at`
  equals the first match start, entries can land seconds or more after the real start. Set `lock_at`
  with a safety margin before the first match.

### A-12 — Docs and comments that contradict the code (informational)

- `state.rs:206` says the pool's rent payer "gets it back when the pool closes". Only the vault's
  rent comes back. The pool account (about 0.0030 SOL) is never closed, as `docs/program.md:42`
  says.
- `create_pool.rs:54` "total at risk never passes the config's": false (A-5).
- `docs/program.md:24, 265` and `README.md:49-50` "operator … never moves money": the operator
  chooses who gets the rake (A-2), voids pools through early `lock` (A-4) and moves leftovers with
  `close`.
- `SECURITY.md` "anyone can cancel it and every player can take their entry back": the cancel part
  holds, but a refund needs the player's own ATA to accept the transfer (A-3), and a league can be
  forced into that path (A-1).

---

## Checked and found sound

- **Signers and roles:** `initialize_config` requires the program's upgrade authority (program →
  programdata link and `upgrade_authority_address`). Each of `update_config` (admin), `pause`
  (settler), `create_pool`/`lock`/`close` (operator), `settle` (settler) and `withdraw_fees` (treasury)
  uses `has_one` plus `Signer`. `void` compares a signer with `config.settler`. The operator can't
  hold another role, and the admin and mint can't change.
- **PDAs:** config, pool, vault, fee vault, entry and claim records use fixed seeds and stored bumps.
  The seed prefixes and lengths differ (6/20/36/37/69/70 bytes), so account types can't collide.
  `Account<>` owner and discriminator checks prevent type confusion.
- **Account substitution:** another pool's vault (seeds bind it to the pool); another pool's entry or
  claim record (`has_one = pool` plus seeds); the fee vault as a pool vault (different seeds);
  `player_token` = vault (authority check); `wallet_token`/`creator_token` = a program vault (an ATA
  address can't equal a program PDA). All are refused.
- **Mint and token program:** `has_one = usdc_mint` everywhere. Vaults are created with the mint.
  `Program<Token>`, `Account<Mint>` and `Account<TokenAccount>` reject Token-2022. Decimals are checked
  at init, and every transfer uses `transfer_checked`.
- **The same account in two roles:** Anchor 1.2.1 rejects duplicate mutable accounts
  (`ConstraintDuplicateMutableAccount`). No two program-owned mutable roles can hold the same address.
- **Arithmetic:** every counter uses checked add/mul, and `overflow-checks = true` in release. The
  rake is computed in u128. The creator share is never above the rake, so `rake - creator_share`
  can't underflow. `payouts_total + rake == total_entered` must hold exactly. Rounding leaves the odd
  units with the players. `withdraw_fees` subtracts only after its bound check.
- **`open_amount`:** reserved once at `create_pool` and released exactly once (Open/Locked → Voided
  through `lock` or `void`, Locked → Settled), so `checked_sub` can't underflow.
- **State machine:** every instruction checks the status it needs. Statuses only move forward.
  Settle after void, void after settle, refund after settle, claim after close, and lock after
  settle are all refused.
- **Double payment:** a refund closes the entry and a claim creates its `ClaimStatus` with `init`.
  `reclaim_rent` runs only on `Closed` pools, so closing records can't reopen a refund or claim. A
  pool account is never closed, so a pool id can't be reused and the vault PDA can't be created
  again.
- **Merkle:** leaves get a 0x00 prefix, a domain tag, and the pool, wallet and amount, built
  on-chain. Nodes get 0x01, so leaves and nodes can't be confused. A proof can have at most 20
  hashes. Sorted pairs are safe because the leaf commits to everything. The engine's test vectors
  match.
- **Time boundaries:** `enter` needs `now < lock_at`. `lock` needs `< root_deadline`, while anyone can
  void an open pool from `>= root_deadline`. `settle` needs `< settle_deadline`, while anyone can void
  a locked pool from `>=` it. Each pair is mutually exclusive with no gap. Deadline sums are checked.
- **Squatting PDAs:** lamports sent in advance to the pool, vault, entry and claim addresses don't
  block `init` (PoC test "sound: …"). Nobody but the program can create those addresses.
- **Rent destinations:** `refund`, `close` and `reclaim_rent` check `has_one = rent_payer`. The
  recorded payer was a signer when the account was created, so rent can't be redirected or stolen.
- **The vault:** only the pool PDA can transfer from it or close it. Donated tokens are swept before
  `CloseAccount`, so donations can't block `close`.
- **The pause:** only the settler sets it and only the admin lifts it. It blocks only `create_pool`
  and `enter`, so it can't trap funds.
- **Entry numbering:** `index < max_entries_per_wallet`, the previous entry must exist (seeds), and a
  player is counted once, at index 0.
- **Third-party senders:** `claim`/`refund` sent by strangers can pay only the wallet bound by the
  leaf or entry. A stranger acting as the claim fee payer only pays rent that comes back to it.
- **Reentrancy:** the only CPIs go to SPL Token and the System program (account creation); neither
  calls back.
