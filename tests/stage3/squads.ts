// Squads v4 multisigs for the stage 3 devnet run: the admin (2 of 3, with a time lock) and the
// settler (2 of 3, no time lock), both with the same three members: two test keys of the script
// and the founder's Phantom. Program SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf, the same on
// devnet and mainnet.

import * as multisig from '@sqds/multisig';
import {
  type Connection,
  type Keypair,
  PublicKey,
  type TransactionInstruction,
  TransactionMessage,
} from '@solana/web3.js';

const { Permission, Permissions } = multisig.types;

export const SQUADS_PROGRAM = new PublicKey('SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf');

export interface MultisigSpec {
  label: string;
  createKey: Keypair;
  members: { key: PublicKey; canInitiate: boolean }[];
  threshold: number;
  timeLock: number;
}

export interface MultisigInfo {
  pda: PublicKey;
  vault: PublicKey;
  threshold: number;
  timeLock: number;
  members: string[];
  transactionIndex: bigint;
}

/** Sends instructions signed by the given keys; the first pays. Returns the signature. */
export type Send = (
  step: string,
  instructions: TransactionInstruction[],
  signers: Keypair[],
) => Promise<string>;

export const multisigPda = (createKey: PublicKey) =>
  multisig.getMultisigPda({ createKey, programId: SQUADS_PROGRAM })[0];
export const vaultPda = (pda: PublicKey) =>
  multisig.getVaultPda({ multisigPda: pda, index: 0, programId: SQUADS_PROGRAM })[0];

export async function readMultisig(connection: Connection, pda: PublicKey): Promise<MultisigInfo> {
  const account = await multisig.accounts.Multisig.fromAccountAddress(connection, pda);
  return {
    pda,
    vault: vaultPda(pda),
    threshold: account.threshold,
    timeLock: account.timeLock,
    members: account.members.map((m) => m.key.toBase58()),
    transactionIndex: BigInt(account.transactionIndex.toString()),
  };
}

/**
 * Creates the multisig unless it exists. An existing one must have the members, threshold and
 * time lock of the spec; anything else stops the run rather than signing with the wrong keys.
 */
export async function ensureMultisig(
  connection: Connection,
  send: Send,
  payer: Keypair,
  spec: MultisigSpec,
): Promise<MultisigInfo> {
  const pda = multisigPda(spec.createKey.publicKey);
  if ((await connection.getAccountInfo(pda)) === null) {
    const [programConfig] = multisig.getProgramConfigPda({ programId: SQUADS_PROGRAM });
    const { treasury } = await multisig.accounts.ProgramConfig.fromAccountAddress(
      connection,
      programConfig,
    );
    const ix = multisig.instructions.multisigCreateV2({
      treasury,
      creator: payer.publicKey,
      multisigPda: pda,
      // No config authority: members, threshold and time lock change only by the multisig's own
      // vote, never by one key.
      configAuthority: null,
      threshold: spec.threshold,
      members: spec.members.map((m) => ({
        key: m.key,
        permissions: m.canInitiate
          ? Permissions.all()
          : Permissions.fromPermissions([Permission.Vote, Permission.Execute]),
      })),
      timeLock: spec.timeLock,
      createKey: spec.createKey.publicKey,
      rentCollector: null,
      programId: SQUADS_PROGRAM,
    });
    await send(
      `Squads: create the ${spec.label} multisig (${spec.threshold} of ${spec.members.length}, time lock ${spec.timeLock} s)`,
      [ix],
      [payer, spec.createKey],
    );
  }
  const info = await readMultisig(connection, pda);
  const want = spec.members.map((m) => m.key.toBase58()).sort();
  if (
    info.threshold !== spec.threshold ||
    info.timeLock !== spec.timeLock ||
    JSON.stringify([...info.members].sort()) !== JSON.stringify(want)
  ) {
    throw new Error(
      `The ${spec.label} multisig ${pda.toBase58()} differs from the plan: ` +
        `${info.threshold} of [${info.members.join(', ')}], time lock ${info.timeLock} s`,
    );
  }
  return info;
}

export type ProposalState = 'none' | 'draft' | 'active' | 'approved' | 'executed' | 'other';

export interface ProposalInfo {
  index: bigint;
  state: ProposalState;
  approved: string[];
  /** Unix seconds when the proposal reached its threshold. */
  approvedAt: number | null;
}

export async function readProposal(
  connection: Connection,
  pda: PublicKey,
  index: bigint,
): Promise<ProposalInfo> {
  const [address] = multisig.getProposalPda({
    multisigPda: pda,
    transactionIndex: index,
    programId: SQUADS_PROGRAM,
  });
  if ((await connection.getAccountInfo(address)) === null) {
    return { index, state: 'none', approved: [], approvedAt: null };
  }
  const proposal = await multisig.accounts.Proposal.fromAccountAddress(connection, address);
  const kind = proposal.status.__kind;
  const state: ProposalState =
    kind === 'Draft'
      ? 'draft'
      : kind === 'Active'
        ? 'active'
        : kind === 'Approved'
          ? 'approved'
          : kind === 'Executed'
            ? 'executed'
            : 'other';
  const approvedAt =
    kind === 'Approved' ? Number((proposal.status as { timestamp: unknown }).timestamp) : null;
  return { index, state, approved: proposal.approved.map((k) => k.toBase58()), approvedAt };
}

/**
 * Wraps instructions that the vault signs into a vault transaction and opens its proposal, in
 * one transaction sent by a member who may initiate. Returns the transaction index.
 */
export async function propose(
  connection: Connection,
  send: Send,
  info: MultisigInfo,
  proposer: Keypair,
  rentPayer: Keypair,
  what: string,
  instructions: TransactionInstruction[],
): Promise<bigint> {
  const current = await readMultisig(connection, info.pda);
  const index = current.transactionIndex + 1n;
  const { blockhash } = await connection.getLatestBlockhash('confirmed');
  const message = new TransactionMessage({
    payerKey: info.vault,
    recentBlockhash: blockhash,
    instructions,
  });
  await send(
    `Squads: propose “${what}” as transaction ${index}`,
    [
      multisig.instructions.vaultTransactionCreate({
        multisigPda: info.pda,
        transactionIndex: index,
        creator: proposer.publicKey,
        rentPayer: rentPayer.publicKey,
        vaultIndex: 0,
        ephemeralSigners: 0,
        transactionMessage: message,
        programId: SQUADS_PROGRAM,
      }),
      multisig.instructions.proposalCreate({
        multisigPda: info.pda,
        creator: proposer.publicKey,
        rentPayer: rentPayer.publicKey,
        transactionIndex: index,
        programId: SQUADS_PROGRAM,
      }),
    ],
    [rentPayer, proposer],
  );
  return index;
}

export async function approve(
  send: Send,
  info: MultisigInfo,
  index: bigint,
  member: Keypair,
  feePayer: Keypair,
  who: string,
) {
  await send(
    `Squads: ${who} approves transaction ${index}`,
    [
      multisig.instructions.proposalApprove({
        multisigPda: info.pda,
        transactionIndex: index,
        member: member.publicKey,
        programId: SQUADS_PROGRAM,
      }),
    ],
    [feePayer, member],
  );
}

export async function execute(
  connection: Connection,
  send: Send,
  info: MultisigInfo,
  index: bigint,
  member: Keypair,
  feePayer: Keypair,
  what: string,
) {
  const { instruction } = await multisig.instructions.vaultTransactionExecute({
    connection,
    multisigPda: info.pda,
    transactionIndex: index,
    member: member.publicKey,
    programId: SQUADS_PROGRAM,
  });
  await send(`Squads: execute transaction ${index} — ${what}`, [instruction], [feePayer, member]);
}

/** Seconds left before an approved proposal may run, by the cluster's clock. */
export function timeLockLeft(proposal: ProposalInfo, timeLock: number, now: number): number {
  if (proposal.approvedAt === null) return timeLock;
  return Math.max(0, proposal.approvedAt + timeLock - now);
}

/**
 * The newest open proposal (active or approved) whose transaction names `account`, among the
 * last ten: a rerun finds the proposal an interrupted run made instead of opening another.
 */
export async function findOpenProposal(
  connection: Connection,
  info: MultisigInfo,
  account: PublicKey,
): Promise<bigint | null> {
  const current = await readMultisig(connection, info.pda);
  for (let i = current.transactionIndex; i > 0n && i > current.transactionIndex - 10n; i--) {
    const proposal = await readProposal(connection, info.pda, i);
    if (proposal.state !== 'active' && proposal.state !== 'approved') continue;
    const [transaction] = multisig.getTransactionPda({
      multisigPda: info.pda,
      index: i,
      programId: SQUADS_PROGRAM,
    });
    const data = (await connection.getAccountInfo(transaction))?.data;
    if (data && Buffer.from(data).includes(account.toBuffer())) return i;
  }
  return null;
}

/**
 * Proposes a change of members in one transaction sent by a member who may initiate: each pair
 * adds a member with every permission and removes another. Returns the transaction index.
 */
export async function proposeMemberSwap(
  connection: Connection,
  send: Send,
  info: MultisigInfo,
  proposer: Keypair,
  rentPayer: Keypair,
  add: PublicKey,
  remove: PublicKey,
): Promise<bigint> {
  const current = await readMultisig(connection, info.pda);
  const index = current.transactionIndex + 1n;
  await send(
    `Squads: propose member ${add.toBase58()} in place of ${remove.toBase58()} as transaction ${index}`,
    [
      multisig.instructions.configTransactionCreate({
        multisigPda: info.pda,
        transactionIndex: index,
        creator: proposer.publicKey,
        rentPayer: rentPayer.publicKey,
        actions: [
          { __kind: 'AddMember', newMember: { key: add, permissions: Permissions.all() } },
          { __kind: 'RemoveMember', oldMember: remove },
        ],
        programId: SQUADS_PROGRAM,
      }),
      multisig.instructions.proposalCreate({
        multisigPda: info.pda,
        creator: proposer.publicKey,
        rentPayer: rentPayer.publicKey,
        transactionIndex: index,
        programId: SQUADS_PROGRAM,
      }),
    ],
    [rentPayer, proposer],
  );
  return index;
}

/** Executes an approved config transaction (members, threshold, time lock). */
export async function executeConfig(
  send: Send,
  info: MultisigInfo,
  index: bigint,
  member: Keypair,
  rentPayer: Keypair,
  what: string,
) {
  await send(
    `Squads: execute config transaction ${index} — ${what}`,
    [
      multisig.instructions.configTransactionExecute({
        multisigPda: info.pda,
        transactionIndex: index,
        member: member.publicKey,
        rentPayer: rentPayer.publicKey,
        programId: SQUADS_PROGRAM,
      }),
    ],
    [rentPayer, member],
  );
}
