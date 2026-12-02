//! Payout leaves and merkle proofs, byte for byte as in the engine's `roots/payouts.ts` and
//! `roots/merkle.ts`:
//!
//! - leaf = SHA-256(0x00 || "bracket-oracle:payout:v1" || pool || wallet || amount u64 LE)
//! - node = SHA-256(0x01 || smaller || larger) of the two child hashes
//! - a proof is the sibling hashes from the leaf up to the root

use anchor_lang::prelude::Pubkey;
use solana_sha256_hasher::hashv;

pub const LEAF_PREFIX: u8 = 0x00;
pub const NODE_PREFIX: u8 = 0x01;
pub const PAYOUT_LEAF_DOMAIN: &[u8] = b"bracket-oracle:payout:v1";

/// The leaf hash of what `wallet` may claim from `pool`.
pub fn payout_leaf_hash(pool: &Pubkey, wallet: &Pubkey, amount: u64) -> [u8; 32] {
    hashv(&[
        &[LEAF_PREFIX],
        PAYOUT_LEAF_DOMAIN,
        pool.as_ref(),
        wallet.as_ref(),
        &amount.to_le_bytes(),
    ])
    .to_bytes()
}

/// SHA-256(0x01 || smaller || larger): pairs are sorted, so a proof needs no left or right flags.
pub fn node_hash(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
    let (first, second) = if a <= b { (a, b) } else { (b, a) };
    hashv(&[&[NODE_PREFIX], first, second]).to_bytes()
}

/// True when the leaf and the proof lead to the root.
pub fn verify_proof(leaf: [u8; 32], proof: &[[u8; 32]], root: &[u8; 32]) -> bool {
    proof
        .iter()
        .fold(leaf, |hash, sibling| node_hash(&hash, sibling))
        == *root
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::str::FromStr;

    /// Written by `packages/engine/roots/generate-payout-vectors.py`; the engine reads it too.
    const VECTORS: &str = include_str!("../../../packages/engine/roots/payout-vectors.json");

    fn hex32(text: &str) -> [u8; 32] {
        let bytes: Vec<u8> = (0..text.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&text[i..i + 2], 16).unwrap())
            .collect();
        bytes.try_into().unwrap()
    }

    fn cases() -> Vec<serde_json::Value> {
        let vectors: serde_json::Value = serde_json::from_str(VECTORS).unwrap();
        vectors["cases"].as_array().unwrap().clone()
    }

    fn amount_of(case: &serde_json::Value, wallet: &str) -> u64 {
        let leaf = case["leaves"]
            .as_array()
            .unwrap()
            .iter()
            .find(|leaf| leaf["wallet"] == wallet)
            .unwrap();
        leaf["amount"].as_str().unwrap().parse().unwrap()
    }

    #[test]
    fn reproduces_the_engine_vectors() {
        let cases = cases();
        assert_eq!(cases.len(), 4);
        for case in cases {
            let root = hex32(case["root"].as_str().unwrap());
            let pool = Pubkey::from_str(case["leaves"][0]["pool"].as_str().unwrap()).unwrap();
            for row in case["tree"].as_array().unwrap() {
                let wallet_text = row["wallet"].as_str().unwrap();
                let wallet = Pubkey::from_str(wallet_text).unwrap();
                let amount = amount_of(&case, wallet_text);

                let leaf = payout_leaf_hash(&pool, &wallet, amount);
                assert_eq!(
                    leaf,
                    hex32(row["hash"].as_str().unwrap()),
                    "{}",
                    case["name"]
                );

                let mut bytes = PAYOUT_LEAF_DOMAIN.to_vec();
                bytes.extend_from_slice(pool.as_ref());
                bytes.extend_from_slice(wallet.as_ref());
                bytes.extend_from_slice(&amount.to_le_bytes());
                let expected_bytes: Vec<u8> = (0..row["bytes"].as_str().unwrap().len())
                    .step_by(2)
                    .map(|i| {
                        u8::from_str_radix(&row["bytes"].as_str().unwrap()[i..i + 2], 16).unwrap()
                    })
                    .collect();
                assert_eq!(bytes, expected_bytes);

                let proof: Vec<[u8; 32]> = row["proof"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|h| hex32(h.as_str().unwrap()))
                    .collect();
                assert!(verify_proof(leaf, &proof, &root), "{}", case["name"]);
                // Another amount for the same wallet never passes.
                let inflated = payout_leaf_hash(&pool, &wallet, amount.wrapping_add(1));
                assert!(!verify_proof(inflated, &proof, &root));
                // Nor the same amount for another pool.
                let other_pool = payout_leaf_hash(&Pubkey::new_unique(), &wallet, amount);
                assert!(!verify_proof(other_pool, &proof, &root));
            }
        }
    }

    #[test]
    fn node_hash_does_not_depend_on_order() {
        let a = [1u8; 32];
        let b = [2u8; 32];
        assert_eq!(node_hash(&a, &b), node_hash(&b, &a));
        assert_ne!(node_hash(&a, &b), node_hash(&a, &a));
    }

    #[test]
    fn a_leaf_is_never_a_node() {
        // The prefixes keep the 64 bytes of two child hashes from passing for leaf data.
        let a = [3u8; 32];
        let b = [4u8; 32];
        let as_node = node_hash(&a, &b);
        let as_leaf = hashv(&[&[LEAF_PREFIX], &a, &b]).to_bytes();
        assert_ne!(as_node, as_leaf);
    }
}
