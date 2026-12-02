# Security reviews of the program, December 2026

Before the program holds anyone's money, three reviewers who had not written it read the whole
program at commit [`041765a`](https://github.com/regressor23/bracket-oracle-program/tree/041765a)
(13 instructions, about 2,500 lines with unit tests) and tried to break it. No external audit is
planned before the public launch, so these reviews and the tests and fuzzing in this repository
are what the launch rests on (see [SECURITY.md](../../../SECURITY.md)).

| Review           | Reviewer                                                          | Method                                                                         |
| ---------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| [A](review-a.md) | Claude Opus, a separate session that had not seen the code before | read every file; 8 proof-of-concept tests against the built program in LiteSVM |
| [B](review-b.md) | Claude Fable 5.1, a different Claude model                        | read every file; 6 reproducing tests against the built program in LiteSVM      |
| [C](review-c.md) | Gemini 4 Hydrogen in Google AI Studio, a model from another maker | read a line-numbered bundle of the program and its docs; no code run           |

Each reviewer got the same brief: the program, `docs/program.md`, `SECURITY.md` and the payout
leaf rules, a list of attack classes to cover, and the instruction to report only what it could
point to in the code. None saw another's report. The reports are published as written; paths under
`/home/claude/work` in them are the reviewers' scratch space, and their proofs of concept became the
tests named below.

## What the reviews found

No reviewer found a way to take another user's USDC, to claim or refund twice, or to substitute an
account. Access control, PDAs, arithmetic, the state machine, the merkle leaves and the deadline
boundaries held up under all three. What they did find is that some payments went straight to
accounts outside the program, and that the hot operator key had more say over money and timing than
the documents claimed.

| #   | Finding                                                                                                                                                                    | Severity | Found by        | Outcome                                                                                                                                                                                                                                                     |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | A league creator could stop a settlement for good by handing its USDC account to another key, forcing a void: winners would get refunds instead of prizes                  | High     | A-1, B-1, C H-1 | **Fixed.** `settle` keeps the creator's share in the vault; the new `claim_creator` pays it, sent by anyone. A creator who cannot be paid delays only its own payment and the pool's close                                                                  |
| 2   | A stolen operator key could create pools naming itself creator with up to 100% of the rake                                                                                 | Medium   | A-2, B-2, C L-3 | **Fixed.** A config limit on the creator share (3,000 bps at launch, the rules' 30%) and no role key as creator                                                                                                                                             |
| 3   | One payee who cannot be paid (account handed away or frozen) kept its pool from closing, locking the rent of every entry and claim record: about 8.4 SOL in a full $1 pool | Medium   | A-3, B-3, C M-1 | **Fixed in part.** Entries give their rent back as soon as the pool is settled. The vault and the claim records of such a pool still wait — at most about 1.7 SOL in the largest pool — because the rules let a winner claim at any time; nobody loses USDC |
| 4   | `lock_at` and the final had no upper bound, so "anyone may void" could be pushed out for years and the open limit filled with far-future pools                             | Low      | A-6, B-4, C L-3 | **Fixed.** Lock at most 60 days ahead; final at most 45 days after lock                                                                                                                                                                                     |
| 5   | An early `lock` could leave out an entry that landed just before it; the operator could void a pool still filling, before its lock time                                    | Low      | A-4, B-6, C L-1 | **Fixed.** `lock` names the entry count and total its root was built from and fails on a mismatch; a pool short of players is voided only from lock time on                                                                                                 |
| 6   | The $20,000 limit counts open and locked pools, not all USDC the program holds: unclaimed payouts come on top                                                              | Low      | A-5, B-7        | **Documented.** The limit is meant for money still in play; a cap on all held USDC would let the payees of finding 3 use it up. Comment and docs corrected                                                                                                  |
| 7   | Refunds and claims need the wallet's associated token account; whoever creates a missing one pays rent the wallet can take                                                 | Low      | B-5, C L-2      | **Accepted.** The backend creates a missing account before paying, at about 0.002 SOL, which the platform treats as a cost of paying out                                                                                                                    |
| 8   | `settle` may run any time after lock, and a wrong payouts root cannot be corrected                                                                                         | Info     | A-7, A-8, B-8   | **Accepted.** Settlement is the 2-of-3 multisig's call after the dispute window; signers recompute the root with `bracket-oracle-verify payouts` before signing                                                                                             |
| 9   | The pause stops no outgoing payment                                                                                                                                        | Info     | A-9             | **By design.** Money can never be stuck by the pause; a timed freeze on payouts is a candidate before mainnet                                                                                                                                               |
| 10  | Only the operator can `close` a finished pool                                                                                                                              | Info     | A-10            | **Accepted.** The backend closes pools; anyone-can-close is a candidate later                                                                                                                                                                               |
| 11  | The entry cutoff uses the cluster clock, which can drift from wall time                                                                                                    | Info     | A-11            | **Operational.** Lock times are set with a margin before the first match                                                                                                                                                                                    |
| 12  | The admin and the mint can never be changed                                                                                                                                | Info     | B-9             | **By design.** The admin is a timelocked multisig; a two-step admin handover is a candidate before mainnet                                                                                                                                                  |
| 13  | The entries root may arrive up to 30 minutes after entries close; on-chain entries carry no prediction hash                                                                | Info     | B-10            | **Accepted.** Predictions are signed by the player off chain and the root is public (rules decision of 2 December 2026)                                                                                                                                     |
| 14  | Docs and comments that contradicted the code: the operator "moves no money", pool rent "comes back", the open limit "caps the total at risk", an error message             | Info     | A-12, B-11      | **Fixed** in `docs/program.md`, the README, `SECURITY.md` and the code comments                                                                                                                                                                             |

## Changes and their tests

All in one pull request, on top of `041765a`:

- `settle` no longer takes the creator's account; `Pool.creator_owed` holds the creator's share, and
  `claim_creator` (instruction 14) pays it once to the creator's associated token account. A pool
  closes only when that share is paid. Tests: `tests/settle.litesvm.test.ts`, «claim_creator»,
  including the attack from finding 1 replayed against the new code.
- `Config.max_creator_share_bps` (from the reserved bytes; the account keeps its size) caps creator
  shares in `create_pool`, and no role key can be a creator — `CreatorShareAboveMax`,
  `CreatorIsRole`, `InvalidCreatorShareLimit`. Tests: `tests/pools.litesvm.test.ts` and the unit
  tests in `state.rs`.
- `reclaim_rent` closes entries of settled pools too; claim records still wait for `Closed`. Tests:
  `tests/rent.litesvm.test.ts`.
- `create_pool` refuses a lock more than 60 days away and a final more than 45 days after lock —
  `LockTooFar`, `RoundTooLong`.
- `lock(entries_root, entry_count, total_entered)` — `EntriesMismatch`, `TooEarlyToVoid`. Tests:
  `tests/lock.litesvm.test.ts`.
- The fuzz test models all of it: creator shares owed and paid once, stale lock snapshots, role keys
  as creators, schedules around both limits, entries reclaimed from settled pools.
- Every new check was mutation-tested: removing it makes a test fail.

Error 6036 changed from `MissingCreatorAccount` to `NothingOwedToCreator`; errors 6047–6053 are new.
The program has not been deployed with real money, so no deployed client depends on the old codes.
