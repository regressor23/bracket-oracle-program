//! Stage 3, task 6: random sequences of every instruction against the program, with the eight
//! invariants of the stage 3 spec checked after each one.
//!
//! Each iteration starts from an empty chain: a USDC mint, a config with launch limits, six
//! funded players, a league creator. Flows then create pools with random (often invalid)
//! parameters, take entries, move the clock, lock with true and stale entry counts, void, refund,
//! settle with correct and wrong payout roots, claim with real and forged proofs, pay league
//! creators, withdraw rake, close pools, reclaim rent and pause. Signers are drawn from the right role and from everyone else: Trident does not check
//! signatures, so every account the instruction marks as a signer counts as signed, which is
//! exactly the attacker the program must refuse.
//!
//! What a flow learns from the chain is checked against an independent model (no program code is
//! reused here): who may sign, which limits apply, when deadlines pass, how the rake is computed
//! and how payout leaves are hashed.

use fuzz_accounts::*;
use sha2::{Digest, Sha256};
use trident_fuzz::fuzzing::*;
mod fuzz_accounts;
mod types;
use types::*;

const USDC: u64 = 1_000_000;
const START: i64 = 1_765_000_000;
const PLAYERS: usize = 6;
const PLAYER_USDC: u64 = 1_000 * USDC;
const ROOT_DEADLINE: i64 = 30 * 60;
const SETTLE_DEADLINE: i64 = 21 * 24 * 60 * 60;
const MAX_ENTRY: u64 = 25 * USDC;
const MAX_POOL: u64 = 5_000 * USDC;
const MAX_OPEN: u64 = 20_000 * USDC;
const MAX_RAKE_BPS: u16 = 1_000;
const MAX_CREATOR_SHARE_BPS: u16 = 3_000;
const MAX_LOCK_LEAD: i64 = 60 * 86_400;
const MAX_ROUND: i64 = 45 * 86_400;
/// Matches `upgrade_authority` in Trident.toml: [7; 32] in base58.
const DEPLOYER: Pubkey = Pubkey::new_from_array([7; 32]);
const TOKEN_PROGRAM: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const LOADER_V3: Pubkey = pubkey!("BPFLoaderUpgradeab1e11111111111111111111111");

/// The model of one pool, kept from the outside.
#[derive(Clone)]
struct PoolModel {
    address: Pubkey,
    vault: Pubkey,
    max_amount: u64,
    entry_amount: u64,
    entries_per_wallet: u8,
    /// Successful entries: (player, index).
    entries: Vec<(usize, u8)>,
    /// Payout leaves recorded at settle: (player, amount, proof).
    payouts: Vec<(usize, u64, Vec<[u8; 32]>)>,
    claimed: Vec<usize>,
    refunded: Vec<(usize, u8)>,
    reclaimed: Vec<Pubkey>,
    /// The creator's share recorded at settle, and whether `claim_creator` paid it.
    creator_share: u64,
    creator_paid: bool,
    /// Status rank last seen: 0 Open, 1 Locked, 2 Settled, 3 Voided, 4 Closed.
    status: u8,
}

#[derive(Default)]
struct World {
    admin: Pubkey,
    settler: Pubkey,
    operator: Pubkey,
    fee_payer: Pubkey,
    mint: Pubkey,
    config: Pubkey,
    fee_vault: Pubkey,
    treasury_ata: Pubkey,
    creator: Pubkey,
    creator_ata: Pubkey,
    players: Vec<(Pubkey, Pubkey)>,
    strangers: Vec<Pubkey>,
    pools: Vec<PoolModel>,
    supply: u64,
    next_pool: u32,
}

#[derive(FuzzTestMethods)]
struct FuzzTest {
    trident: Trident,
    fuzz_accounts: AccountAddresses,
    world: World,
}

fn rank(status: &PoolStatus) -> u8 {
    match status {
        PoolStatus::Open => 0,
        PoolStatus::Locked => 1,
        PoolStatus::Settled => 2,
        PoolStatus::Voided => 3,
        PoolStatus::Closed => 4,
    }
}

/// Allowed moves: Open → Locked | Voided, Locked → Settled | Voided, Settled | Voided → Closed.
fn allowed(from: u8, to: u8) -> bool {
    from == to
        || matches!(
            (from, to),
            (0, 1) | (0, 3) | (1, 2) | (1, 3) | (2, 4) | (3, 4)
        )
}

fn payout_leaf(pool: &Pubkey, wallet: &Pubkey, amount: u64) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update([0u8]);
    hasher.update(b"bracket-oracle:payout:v1");
    hasher.update(pool.as_ref());
    hasher.update(wallet.as_ref());
    hasher.update(amount.to_le_bytes());
    hasher.finalize().into()
}

fn node(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
    let (first, second) = if a <= b { (a, b) } else { (b, a) };
    let mut hasher = Sha256::new();
    hasher.update([1u8]);
    hasher.update(first);
    hasher.update(second);
    hasher.finalize().into()
}

/// Root and proofs, with the engine's tree rules: pairs left to right, an odd last hash moves up.
fn tree(leaves: &[[u8; 32]]) -> ([u8; 32], Vec<Vec<[u8; 32]>>) {
    let mut levels = vec![leaves.to_vec()];
    while levels.last().unwrap().len() > 1 {
        let level = levels.last().unwrap();
        let next = level
            .chunks(2)
            .map(|pair| {
                if pair.len() == 2 {
                    node(&pair[0], &pair[1])
                } else {
                    pair[0]
                }
            })
            .collect();
        levels.push(next);
    }
    let proofs = (0..leaves.len())
        .map(|leaf| {
            let mut position = leaf;
            let mut proof = Vec::new();
            for level in &levels[..levels.len() - 1] {
                let sibling = position ^ 1;
                if sibling < level.len() {
                    proof.push(level[sibling]);
                }
                position /= 2;
            }
            proof
        })
        .collect();
    (levels.last().unwrap()[0], proofs)
}

#[flow_executor]
impl FuzzTest {
    fn new() -> Self {
        Self {
            trident: Trident::default(),
            fuzz_accounts: AccountAddresses::default(),
            world: World::default(),
        }
    }

    // ------------------------------------------------------------------ helpers

    fn pda(&mut self, seeds: &[&[u8]]) -> Pubkey {
        self.trident
            .find_program_address(seeds, &bracket_oracle::program_id())
            .0
    }

    fn send(&mut self, ix: Instruction, name: &str) -> bool {
        self.trident
            .process_transaction(&[ix], Some(name))
            .is_success()
    }

    fn tokens(&mut self, account: &Pubkey) -> Option<u64> {
        let data = self.trident.get_account(account);
        if data.owner() != &TOKEN_PROGRAM || data.data().len() < 72 {
            return None;
        }
        Some(u64::from_le_bytes(data.data()[64..72].try_into().unwrap()))
    }

    fn pool_state(&mut self, address: &Pubkey) -> Option<Pool> {
        self.trident.get_account_with_type::<Pool>(address, 8)
    }

    fn config_state(&mut self) -> Config {
        let config = self.world.config;
        self.trident
            .get_account_with_type::<Config>(&config, 8)
            .expect("config")
    }

    fn now(&self) -> i64 {
        self.trident.get_current_timestamp()
    }

    /// The right key most of the time, anyone else otherwise.
    fn signer_or_other(&mut self, right: Pubkey) -> Pubkey {
        self.signer_with_odds(right, 3)
    }

    /// The right key `quarters` times in four, anyone else otherwise.
    fn signer_with_odds(&mut self, right: Pubkey, quarters: u8) -> Pubkey {
        if self.trident.random_from_range(0..4u8) < quarters {
            return right;
        }
        let mut pool = vec![
            self.world.admin,
            self.world.settler,
            self.world.operator,
            self.world.fee_payer,
        ];
        pool.extend(self.world.strangers.iter().copied());
        pool.extend(self.world.players.iter().map(|p| p.0));
        let i = self.trident.random_from_range(0..pool.len());
        pool[i]
    }

    fn pick_pool(&mut self) -> Option<usize> {
        if self.world.pools.is_empty() {
            return None;
        }
        Some(self.trident.random_from_range(0..self.world.pools.len()))
    }

    /// Four times in five a pool in one of the `wanted` statuses, if there is one; otherwise any.
    fn pick_pool_in(&mut self, wanted: &[u8]) -> Option<usize> {
        let matching: Vec<usize> = (0..self.world.pools.len())
            .filter(|i| wanted.contains(&self.world.pools[*i].status))
            .collect();
        if !matching.is_empty() && self.trident.random_from_range(0..5u8) > 0 {
            let i = self.trident.random_from_range(0..matching.len());
            return Some(matching[i]);
        }
        self.pick_pool()
    }

    fn ata(&mut self, owner: &Pubkey) -> Pubkey {
        let mint = self.world.mint;
        self.trident
            .get_associated_token_address(&mint, owner, &TOKEN_PROGRAM)
    }

    fn new_ata(&mut self, owner: &Pubkey, amount: u64) -> Pubkey {
        let payer = self.trident.payer().pubkey();
        let mint = self.world.mint;
        let mut ixs = vec![self
            .trident
            .initialize_associated_token_account(&payer, &mint, owner)];
        let ata = self.ata(owner);
        if amount > 0 {
            ixs.push(self.trident.mint_to(&ata, &mint, &payer, amount));
            self.world.supply += amount;
        }
        assert!(
            self.trident.process_transaction(&ixs, None).is_success(),
            "setup: ATA"
        );
        ata
    }

    // ------------------------------------------------------------------ setup

    #[init]
    fn start(&mut self) {
        self.world = World::default();
        self.trident.warp_to_timestamp(START);
        let payer = self.trident.payer().pubkey();
        self.trident.airdrop(&payer, 1_000 * LAMPORTS_PER_SOL);

        self.world.admin = self.trident.random_pubkey();
        self.world.settler = self.trident.random_pubkey();
        self.world.operator = self.trident.random_pubkey();
        self.world.fee_payer = self.trident.random_pubkey();
        self.world.creator = self.trident.random_pubkey();
        self.world.strangers = (0..3).map(|_| self.trident.random_pubkey()).collect();
        for key in [DEPLOYER, self.world.fee_payer] {
            self.trident.airdrop(&key, 100 * LAMPORTS_PER_SOL);
        }

        let mint = self.trident.random_keypair().pubkey();
        let ixs = self.trident.initialize_mint(&payer, &mint, 6, &payer, None);
        assert!(
            self.trident.process_transaction(&ixs, None).is_success(),
            "setup: mint"
        );
        self.world.mint = mint;

        for _ in 0..PLAYERS {
            let wallet = self.trident.random_pubkey();
            let ata = self.new_ata(&wallet, PLAYER_USDC);
            self.world.players.push((wallet, ata));
        }
        let (admin, creator) = (self.world.admin, self.world.creator);
        self.world.treasury_ata = self.new_ata(&admin, 0);
        self.world.creator_ata = self.new_ata(&creator, 0);

        self.world.config = self.pda(&[b"config"]);
        self.world.fee_vault = self.pda(&[b"fees", mint.as_ref()]);
        let program_data = self
            .trident
            .find_program_address(&[bracket_oracle::program_id().as_ref()], &LOADER_V3)
            .0;
        let ix = bracket_oracle::InitializeConfigInstruction::data(
            bracket_oracle::InitializeConfigInstructionData::new(
                ConfigRoles {
                    admin,
                    settler: self.world.settler,
                    operator: self.world.operator,
                    treasury: admin,
                },
                ConfigLimits {
                    max_entry_amount: MAX_ENTRY,
                    max_pool_amount: MAX_POOL,
                    max_open_amount: MAX_OPEN,
                    max_rake_bps: MAX_RAKE_BPS,
                    max_creator_share_bps: MAX_CREATOR_SHARE_BPS,
                },
            ),
        )
        .accounts(bracket_oracle::InitializeConfigInstructionAccounts::new(
            self.world.config,
            mint,
            DEPLOYER,
            program_data,
            self.world.fee_vault,
        ))
        .instruction();
        let result = self
            .trident
            .process_transaction(&[ix], Some("initialize_config"));
        if !result.is_success() {
            // Printed before the panic: Trident's progress bar hides panic messages in CI.
            eprintln!(
                "setup: config refused: {:?}\n{}",
                result.get_result(),
                result.logs()
            );
        }
        assert!(result.is_success(), "setup: config refused");
    }

    // ------------------------------------------------------------------ flows

    #[flow(weight = 8)]
    fn create_pool(&mut self) {
        self.world.next_pool += 1;
        let mut pool_id = [0u8; 16];
        pool_id[..4].copy_from_slice(&self.world.next_pool.to_le_bytes());
        let pool = self.pda(&[b"pool", &pool_id]);
        let vault = self.pda(&[b"vault", pool.as_ref()]);

        let now = self.now();
        // Three times in four a pool the rules allow, otherwise anything at all.
        let sensible = self.trident.random_from_range(0..4u8) > 0;
        let league = self.trident.random_bool();
        // A league names the league creator; now and then a role key tries to be one.
        let creator = if !league {
            Pubkey::default()
        } else if self.trident.random_from_range(0..8u8) > 0 {
            self.world.creator
        } else {
            [self.world.admin, self.world.settler, self.world.operator]
                [self.trident.random_from_range(0..3usize)]
        };
        let (
            entry_amount,
            max_amount,
            rake_bps,
            creator_share_bps,
            entries_per_wallet,
            min_players,
            lock_at,
            final_at,
        ) = if sensible {
            let entry_amount =
                [USDC, 5 * USDC, 25 * USDC, 1_000_003][self.trident.random_from_range(0..4usize)];
            let min_players = self.trident.random_from_range(1..5u32);
            let max_amount = self
                .trident
                .random_from_range(min_players as u64 * entry_amount..=MAX_POOL);
            let lock_at = now + self.trident.random_from_range(600..7_200i64);
            (
                entry_amount,
                max_amount,
                self.trident.random_from_range(0..=MAX_RAKE_BPS),
                if league {
                    self.trident.random_from_range(0..=MAX_CREATOR_SHARE_BPS)
                } else {
                    0
                },
                self.trident.random_from_range(1..=3u8),
                min_players,
                lock_at,
                lock_at + self.trident.random_from_range(0..5 * 86_400i64),
            )
        } else {
            // Mostly near now, sometimes around the 60-day limit, with rounds around 45 days.
            let lock_at = if self.trident.random_from_range(0..4u8) > 0 {
                now + self.trident.random_from_range(-300..7_200i64)
            } else {
                now + MAX_LOCK_LEAD + self.trident.random_from_range(-2..3i64)
            };
            let round = if self.trident.random_from_range(0..4u8) > 0 {
                self.trident.random_from_range(-60..(5 * 86_400i64))
            } else {
                MAX_ROUND + self.trident.random_from_range(-2..3i64)
            };
            (
                self.trident.random_from_range(0..30 * USDC),
                self.trident.random_from_range(0..6_000u64) * USDC,
                self.trident.random_from_range(0..1_200u16),
                self.trident.random_from_range(0..10_500u16),
                self.trident.random_from_range(0..5u8),
                self.trident.random_from_range(0..5u32),
                lock_at,
                lock_at + round,
            )
        };
        let operator = self.world.operator;
        let signer = self.signer_or_other(operator);
        let open_before = self.config_state().open_amount;
        let paused = self.config_state().paused;

        let ix = bracket_oracle::CreatePoolInstruction::data(
            bracket_oracle::CreatePoolInstructionData::new(CreatePoolParams {
                pool_id,
                contest_id: [3; 16],
                creator,
                entry_amount,
                max_amount,
                rake_bps,
                creator_share_bps,
                max_entries_per_wallet: entries_per_wallet,
                min_players,
                lock_at,
                final_at,
            }),
        )
        .accounts(bracket_oracle::CreatePoolInstructionAccounts::new(
            self.world.config,
            pool,
            vault,
            self.world.mint,
            signer,
            self.world.fee_payer,
        ))
        .instruction();
        let ok = self.send(ix, "create_pool");

        // An independent statement of every rule a new pool must meet.
        let valid = signer == operator
            && !paused
            && entry_amount > 0
            && entry_amount <= MAX_ENTRY
            && max_amount >= entry_amount
            && max_amount <= MAX_POOL
            && rake_bps <= MAX_RAKE_BPS
            && creator_share_bps <= 10_000
            && (creator != Pubkey::default() || creator_share_bps == 0)
            && creator_share_bps <= MAX_CREATOR_SHARE_BPS
            && ![self.world.admin, self.world.settler, self.world.operator].contains(&creator)
            && (1..=3).contains(&entries_per_wallet)
            && min_players >= 1
            && (min_players as u64) * entry_amount <= max_amount
            && lock_at > now
            && lock_at - now <= MAX_LOCK_LEAD
            && final_at >= lock_at
            && final_at - lock_at <= MAX_ROUND
            && open_before + max_amount <= MAX_OPEN;
        assert_eq!(ok, valid, "create_pool accepted = {ok}, rules say {valid}");
        if ok {
            self.world.pools.push(PoolModel {
                address: pool,
                vault,
                max_amount,
                entry_amount,
                entries_per_wallet,
                entries: vec![],
                payouts: vec![],
                claimed: vec![],
                refunded: vec![],
                reclaimed: vec![],
                creator_share: 0,
                creator_paid: false,
                status: 0,
            });
        }
        self.check();
    }

    #[flow(weight = 22)]
    fn enter(&mut self) {
        let Some(p) = self.pick_pool_in(&[0]) else {
            return;
        };
        let model = self.world.pools[p].clone();
        let player = self.trident.random_from_range(0..PLAYERS);
        let (wallet, ata) = self.world.players[player];
        let taken = model
            .entries
            .iter()
            .filter(|(who, _)| *who == player)
            .count() as u8;
        // Mostly the next index in order, sometimes any.
        let index = if self.trident.random_from_range(0..4u8) > 0 {
            taken
        } else {
            self.trident.random_from_range(0..4u8)
        };
        let entry = self.pda(&[b"entry", model.address.as_ref(), wallet.as_ref(), &[index]]);
        let previous = if index > 0 {
            self.pda(&[
                b"entry",
                model.address.as_ref(),
                wallet.as_ref(),
                &[index - 1],
            ])
        } else {
            bracket_oracle::program_id()
        };
        let before = self.pool_state(&model.address).expect("pool");
        let paused = self.config_state().paused;
        let balance = self.tokens(&ata).unwrap();
        let now = self.now();

        let ix = bracket_oracle::EnterInstruction::data(bracket_oracle::EnterInstructionData::new(
            index,
        ))
        .accounts(bracket_oracle::EnterInstructionAccounts::new(
            self.world.config,
            model.address,
            model.vault,
            entry,
            previous,
            ata,
            self.world.mint,
            wallet,
            self.world.fee_payer,
        ))
        .instruction();
        let ok = self.send(ix, "enter");

        let valid = !paused
            && rank(&before.status) == 0
            && now < before.lock_at
            && index == taken
            && index < model.entries_per_wallet
            && before.total_entered + model.entry_amount <= model.max_amount
            && balance >= model.entry_amount;
        assert_eq!(ok, valid, "enter accepted = {ok}, rules say {valid}");
        if ok {
            assert_eq!(self.tokens(&ata).unwrap(), balance - model.entry_amount);
            self.world.pools[p].entries.push((player, index));
        }
        self.check();
    }

    #[flow(weight = 6)]
    fn warp(&mut self) {
        // Mostly minutes around lock time, sometimes days, rarely past the settle deadline.
        let seconds = match self.trident.random_from_range(0..10u8) {
            0..=3 => self.trident.random_from_range(1..600i64),
            4..=6 => self.trident.random_from_range(600..3_600i64),
            7 | 8 => self.trident.random_from_range(3_600..86_400i64),
            _ => self.trident.random_from_range(20 * 86_400..26 * 86_400i64),
        };
        self.trident.forward_in_time(seconds);
    }

    #[flow(weight = 8)]
    fn lock(&mut self) {
        // Mostly an open pool that has its minimum of players, so it locks rather than voids.
        let open: Vec<usize> = (0..self.world.pools.len())
            .filter(|i| self.world.pools[*i].status == 0)
            .collect();
        let mut ready = Vec::new();
        for i in open {
            let address = self.world.pools[i].address;
            if let Some(pool) = self.pool_state(&address) {
                if pool.player_count >= pool.min_players {
                    ready.push(i);
                }
            }
        }
        let pick = if !ready.is_empty() && self.trident.random_from_range(0..5u8) > 0 {
            let i = self.trident.random_from_range(0..ready.len());
            Some(ready[i])
        } else {
            self.pick_pool_in(&[0])
        };
        let Some(p) = pick else {
            return;
        };
        let model = self.world.pools[p].clone();
        let operator = self.world.operator;
        let signer = self.signer_or_other(operator);
        let mut root = [0u8; 32];
        if self.trident.random_from_range(0..6u8) > 0 {
            self.trident.random_bytes(&mut root);
            root[0] |= 1;
        }
        let before = self.pool_state(&model.address).expect("pool");
        let now = self.now();
        // Mostly the entries the pool holds; sometimes a stale snapshot, as if an entry landed
        // after the backend built the root.
        let (entry_count, total_entered) = match self.trident.random_from_range(0..6u8) {
            0 => (before.entry_count.saturating_sub(1), before.total_entered),
            1 => (
                before.entry_count,
                before.total_entered.saturating_sub(model.entry_amount),
            ),
            _ => (before.entry_count, before.total_entered),
        };
        let ix = bracket_oracle::LockInstruction::data(bracket_oracle::LockInstructionData::new(
            root,
            entry_count,
            total_entered,
        ))
        .accounts(bracket_oracle::LockInstructionAccounts::new(
            self.world.config,
            model.address,
            signer,
        ))
        .instruction();
        let ok = self.send(ix, "lock");

        let too_few = before.player_count < before.min_players;
        let matches = entry_count == before.entry_count && total_entered == before.total_entered;
        let valid = signer == operator
            && rank(&before.status) == 0
            && now < before.lock_at + ROOT_DEADLINE
            && if too_few {
                // Voided for too few players only from lock time on.
                now >= before.lock_at
            } else {
                root != [0; 32] && matches
            };
        assert_eq!(ok, valid, "lock accepted = {ok}, rules say {valid}");
        if ok {
            let after = self.pool_state(&model.address).unwrap();
            let expected = if too_few { 3 } else { 1 };
            assert_eq!(rank(&after.status), expected, "lock: wrong status");
            if !too_few {
                assert_eq!(after.entries_root, root);
            }
        }
        self.check();
    }

    #[flow(weight = 5)]
    fn void(&mut self) {
        let Some(p) = self.pick_pool_in(&[0, 1]) else {
            return;
        };
        let model = self.world.pools[p].clone();
        let settler = self.world.settler;
        // The settler voids rarely, so most pools live on to settle; others try often.
        let signer = self.signer_with_odds(settler, 1);
        let before = self.pool_state(&model.address).expect("pool");
        let now = self.now();
        let ix = bracket_oracle::VoidInstruction::data(bracket_oracle::VoidInstructionData::new())
            .accounts(bracket_oracle::VoidInstructionAccounts::new(
                self.world.config,
                model.address,
                signer,
            ))
            .instruction();
        let ok = self.send(ix, "void");

        let status = rank(&before.status);
        let valid = match status {
            0 => signer == settler || now >= before.lock_at + ROOT_DEADLINE,
            1 => signer == settler || now >= before.final_at + SETTLE_DEADLINE,
            _ => false,
        };
        assert_eq!(ok, valid, "void accepted = {ok}, rules say {valid}");
        self.check();
    }

    #[flow(weight = 7)]
    fn refund(&mut self) {
        let Some(p) = self.pick_pool_in(&[3]) else {
            return;
        };
        let model = self.world.pools[p].clone();
        if model.entries.is_empty() {
            return;
        }
        let pick = self.trident.random_from_range(0..model.entries.len());
        let (player, index) = model.entries[pick];
        let (wallet, ata) = self.world.players[player];
        let entry = self.pda(&[b"entry", model.address.as_ref(), wallet.as_ref(), &[index]]);
        // Sometimes into someone else's account.
        let target = if self.trident.random_from_range(0..5u8) == 0 {
            self.world.players[(player + 1) % PLAYERS].1
        } else {
            ata
        };
        let before = self.pool_state(&model.address).expect("pool");
        let balance = self.tokens(&target).unwrap();
        let fee_payer = self.world.fee_payer;
        let ix =
            bracket_oracle::RefundInstruction::data(bracket_oracle::RefundInstructionData::new())
                .accounts(bracket_oracle::RefundInstructionAccounts::new(
                    self.world.config,
                    model.address,
                    model.vault,
                    entry,
                    target,
                    fee_payer,
                    self.world.mint,
                ))
                .instruction();
        let ok = self.send(ix, "refund");

        let valid = rank(&before.status) == 3
            && target == ata
            && !model.refunded.contains(&(player, index));
        assert_eq!(ok, valid, "refund accepted = {ok}, rules say {valid}");
        if ok {
            assert_eq!(self.tokens(&target).unwrap(), balance + model.entry_amount);
            self.world.pools[p].refunded.push((player, index));
        }
        self.check();
    }

    #[flow(weight = 10)]
    fn settle(&mut self) {
        let Some(p) = self.pick_pool_in(&[1]) else {
            return;
        };
        let model = self.world.pools[p].clone();
        let before = self.pool_state(&model.address).expect("pool");
        // Winners: distinct players who entered.
        let mut winners: Vec<usize> = model.entries.iter().map(|(who, _)| *who).collect();
        winners.sort();
        winners.dedup();
        if winners.is_empty() {
            winners.push(0);
        }
        let count = self.trident.random_from_range(1..=winners.len());
        winners.truncate(count);

        // The rake, computed here on its own: ⌊entries × bps / 10,000⌋.
        let rake = (before.total_entered as u128 * before.rake_bps as u128 / 10_000) as u64;
        let creator_share = (rake as u128 * before.creator_share_bps as u128 / 10_000) as u64;
        let mut total = before.total_entered.saturating_sub(rake);
        if self.trident.random_from_range(0..5u8) == 0 {
            // A wrong total: off by a little or a lot.
            total = match self.trident.random_from_range(0..3u8) {
                0 => total + 1,
                1 => total.saturating_sub(1),
                _ => before.total_entered,
            };
        }
        // Split the total among the winners; every amount positive when possible.
        let mut amounts = vec![0u64; winners.len()];
        let mut left = total;
        for (i, amount) in amounts.iter_mut().enumerate() {
            *amount = if i + 1 == winners.len() {
                left
            } else {
                let share = if left > 1 {
                    self.trident.random_from_range(1..left)
                } else {
                    left
                };
                left -= share;
                share
            };
        }
        let leaves: Vec<[u8; 32]> = winners
            .iter()
            .zip(&amounts)
            .map(|(who, amount)| payout_leaf(&model.address, &self.world.players[*who].0, *amount))
            .collect();
        let (root, proofs) = tree(&leaves);

        let settler = self.world.settler;
        let signer = self.signer_or_other(settler);
        let fee_before = self.tokens(&self.world.fee_vault.clone()).unwrap();
        let creator_before = self.tokens(&self.world.creator_ata.clone()).unwrap();
        let now = self.now();

        let ix = bracket_oracle::SettleInstruction::data(
            bracket_oracle::SettleInstructionData::new(root, total),
        )
        .accounts(bracket_oracle::SettleInstructionAccounts::new(
            self.world.config,
            model.address,
            model.vault,
            self.world.fee_vault,
            self.world.mint,
            signer,
        ))
        .instruction();
        let ok = self.send(ix, "settle");

        // No account outside the program takes part, so only these rules decide.
        let valid = signer == settler
            && rank(&before.status) == 1
            && now < before.final_at + SETTLE_DEADLINE
            && total + rake == before.total_entered;
        assert_eq!(ok, valid, "settle accepted = {ok}, rules say {valid}");
        if ok {
            let fee_vault = self.world.fee_vault;
            let creator_ata = self.world.creator_ata;
            assert_eq!(
                self.tokens(&fee_vault).unwrap(),
                fee_before + rake - creator_share
            );
            // The creator's part stays in the vault until `claim_creator`.
            assert_eq!(self.tokens(&creator_ata).unwrap(), creator_before);
            let after = self.pool_state(&model.address).unwrap();
            assert_eq!(after.creator_owed, creator_share, "settle: creator owed");
            self.world.pools[p].creator_share = creator_share;
            self.world.pools[p].payouts = winners
                .iter()
                .zip(amounts)
                .zip(proofs)
                .map(|((who, amount), proof)| (*who, amount, proof))
                .collect();
        }
        self.check();
    }

    #[flow(weight = 11)]
    fn claim(&mut self) {
        let Some(p) = self.pick_pool_in(&[2]) else {
            return;
        };
        let model = self.world.pools[p].clone();
        // A real payout most of the time; otherwise a forged amount, wallet or proof.
        let (mut player, mut amount, mut proof) = if model.payouts.is_empty() {
            (0, USDC, vec![])
        } else {
            let pick = self.trident.random_from_range(0..model.payouts.len());
            model.payouts[pick].clone()
        };
        let mut genuine = !model.payouts.is_empty();
        match self.trident.random_from_range(0..6u8) {
            0 => {
                amount += self.trident.random_from_range(1..10 * USDC);
                genuine = false;
            }
            1 => {
                let other = (player + 1) % PLAYERS;
                genuine = genuine
                    && model
                        .payouts
                        .iter()
                        .any(|(w, a, pr)| *w == other && *a == amount && *pr == proof);
                player = other;
            }
            2 => {
                proof.push([9; 32]);
                genuine = false;
            }
            _ => {}
        }
        let (wallet, ata) = self.world.players[player];
        let claim_status = self.pda(&[b"claim", model.address.as_ref(), wallet.as_ref()]);
        let before = self.pool_state(&model.address).expect("pool");
        let balance = self.tokens(&ata).unwrap();
        let ix = bracket_oracle::ClaimInstruction::data(bracket_oracle::ClaimInstructionData::new(
            amount, proof,
        ))
        .accounts(bracket_oracle::ClaimInstructionAccounts::new(
            self.world.config,
            model.address,
            model.vault,
            claim_status,
            wallet,
            ata,
            self.world.mint,
            self.world.fee_payer,
        ))
        .instruction();
        let ok = self.send(ix, "claim");

        let valid = rank(&before.status) == 2 && genuine && !model.claimed.contains(&player);
        assert_eq!(ok, valid, "claim accepted = {ok}, rules say {valid}");
        if ok {
            assert_eq!(self.tokens(&ata).unwrap(), balance + amount);
            self.world.pools[p].claimed.push(player);
        }
        self.check();
    }

    #[flow(weight = 3)]
    fn claim_creator(&mut self) {
        let Some(p) = self.pick_pool_in(&[2]) else {
            return;
        };
        let model = self.world.pools[p].clone();
        let before = self.pool_state(&model.address).expect("pool");
        // Mostly the creator's own account; sometimes a player's.
        let creator_ata = self.world.creator_ata;
        let target = if self.trident.random_from_range(0..5u8) > 0 {
            creator_ata
        } else {
            self.world.players[self.trident.random_from_range(0..PLAYERS)].1
        };
        let balance = self.tokens(&target).unwrap();
        let ix = bracket_oracle::ClaimCreatorInstruction::data(
            bracket_oracle::ClaimCreatorInstructionData::new(),
        )
        .accounts(bracket_oracle::ClaimCreatorInstructionAccounts::new(
            self.world.config,
            model.address,
            model.vault,
            target,
            self.world.mint,
        ))
        .instruction();
        let ok = self.send(ix, "claim_creator");

        let valid = rank(&before.status) == 2
            && model.creator_share > 0
            && !model.creator_paid
            && before.creator == self.world.creator
            && target == creator_ata;
        assert_eq!(
            ok, valid,
            "claim_creator accepted = {ok}, rules say {valid}"
        );
        if ok {
            assert_eq!(self.tokens(&target).unwrap(), balance + model.creator_share);
            self.world.pools[p].creator_paid = true;
        }
        self.check();
    }

    #[flow(weight = 4)]
    fn withdraw_fees(&mut self) {
        let admin = self.world.admin;
        let signer = self.signer_or_other(admin);
        let fee_vault = self.world.fee_vault;
        let available = self.tokens(&fee_vault).unwrap();
        let amount = self.trident.random_from_range(0..=available + 2);
        let to = if signer == admin {
            self.world.treasury_ata
        } else {
            self.ata(&signer)
        };
        let ix = bracket_oracle::WithdrawFeesInstruction::data(
            bracket_oracle::WithdrawFeesInstructionData::new(amount),
        )
        .accounts(bracket_oracle::WithdrawFeesInstructionAccounts::new(
            self.world.config,
            fee_vault,
            to,
            self.world.mint,
            signer,
        ))
        .instruction();
        let ok = self.send(ix, "withdraw_fees");
        let valid = signer == admin && amount > 0 && amount <= available;
        assert_eq!(
            ok, valid,
            "withdraw_fees accepted = {ok}, rules say {valid}"
        );
        self.check();
    }

    #[flow(weight = 6)]
    fn close(&mut self) {
        let Some(p) = self.pick_pool_in(&[2, 3]) else {
            return;
        };
        let model = self.world.pools[p].clone();
        let operator = self.world.operator;
        let signer = self.signer_or_other(operator);
        let before = self.pool_state(&model.address).expect("pool");
        let fee_payer = self.world.fee_payer;
        let ix =
            bracket_oracle::CloseInstruction::data(bracket_oracle::CloseInstructionData::new())
                .accounts(bracket_oracle::CloseInstructionAccounts::new(
                    self.world.config,
                    model.address,
                    model.vault,
                    self.world.fee_vault,
                    fee_payer,
                    self.world.mint,
                    signer,
                ))
                .instruction();
        let ok = self.send(ix, "close");
        let finished = match rank(&before.status) {
            2 => before.paid_out == before.payouts_total && before.creator_owed == 0,
            3 => before.refunded == before.total_entered,
            _ => false,
        };
        let valid = signer == operator && finished;
        assert_eq!(ok, valid, "close accepted = {ok}, rules say {valid}");
        if ok {
            assert!(
                self.tokens(&model.vault).is_none(),
                "close: the vault is still there"
            );
        }
        self.check();
    }

    #[flow(weight = 5)]
    fn reclaim_rent(&mut self) {
        let Some(p) = self.pick_pool_in(&[2, 4]) else {
            return;
        };
        let model = self.world.pools[p].clone();
        let before = self.pool_state(&model.address).expect("pool");
        let none = bracket_oracle::program_id();
        let (entry, claim_status, target) = if self.trident.random_bool()
            && !model.entries.is_empty()
        {
            let pick = self.trident.random_from_range(0..model.entries.len());
            let (who, index) = model.entries[pick];
            let wallet = self.world.players[who].0;
            let entry = self.pda(&[b"entry", model.address.as_ref(), wallet.as_ref(), &[index]]);
            (entry, none, entry)
        } else if !model.claimed.is_empty() {
            let pick = self.trident.random_from_range(0..model.claimed.len());
            let wallet = self.world.players[model.claimed[pick]].0;
            let claim = self.pda(&[b"claim", model.address.as_ref(), wallet.as_ref()]);
            (none, claim, claim)
        } else {
            return;
        };
        let exists = self.trident.get_account(&target).lamports() > 0;
        let fee_payer = self.world.fee_payer;
        let ix = bracket_oracle::ReclaimRentInstruction::data(
            bracket_oracle::ReclaimRentInstructionData::new(),
        )
        .accounts(bracket_oracle::ReclaimRentInstructionAccounts::new(
            model.address,
            entry,
            claim_status,
            fee_payer,
        ))
        .instruction();
        let ok = self.send(ix, "reclaim_rent");
        // An entry once the pool is settled or closed; a claim record only once it is closed.
        let status = rank(&before.status);
        let valid = exists && (status == 4 || (status == 2 && entry != none));
        assert_eq!(ok, valid, "reclaim_rent accepted = {ok}, rules say {valid}");
        if ok {
            self.world.pools[p].reclaimed.push(target);
        }
        self.check();
    }

    #[flow(weight = 5)]
    fn pause_or_resume(&mut self) {
        let config = self.world.config;
        // Pause one time in four: a paused program takes no pools or entries.
        let ix = if self.trident.random_from_range(0..4u8) == 0 {
            let settler = self.world.settler;
            let signer = self.signer_or_other(settler);
            let ix =
                bracket_oracle::PauseInstruction::data(bracket_oracle::PauseInstructionData::new())
                    .accounts(bracket_oracle::PauseInstructionAccounts::new(
                        config, signer,
                    ))
                    .instruction();
            let ok = self.send(ix, "pause");
            assert_eq!(ok, signer == settler, "pause accepted = {ok}");
            return self.check();
        } else {
            let admin = self.world.admin;
            let signer = self.signer_or_other(admin);
            let update = ConfigUpdate {
                settler: None,
                operator: None,
                treasury: None,
                max_entry_amount: None,
                max_pool_amount: None,
                max_open_amount: None,
                max_rake_bps: None,
                max_creator_share_bps: None,
                paused: Some(false),
            };
            (
                bracket_oracle::UpdateConfigInstruction::data(
                    bracket_oracle::UpdateConfigInstructionData::new(update),
                )
                .accounts(bracket_oracle::UpdateConfigInstructionAccounts::new(
                    config, signer,
                ))
                .instruction(),
                signer == admin,
            )
        };
        let (ix, valid) = ix;
        let ok = self.send(ix, "resume");
        assert_eq!(ok, valid, "resume accepted = {ok}");
        self.check();
    }

    // ------------------------------------------------------------------ invariants

    /// The eight invariants of the stage 3 spec, plus token conservation.
    fn check(&mut self) {
        let mut tokens: u64 = 0;
        let mut open: u64 = 0;
        let pools = self.world.pools.clone();
        for (i, model) in pools.iter().enumerate() {
            let pool = self
                .pool_state(&model.address)
                .expect("a pool account never disappears");
            let status = rank(&pool.status);
            // 2. Statuses only move forward.
            assert!(
                allowed(model.status, status),
                "pool {i}: status moved from {} to {status}",
                model.status
            );
            self.world.pools[i].status = status;
            // 8. Limits hold; no entries beyond the pool limit.
            assert!(
                pool.total_entered <= pool.max_amount,
                "pool {i}: above its limit"
            );
            assert!(
                pool.refunded <= pool.total_entered,
                "pool {i}: refunded more than entered"
            );
            let vault = self.tokens(&model.vault);
            if status == 4 {
                assert!(vault.is_none(), "pool {i}: closed with a vault");
            } else {
                let vault = vault.expect("an open pool has a vault");
                tokens += vault;
                // 1. The vault holds exactly what entered and has not left; a league creator's
                // unpaid share is still in it.
                let owed = pool.total_entered - pool.refunded - pool.paid_out - pool.rake_amount
                    + pool.creator_owed;
                assert_eq!(vault, owed, "pool {i}: vault {vault} != owed {owed}");
            }
            match status {
                0 | 1 => open += pool.max_amount,
                2 | 4 if pool.payouts_total > 0 || pool.rake_amount > 0 => {
                    // 3. Payouts and rake add up to the entries; never more paid than owed.
                    assert_eq!(
                        pool.payouts_total + pool.rake_amount,
                        pool.total_entered,
                        "pool {i}: payouts + rake"
                    );
                    assert!(
                        pool.paid_out <= pool.payouts_total,
                        "pool {i}: paid out too much"
                    );
                    // The creator is owed its share until paid, once, and never more.
                    let expected = if model.creator_paid {
                        0
                    } else {
                        model.creator_share
                    };
                    assert_eq!(pool.creator_owed, expected, "pool {i}: creator owed");
                    assert!(
                        pool.creator_owed <= pool.rake_amount,
                        "pool {i}: creator owed above the rake"
                    );
                }
                3 => {
                    // 4. A voided pool takes no rake.
                    assert_eq!(pool.rake_amount, 0, "pool {i}: rake on a voided pool");
                    assert_eq!(pool.paid_out, 0, "pool {i}: payouts from a voided pool");
                }
                _ => {}
            }
            // 7. One claim per wallet, exactly the leaf's amount.
            let claimed: u64 = model
                .claimed
                .iter()
                .map(|who| model.payouts.iter().find(|(w, _, _)| w == who).unwrap().1)
                .sum();
            assert_eq!(
                pool.paid_out, claimed,
                "pool {i}: paid_out != claimed leaves"
            );
            // 4. Each entry refunded at most once.
            assert_eq!(
                pool.refunded,
                model.refunded.len() as u64 * model.entry_amount,
                "pool {i}: refunded != entries refunded"
            );
        }
        // 8. The open limit: every open pool's limit is reserved, and the total stays within it.
        let config = self.config_state();
        assert_eq!(
            config.open_amount, open,
            "open_amount {} != {open}",
            config.open_amount
        );
        assert!(config.open_amount <= MAX_OPEN, "open pools above the limit");

        // Tokens never appear or vanish: players, vaults, the rake vault, treasury and creator.
        let players = self.world.players.clone();
        for (_, ata) in &players {
            tokens += self.tokens(ata).unwrap();
        }
        for account in [
            self.world.fee_vault,
            self.world.treasury_ata,
            self.world.creator_ata,
        ] {
            tokens += self.tokens(&account).unwrap();
        }
        assert_eq!(
            tokens, self.world.supply,
            "tokens {tokens} != supply {}",
            self.world.supply
        );
    }

    #[end]
    fn end(&mut self) {
        self.check();
    }
}

fn main() {
    // 1,000 iterations of up to 200 random flows each; CI runs fewer (see .github/workflows).
    let iterations = std::env::var("FUZZ_ITERATIONS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(1_000);
    let flows = std::env::var("FUZZ_FLOWS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(200);
    FuzzTest::fuzz(iterations, flows);
}
