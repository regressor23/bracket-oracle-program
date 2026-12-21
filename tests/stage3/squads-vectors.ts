// Test vectors for the monorepo worker's Squads v4 encoder (ADR 0015, section 3): the settle
// proposal it creates, approves and executes, built here with the official @sqds/multisig SDK
// from fixed keys. The worker's tests compare their bytes with this output, so the worker needs
// neither the SDK nor web3.js.
//
//   node --experimental-strip-types stage3/squads-vectors.ts > squads-vectors.json   (from tests/)

import { createHash } from 'node:crypto';
import * as multisig from '@sqds/multisig';
import {
  Keypair,
  PublicKey,
  type TransactionInstruction,
  TransactionInstruction as Instruction,
  TransactionMessage,
} from '@solana/web3.js';

const SQUADS = new PublicKey('SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf');
const key = (n: number) => Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey;

const program = new PublicKey('8RDMewh6hyF8dhHxsKDZZrhjnqkymtxLyHnHZaADciLv');
const multisigPda = key(1);
const member = key(2);
const payer = key(3);
const [vault] = multisig.getVaultPda({ multisigPda, index: 0, programId: SQUADS });
const index = 7n;
const blockhash = PublicKey.default.toBase58();

const seed = (s: string) => Buffer.from(s);
const pda = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, program)[0];
const config = pda(seed('config'));
const pool = key(4);
const mint = key(5);
const settle = new Instruction({
  programId: program,
  keys: [
    { pubkey: config, isSigner: false, isWritable: true },
    { pubkey: pool, isSigner: false, isWritable: true },
    { pubkey: pda(seed('vault'), pool.toBuffer()), isSigner: false, isWritable: true },
    { pubkey: pda(seed('fees'), mint.toBuffer()), isSigner: false, isWritable: true },
    { pubkey: mint, isSigner: false, isWritable: false },
    { pubkey: vault, isSigner: true, isWritable: false },
    {
      pubkey: new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'),
      isSigner: false,
      isWritable: false,
    },
  ],
  data: Buffer.concat([
    createHash('sha256').update('global:settle').digest().subarray(0, 8),
    Buffer.alloc(32, 0xab),
    Buffer.from(new BigUint64Array([45_000_000n]).buffer),
  ]),
});

const view = (ix: TransactionInstruction) => ({
  program: ix.programId.toBase58(),
  accounts: ix.keys.map((k) => ({
    address: k.pubkey.toBase58(),
    signer: k.isSigner,
    writable: k.isWritable,
  })),
  data: Buffer.from(ix.data).toString('hex'),
});

const message = new TransactionMessage({
  payerKey: vault,
  recentBlockhash: blockhash,
  instructions: [settle],
});
const create = multisig.instructions.vaultTransactionCreate({
  multisigPda,
  transactionIndex: index,
  creator: member,
  rentPayer: payer,
  vaultIndex: 0,
  ephemeralSigners: 0,
  transactionMessage: message,
  programId: SQUADS,
});
const proposal = multisig.instructions.proposalCreate({
  multisigPda,
  creator: member,
  rentPayer: payer,
  transactionIndex: index,
  programId: SQUADS,
});
const approve = multisig.instructions.proposalApprove({
  multisigPda,
  transactionIndex: index,
  member,
  programId: SQUADS,
});

// Execute reads the vault transaction account: give the SDK the one `create` would make.
const bytes = multisig.utils.transactionMessageToMultisigTransactionMessageBytes({
  message,
  vaultPda: vault,
});
const [decoded] = multisig.types.transactionMessageBeet.deserialize(Buffer.from(bytes));
const [transactionPda] = multisig.getTransactionPda({ multisigPda, index, programId: SQUADS });
const account = multisig.accounts.VaultTransaction.fromArgs({
  multisig: multisigPda,
  creator: member,
  index,
  bump: 255,
  vaultIndex: 0,
  vaultBump: 255,
  ephemeralSignerBumps: new Uint8Array(),
  message: decoded,
} as never);
(
  multisig.accounts.VaultTransaction as unknown as { fromAccountAddress: unknown }
).fromAccountAddress = async () => account;
const connection = { getAddressLookupTable: async () => ({ value: null }) };
const { instruction: execute } = await multisig.instructions.vaultTransactionExecute({
  connection: connection as never,
  multisigPda,
  transactionIndex: index,
  member,
  programId: SQUADS,
});

console.log(
  JSON.stringify(
    {
      squads: SQUADS.toBase58(),
      multisig: multisigPda.toBase58(),
      member: member.toBase58(),
      payer: payer.toBase58(),
      vault: vault.toBase58(),
      transaction: transactionPda.toBase58(),
      index: String(index),
      settle: view(settle),
      message: Buffer.from(bytes).toString('hex'),
      vaultTransactionCreate: view(create),
      proposalCreate: view(proposal),
      proposalApprove: view(approve),
      vaultTransactionExecute: view(execute),
    },
    null,
    2,
  ),
);
