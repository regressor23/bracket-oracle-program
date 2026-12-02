> Published as written by the reviewer, at commit `041765a`. Paths under `/home/claude/work` are the reviewer's scratch space. Outcomes of each finding: [README](README.md).

# Security review C — Gemini 4 Hydrogen (Google AI Studio)

Model: `gemini-4-hydrogen`, thinking level High, no tools (search grounding and URL context off).
Input: the review brief plus a line-numbered bundle of `programs/bracket_oracle/` (Cargo.toml and
all of `src/`), `docs/program.md`, `SECURITY.md` and `packages/engine/roots/README.md` at commit
`041765a`, fetched from the public repository (47,648 input tokens). Run on 2 December 2026, 3 min
24 s. The model read the code only; it did not run anything. Transcribed from the AI Studio answer
with formatting tidied; wording and judgements are the model's.

## 1. Summary

Critical 0, high 1, medium 1, low 3, informational 0.

## 2. Findings

### H-1 — A league creator can permanently block `settle` by reassigning its ATA

- Severity: high. Confidence: high.
- Location: `instructions/settle.rs:29-35`, `instructions/settle.rs:71-83`.
- What is wrong: when `creator_share > 0`, `settle` requires `creator_token`, constrained with
  `associated_token::mint = usdc_mint, associated_token::authority = pool.creator`. In Anchor 1.2.1
  this checks both the canonical ATA address and `creator_token.owner == pool.creator`. In classic SPL
  Token the owner of an ATA can change its owner at any time with
  `set_authority(AccountOwner)`. The ATA address is then occupied and cannot be re-created with
  `create_associated_token_account_idempotent`, and `settle` has no fallback destination (the same
  happens if USDC's freeze authority freezes the account).
- Scenario: a league pool with `creator = attacker` and `creator_share_bps > 0` locks; before
  `settle` (for example when the creator's bracket is losing) the creator reassigns its USDC ATA to a
  dead address; `settle` fails with `ConstraintTokenOwner`; the pool can only be voided (by the
  settler, or by anyone after the 21-day settle deadline), forcing full refunds.
- Fix: do not pay `creator_share` to an external ATA inside `settle`. Record it on the pool (keep the
  tokens in the vault) and let the creator take it with a separate `claim_creator` instruction, or
  send the share to the fee vault when `creator_token` is omitted or invalid.

### M-1 — Any entrant or winner can permanently block `close` and `reclaim_rent` for a whole pool

- Severity: medium. Confidence: high.
- Location: `instructions/refund.rs:34-40`, `instructions/claim.rs:36-42`, `state.rs:245-251`,
  `instructions/close_pool.rs:41-45`, `instructions/reclaim_rent.rs:39-43`.
- What is wrong: `refund` and `claim` pay only into the wallet's ATA owned by the wallet. A wallet
  that reassigns its ATA (or whose account USDC freezes) makes its own refund or claim fail for good.
  `is_finished` needs `paid_out == payouts_total` or `refunded == total_entered`, `close` needs
  `is_finished`, and `reclaim_rent` needs `Closed`.
- Scenario: a griefer enters a pool, then reassigns its ATA. In a voided pool its refund fails
  forever; in a settled pool where it won, its claim fails forever. The pool never closes: the vault
  rent, every other entry's rent and every claim record's rent stay locked, with the griefer's USDC.
- Fix: let `reclaim_rent` close entries as soon as the pool is `Settled`; add a claim/refund expiry
  after which `close` sweeps what cannot be paid to the fee vault and closes the pool.

### L-1 — An early `lock` races with `enter`, so the entries root can miss on-chain entries

- Severity: low. Confidence: high.
- Location: `instructions/lock.rs:24-66`, `instructions/enter.rs:54-75`.
- What is wrong: `lock` may run before `lock_at` (it checks only `now < root_deadline`), while `enter`
  stays open until `lock_at`. `lock` takes only the 32-byte root and does not check `entry_count` or
  `total_entered` against what the root was built from.
- Scenario: with 100 entries and the schedule moved forward, the operator builds the root and sends
  `lock`; an `enter` lands just before it; the pool holds 101 entries but the root covers 100.
- Fix: pass `expected_entry_count` to `lock` and fail on mismatch (or require `now >= lock_at`).

### L-2 — `enter` accepts any token account, but `refund` and `claim` need an existing ATA

- Severity: low. Confidence: high.
- Location: `instructions/enter.rs:39-45`, `instructions/refund.rs:34-40`, `instructions/claim.rs:36-42`.
- What is wrong: `enter` checks only mint and authority of `player_token`; `refund` and `claim`
  require an initialised canonical ATA.
- Scenario: a player enters from an auxiliary account and never creates (or later closes) the ATA;
  a backend crank must create it and pay about 0.002039 SOL of rent it cannot recover.
- Fix: require the ATA in `enter` (reduces, does not remove the case), and/or let the wallet name its
  own destination when it signs.

### L-3 — A compromised operator can escape the 21-day timeout and divert the whole rake

- Severity: low. Confidence: high.
- Location: `state.rs:369-398`, `instructions/create_pool.rs:48-112`.
- What is wrong: `CreatePoolParams::validate` sets no upper bound on `lock_at` or `final_at` and lets
  the operator choose any `creator` with `creator_share_bps = 10,000`.
- Scenario: a stolen operator key fills `max_open_amount` with pools whose `final_at` is near
  `i64::MAX - SETTLE_DEADLINE_SECS` (no permissionless timeout void) and with
  `creator = attacker, creator_share_bps = 10,000` (the whole rake if settled, or H-1 to block
  settlement). Principal stays safe because the settler can void and the admin can rotate the operator.
- Fix: bound `lock_at - now` and `final_at - lock_at` in `validate`; optionally a
  `max_creator_share_bps` in the config.

## 3. Checked and found sound

- `initialize_config` binds the program, its program-data account and the upgrade authority, so the
  config cannot be front-run after deploy.
- Roles: no default keys; the operator cannot hold another role; `update_config` validates the result
  as a whole; admin and mint are immutable.
- Classic SPL Token only: `Account<Mint>`, `Account<TokenAccount>` and `Program<Token>` reject Token-2022.
- PDA seeds are distinct in prefix and length (6, 20, 37, 36, 69, 70 bytes): no collisions or
  cross-pool / fee-vault substitution.
- One account in two roles: vault, fee vault, payee accounts, treasury account, entry and claim
  record cannot stand in for each other.
- Arithmetic: `split_rake` in u128 rounding down, `creator_share <= rake`, and
  `payouts_total + rake == total_entered` enforced.
- `open_amount` reserved once and released at most once per pool (lock below minimum, void, settle).
- State machine: statuses only move forward; the pool is never closed, so ids are not reused; a
  refund closes the entry; claim records use `init` and close only after `Closed`.
- Entry numbering: `index < max_entries_per_wallet`, previous entry required, a player counted once.
- Merkle: leaf and node domain separation, proofs bound to pool and wallet, at most 20 levels,
  claims capped at `payouts_total`.
- Time boundaries: `enter < lock_at`, `lock < root_deadline` vs void `>= root_deadline`,
  `settle < settle_deadline` vs void `>= settle_deadline`.
- Donated tokens do not affect counters and are swept at `close`; the pause blocks only
  `create_pool` and `enter`.
- Pre-funded PDAs: Anchor's `init` handles accounts that already hold lamports, so pre-funding does
  not block any of the program's accounts.
