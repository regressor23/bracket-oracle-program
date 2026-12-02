use trident_fuzz::fuzzing::*;

/// Trident's account storage. Unused: the fuzz test keeps its own model of every account in
/// `World` (test_fuzz.rs), so it can check balances and statuses against it.
#[derive(Default)]
pub struct AccountAddresses {
    _storage: Option<AddressStorage>,
}
