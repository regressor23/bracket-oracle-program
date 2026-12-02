> Published as written by the reviewer, at commit `041765a`. Paths under `/home/claude/work` are the reviewer's scratch space. Outcomes of each finding: [README](README.md).

# Bracket Oracle program — security review B

Target: `/home/claude/bracket-oracle-program`, commit `041765a`, `programs/bracket_oracle/src/` (Anchor 1.2.1).
Method: every program source file read in full, compared with `docs/program.md`, `SECURITY.md` and
`packages/engine/roots/README.md`; suspected bugs reproduced against the built
`target/deploy/bracket_oracle.so` in LiteSVM. Reproducing tests:
`/home/claude/work/reviews/poc-b/findings.litesvm.test.ts` (6 tests, all pass), run with

```bash
/home/claude/bracket-oracle-program/node_modules/.bin/vitest run --root /home/claude/work/reviews/poc-b
```

Not done: the repository's own Rust unit tests, LiteSVM suite and Trident fuzzer were not re-run;
"found sound" items below rest on code reading unless a test is named.

## 1. Summary

No way was found for an outside wallet to take another user's USDC, to double-claim or
double-refund, or to substitute accounts; the escrow arithmetic and the merkle check hold. The
serious problem is liveness: `settle` hard-depends on a token account that the league creator
controls, so a creator can make settlement of their own league impossible and force a full
refund when the result does not suit them (B-1). Two further issues weaken stated guarantees: the
operator key can route a pool's whole rake to itself (B-2), and a single unpayable winner keeps a
pool from ever closing, locking the rent of every entry (B-3). Counts: **critical 0, high 1,
medium 2, low 4, informational 4**. Four findings (B-1 to B-4) and the mechanism of B-6 are
confirmed by tests.

## 2. Findings

### B-1 — A league creator can block settlement permanently and force a void

- Severity: **high**. Confidence: **confirmed by test** (`B-1: a league creator blocks settlement for good and forces a refund`).
- Location: `instructions/settle.rs:28-35` (account constraint), `settle.rs:71-82` (hard requirement).

What is wrong. When `creator_share > 0`, `settle` requires `creator_token`, and Anchor accepts only
the canonical USDC associated token account of `pool.creator` whose token-level owner is still
`pool.creator`. That account is entirely under the creator's control. With one SPL Token
`SetAuthority(AccountOwner)` instruction the creator hands the ATA to another key. From then on:

- `settle` with the account fails with `ConstraintTokenOwner` (2015);
- `settle` without it fails with `MissingCreatorAccount`;
- the ATA cannot be re-created (the address is occupied; `CreateIdempotent` fails), and no other
  token account of the creator is accepted;
- there is no fallback, and the settler has no override.

The pool can then only be voided (by the settler, or by anyone after final + 21 days), and every
entry is refunded. A weaker variant needs no ownership change: the creator closes the ATA just
before the multisig executes `settle`; unless the Squads transaction itself re-creates the ATA,
every execution fails and has to be re-proposed.

Failure scenario. A league creator (or a friend) plays in their own paid league. The round ends
and they lost. Before the settler multisig settles, the creator reassigns the owner of their USDC
ATA. Settlement is impossible; after the deadline the pool is voided; the creator's side gets its
entry fees back and the real winners get no prize. The creator can also do it up front (free
option on every league) or use it to extort the winners. Cost to the attacker: one transaction fee
and their small rake share.

Recommended fix. Never let a payment to a third party be a precondition of settlement. Options, in
order of preference: (a) at `settle`, only record `creator_share` in the pool (or leave it in the
vault under a `creator_owed` counter) and add a separate permissionless `pay_creator` /
`claim_creator_share` instruction; (b) if `creator_token` is absent, send the creator's part to the
rake vault and emit an event, so the settler can always settle. Add a test in which the creator's
ATA is closed and one in which its owner was changed.

### B-2 — The operator key can redirect a pool's entire rake to itself

- Severity: **medium**. Confidence: **confirmed by test** (`B-2: the operator key alone sends the whole rake of a pool to itself`).
- Location: `state.rs:369-373` (`CreatePoolParams::validate`), `instructions/create_pool.rs:48-73`, `instructions/settle.rs:71-82`.

What is wrong. `creator` and `creator_share_bps` (up to 10,000) are free parameters of
`create_pool`, which only the operator signs. Nothing caps the share or prevents the creator from
being the operator itself or any key it chooses; `rake_bps` can likewise always be set to the
config maximum. At settlement the program pays `creator_share` to that key's ATA before the
treasury gets anything. This contradicts the role table ("operator — moves no money"), invariant 6
and the comment in `state.rs:95-96` ("it must never be able to ... take the rake").

Failure scenario. The hot backend key leaks. The attacker creates all new pools (or replaces the
backend's parameters) with `creator = attacker`, `creator_share_bps = 10_000`, `rake_bps = max`.
Players enter normally; the settler settles honestly, passing the creator account the pool demands
(B-1 means it has no choice); 10% of every such pool goes to the attacker and nothing to the
treasury. In the test $5 of a $50 pool lands in the operator's own account and the rake vault
stays at 0.

Recommended fix. Add `max_creator_share_bps` to the config (admin-set) and enforce it in
`create_pool`; reject `creator` equal to any config role; have the settler's tooling check the
pool's `creator`, `creator_share_bps` and `rake_bps` against the database before signing. With
fix (a) of B-1 the creator's part could additionally require settler approval.

### B-3 — One winner or entrant who cannot be paid keeps the pool open forever; all rent and leftovers are locked

- Severity: **medium**. Confidence: **confirmed by test** (`B-3: one winner who cannot be paid keeps the pool open and every rent locked`).
- Location: `state.rs:245-251` (`is_finished`), `instructions/close_pool.rs:42-45`, `instructions/reclaim_rent.rs:40-43`, `instructions/claim.rs:36-42`, `instructions/refund.rs:34-40`.

What is wrong. `close` needs `paid_out == payouts_total` (or `refunded == total_entered`), and
`reclaim_rent` needs `Closed`. There is no claim window, no sweep and no other exit. `claim` and
`refund` pay only into the wallet's canonical ATA with the wallet as owner, so any wallet with a
payout or an entry can make its own payment impossible, and with it the close of the whole pool:

- change the ATA's owner with `SetAuthority` (tested; `ConstraintTokenOwner`, not repairable by
  anyone else);
- be frozen by the USDC issuer (real USDC has a freeze authority; the test mint does not);
- or, without any attacker, a payouts root whose leaves add up to less than `payouts_total`, or
  that lists a wallet twice (one claim per wallet), which the program cannot detect.

Failure scenario. In a settled pool one winner with a $1 payout reassigns their ATA. The pool can
never be closed: the vault's rent (0.00204 SOL), the rent of every entry (0.00168 SOL each) and of
every claim record (0.00168 SOL each) stay locked for good, as does the unclaimed USDC. For a
$5,000 pool of $1 entries that is about 8.4 SOL of the platform's fee-payer money per pool, at the
cost of one transaction and a forgone $1. In a voided pool the same trick locks the vault rent and
the griefer's own entry.

Recommended fix. Let `reclaim_rent` close entries as soon as the pool is `Settled` (entries serve
no purpose after settlement), and add a claim window: after e.g. 180 days from settlement the
operator may close with `paid_out < payouts_total`, moving the remainder to the rake vault (or a
separate unclaimed account) — the same for unrefunded entries of a voided pool. State the window
in the rules.

### B-4 — `lock_at` and `final_at` have no upper bound, so the "anyone may void" guarantee can be pushed out indefinitely

- Severity: **low**. Confidence: **confirmed by test** (`B-4: lock and final times have no upper bound...`).
- Location: `state.rs:385-398`.

What is wrong. The only checks are `lock_at > now` and `final_at >= lock_at`. A pool with
`final_at` a century ahead locks normally and cannot be voided by anyone but the settler until
then; an open pool with `lock_at` a century ahead takes entries and keeps its reservation in the
open limit, again voidable only by the settler (or by the operator through `lock`, if below the
minimum of players).

Failure scenario. A backend bug (milliseconds instead of seconds) or a stolen operator key creates
pools with far-future times. Players' money then depends on the settler multisig alone — exactly
the dependency the public deadlines are meant to remove (`SECURITY.md`, "anyone can cancel it").
Four such $5,000 pools also fill the $20,000 open limit and stop new pools until the settler voids
them.

Recommended fix. Bound both in `validate`: e.g. `lock_at <= now + 60 days` and
`final_at <= lock_at + 45 days` (constants or config fields).

### B-5 — Refunds and claims need the wallet's ATA to exist; whoever creates it pays rent the wallet can pocket

- Severity: **low**. Confidence: **likely** (follows from the account constraints; not tested).
- Location: `instructions/refund.rs:34-40`, `instructions/claim.rs:36-42`, `instructions/enter.rs:41-47`.

What is wrong. `enter` accepts any USDC token account owned by the player, but `refund` and
`claim` pay only into the ATA, which must already exist. A wallet without an ATA (it entered from
another token account, or closed the ATA afterwards) cannot be paid until somebody creates it, and
B-3 means the platform must make every payment to close the pool. Each creation costs 0.00204 SOL,
which the wallet takes by closing the ATA once paid.

Failure scenario. Sybil wallets enter cheap pools that are likely to be voided (or win small
payouts), each from a non-ATA account. The backend creates an ATA per wallet to refund; each
wallet closes it and keeps the rent. The platform loses about 0.002 SOL per wallet per pool, more
than the rent it recovers from the entry.

Recommended fix. Decide the policy explicitly: either the backend never creates ATAs (then B-3's
claim window is required), or `enter` requires `player_token` to be the ATA (reduces, not removes,
the issue), or `claim`/`refund` signed by the wallet itself may name any USDC account it owns.

### B-6 — `lock` does not bind the entries root to the entries on chain

- Severity: **low**. Confidence: **confirmed by test** for the mechanism (`B-6: lock takes any root whatever entries are on chain...`); impact depends on the backend.
- Location: `instructions/lock.rs:25-66`.

What is wrong. `lock` takes a bare 32-byte root. It does not take the entry count or total the
root was built from, and it may run before `lock_at`. An `enter` that lands between the backend's
snapshot and the `lock` transaction is paid and counted on chain but absent from the root; the
player's money then funds other players' prizes with no on-chain trace of the mismatch. The same
gap lets a stolen operator key lock any pool early with an arbitrary root (or void it early while
it is below the minimum of players); recovery needs the settler.

Recommended fix. Add `expected_entry_count` and `expected_total_entered` arguments to `lock` and
fail on mismatch; consider refusing `lock` before `lock_at` unless the settler co-signs.

### B-7 — The open limit does not bound the money held by the program

- Severity: **low**. Confidence: **likely** (code reading).
- Location: `instructions/create_pool.rs:54-63`, `instructions/settle.rs:104`, `instructions/void_pool.rs:39`, `instructions/lock.rs:41`.

What is wrong. A pool's reservation is released at settlement or void, while its USDC stays in the
vault until claimed or refunded. The comment "the total at risk never passes the config's" and the
"All open pools ≤ $20,000" limit therefore cap only open and locked pools; settled-unclaimed and
voided-unrefunded balances come on top, without limit. The cap does bound what a compromised
settler can redirect, but not what a bug in `claim`/`refund` could expose.

Recommended fix. Either document the limit as "open and locked pools" or release the reservation
progressively (on `claim`/`refund`, or at `close`).

### B-8 — Settler powers have no delay and no correction path (informational)

- Location: `instructions/settle.rs:42-113`, `instructions/claim.rs:50-73`.
- `settle` may run the moment a pool is locked (no `now >= final_at` check), and `claim` works in
  the same slot. A compromised 2-of-3 settler can settle every locked pool with a root paying
  itself and empty the vaults immediately (bounded by the open limit, B-7).
- A wrong payouts root is final: no re-settle, no void after settlement. Leaves adding up to more
  than `payouts_total` make the last claims fail with `ClaimExceedsPayouts`; less leaves money
  stranded (B-3).
- Suggested: refuse `settle` before `final_at`; add a short challenge window before claims open
  during which the settler (or admin) can replace the root or void.

### B-9 — The admin and the mint can never be changed (informational)

- Location: `state.rs:150-185`, `instructions/update_config.rs`.
- If the admin multisig is lost or compromised there is no rotation short of a program upgrade,
  which the same multisig controls; a paused program could then never be unpaused. Consider a
  two-step admin transfer.

### B-10 — Entries root can still be written for 30 minutes after entries close (informational)

- Location: `constants.rs:28-31`, `instructions/lock.rs:32-37`.
- `packages/engine/roots/README.md` says the on-chain root means "nobody, the platform included,
  can change a bracket after lock". On-chain entries carry no prediction hash, so until the root
  is recorded (up to `lock_at + 30 min`, possibly after the first matches started) the operator
  alone decides which predictions count. Mitigation today is only the off-chain signed prediction.
  Consider storing a prediction hash in `Entry`, or shortening the window.

### B-11 — Differences between the code and the documents (informational)

- `docs/program.md`, `create_pool`: "The fee payer pays the rent and is recorded to get it back".
  Only the vault's rent returns at `close`; the pool account (308 bytes, about 0.00303 SOL) is
  never deleted, so that rent is permanent.
- Role table and invariant 6 ("operator moves no money"): `close` moves vault leftovers to the
  rake vault (harmless), and see B-2.
- `SECURITY.md`: "anyone can cancel it and every player can take their entry back" holds only
  with bounded times (B-4) and an existing ATA (B-5).
- Error texts: `NotOperator` says "Only the operator can create pools" but also guards `lock` and
  `close`; `NotSettler` omits `void`.
- The settlement deadline is counted from the scheduled final chosen by the operator, not from
  anything the program can observe.

## 3. Checked and found sound

- Signers and roles: every privileged instruction ties its signer to the config with `has_one`; `void` compares the signer with `config.settler`; `initialize_config` requires the upgrade authority through the program-data PDA.
- Account substitution: config, pool, vault, rake vault, entry and claim record are all PDAs checked by seeds with stored bumps; a vault is derived from the pool passed, so another pool's vault, the rake vault or a foreign token account cannot stand in.
- Mint and token program: every money instruction has `has_one = usdc_mint`; `Program<Token>`, `Account<Mint>` and `Account<TokenAccount>` exclude Token-2022; payout destinations must be the canonical ATA of the right wallet.
- PDA seed collisions: the six seed prefixes and total seed lengths differ, and account discriminators separate the types.
- Same account in two roles: no combination found that passes the constraints (vault vs rake vault, rent payer vs token accounts, creator account vs vaults).
- Arithmetic: all sums use checked math; rake and creator share are computed in u128, rounded down, and `payouts_total + rake == total_entered` is enforced exactly; `rake - creator_share` cannot underflow.
- `open_amount`: reserved once at creation and released exactly once (lock-void, void or settle), always with the pool's stored `max_amount`; no path releases twice or never.
- State machine: statuses only move forward; no settle after void, refund after settle, claim or refund after close, second settle or second void.
- Double refund / double claim: the entry is closed in the refund, and the claim record is created with `init`; neither can be revived while its pool is in a paying status.
- `reclaim_rent`: needs `Closed`, exactly one account, bound to the pool and to its recorded rent payer; it cannot reopen a claim because the status is no longer `Settled` and the vault is gone.
- Pool id reuse: the pool account is never closed, so `init` refuses the same id; the vault cannot be re-created without it.
- Closing a vault with funds owed: `close` requires every payout claimed or every entry refunded; only directly donated tokens are swept.
- Merkle: leaf prefix `0x00` plus domain string (97-byte preimage) vs node prefix `0x01` (65 bytes) rules out leaf/node confusion; the leaf binds pool, wallet and amount; proof length is capped at 20; sorted pairs with unduplicated odd nodes.
- Time boundaries: `enter` uses `now < lock_at`; `lock` `now < root_deadline` and void `now >= root_deadline`; `settle` `now < settle_deadline` and void `now >= settle_deadline` — no gap or overlap.
- Pause: only `create_pool` and `enter` check it; the settler can only turn it on, the admin lifts it; no money path is stopped by it.
- Griefing by pre-funding: lamports sent to a future entry or claim-record address do not block `init` (test `sound: lamports sent to the claim record and entry addresses do not block them`); tokens sent to a vault are swept at `close`.
- Third-party blocking of `lock`, `void`, `refund` and `claim` for others: none found; only the owner of a destination token account can block a payment to it (B-1, B-3).
- Rent: each account records who paid; rent returns only to that key (`has_one` on every close); a stranger cannot redirect it.
- Fee payer exposure in `enter`/`claim`: the fee payer's signature is used only for the `init` of one fixed-size account.
- `withdraw_fees`: treasury signer, amount bounded by the vault balance, destination only the treasury's own ATA.
- Config updates: validated as a whole; the operator can never be given another role; lowering limits does not break existing pools.
