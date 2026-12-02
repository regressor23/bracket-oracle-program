use anchor_lang::prelude::*;

/// Every refusal has its own code, so tests and clients can tell them apart.
#[error_code]
pub enum BracketOracleError {
    #[msg("Only the program's upgrade authority can initialize the config")]
    NotUpgradeAuthority,
    #[msg("Only the admin can update the config")]
    NotAdmin,
    #[msg("Only the settler can pause the program or settle a pool")]
    NotSettler,
    #[msg("Every role needs a real address")]
    MissingRole,
    #[msg("The operator key cannot hold another role")]
    OperatorSharesRole,
    #[msg("Limits must be positive and ordered: entry ≤ pool ≤ all open pools")]
    InvalidLimits,
    #[msg("Rake cannot exceed 10,000 bps")]
    InvalidRake,
    #[msg("The config update changes nothing")]
    EmptyConfigUpdate,
    #[msg("The pool currency must have 6 decimals like USDC")]
    MintDecimals,
    #[msg("Only the operator can create, lock and close pools")]
    NotOperator,
    #[msg("The mint is not the config's USDC mint")]
    WrongMint,
    #[msg("New pools and entries are paused")]
    ProgramPaused,
    #[msg("The entry fee must be positive and within the config limit")]
    InvalidEntryAmount,
    #[msg("The pool limit must fit one entry and the config limit")]
    InvalidPoolLimit,
    #[msg("The rake is above the config's largest rake")]
    RakeAboveMax,
    #[msg("A creator share needs a creator and cannot exceed 10,000 bps")]
    InvalidCreatorShare,
    #[msg("Entries per wallet must be 1, 2 or 3")]
    InvalidEntriesPerWallet,
    #[msg("The minimum of players must be at least 1 and fit in the pool limit")]
    InvalidMinPlayers,
    #[msg("Lock time must be in the future")]
    LockInPast,
    #[msg("The scheduled final cannot be before the lock")]
    FinalBeforeLock,
    #[msg("The pool would take the open pools above their total limit")]
    OpenLimitReached,
    #[msg("The pool is not open")]
    PoolNotOpen,
    #[msg("Entries closed at lock time")]
    EntriesClosed,
    #[msg("The wallet already has the most entries this pool allows")]
    TooManyEntries,
    #[msg("Entries of one wallet are numbered in order from 0")]
    EntryOutOfOrder,
    #[msg("The pool is full")]
    PoolFull,
    #[msg("Arithmetic overflow")]
    MathOverflow,
    #[msg("The entries root came later than 30 minutes after lock time")]
    RootDeadlinePassed,
    #[msg("The entries root cannot be empty")]
    EmptyEntriesRoot,
    #[msg("Only the settler can void before a deadline has passed")]
    VoidNotAllowed,
    #[msg("Only an open or locked pool can be voided")]
    PoolNotVoidable,
    #[msg("Refunds are paid only from a voided pool")]
    PoolNotVoided,
    #[msg("Only a locked pool can be settled")]
    PoolNotLocked,
    #[msg("Settlement came later than 21 days after the scheduled final")]
    SettleDeadlinePassed,
    #[msg("The payouts root cannot be empty")]
    EmptyPayoutsRoot,
    #[msg("Payouts and rake must add up to the entries exactly")]
    PayoutsMismatch,
    #[msg("The pool owes its creator nothing")]
    NothingOwedToCreator,
    #[msg("Claims are paid only from a settled pool")]
    PoolNotSettled,
    #[msg("A payout proof has at most 20 hashes")]
    ProofTooLong,
    #[msg("The proof does not lead to the payouts root")]
    InvalidProof,
    #[msg("The claim would pay out more than the payouts total")]
    ClaimExceedsPayouts,
    #[msg("Only the treasury can withdraw the rake")]
    NotTreasury,
    #[msg("The amount must be positive")]
    ZeroAmount,
    #[msg("The rake vault holds less than that")]
    InsufficientFees,
    #[msg("A pool closes only after every payout was claimed or every entry refunded")]
    PoolNotFinished,
    #[msg("Rent comes back from an entry once its pool is settled or closed, and from a claim record once it is closed")]
    PoolNotClosed,
    #[msg("Name exactly one account to close: an entry or a claim record")]
    ReclaimOneAccount,
    #[msg("A role key cannot be a league creator")]
    CreatorIsRole,
    #[msg("The creator share is above the config's largest creator share")]
    CreatorShareAboveMax,
    #[msg("Lock time is more than 60 days away")]
    LockTooFar,
    #[msg("The scheduled final is more than 45 days after the lock")]
    RoundTooLong,
    #[msg("The pool's entries differ from the ones the entries root was built from")]
    EntriesMismatch,
    #[msg(
        "Before lock time a pool short of players can be neither locked nor voided by the operator"
    )]
    TooEarlyToVoid,
    #[msg("Creator shares cannot exceed 10,000 bps")]
    InvalidCreatorShareLimit,
}
