import { readFileSync } from 'node:fs';
import { AnchorProvider, Program, type Idl } from '@anchor-lang/core';
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  generateKeyPairSigner,
  getAddressEncoder,
  getProgramDerivedAddress,
  lamports,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransaction,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from '@solana/kit';
import {
  AccountState,
  getMintEncoder,
  getMintSize,
  getTokenDecoder,
  getTokenEncoder,
  getTokenSize,
  TOKEN_PROGRAM_ADDRESS,
} from '@solana-program/token';
import { Connection, PublicKey, type TransactionInstruction } from '@solana/web3.js';
import { Clock, FailedTransactionMetadata, LiteSVM } from 'litesvm';

// LiteSVM tests: the freshly built program runs in an in-process SVM, with full control of the
// clock and of every account. They need `target/deploy/bracket_oracle.so` and the IDL from the
// same build, so they run after `anchor build`, like the validator tests.

export const PROGRAM_ID = address('8RDMewh6hyF8dhHxsKDZZrhjnqkymtxLyHnHZaADciLv');
export const LOADER_V3 = address('BPFLoaderUpgradeab1e11111111111111111111111');
export const TOKEN_2022 = address('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb');
export const USDC = 1_000_000n;

const programPath = new URL('../../target/deploy/bracket_oracle.so', import.meta.url);
export const idl = JSON.parse(
  readFileSync(new URL('../../target/idl/bracket_oracle.json', import.meta.url), 'utf8'),
) as Idl;

// Only the instruction builder and the coders are used; nothing is sent through this connection.
const offline = new AnchorProvider(
  new Connection('http://127.0.0.1:1'),
  {
    publicKey: PublicKey.default,
    signTransaction: () => Promise.reject(new Error('offline')),
    signAllTransactions: () => Promise.reject(new Error('offline')),
  },
  {},
);
export const program = new Program(idl, offline);

export const key = (signer: { address: Address } | Address) =>
  new PublicKey(typeof signer === 'string' ? signer : signer.address);

export function methods(name: string) {
  const method = program.methods[name];
  if (!method) throw new Error(`${name} is missing from the IDL`);
  return method;
}

/** Anchor error code of a program error by its name in the IDL. */
export function errorCode(name: string): number {
  const error = idl.errors?.find((candidate) => candidate.name === name);
  if (!error) throw new Error(`${name} is not a program error`);
  return error.code;
}

function toKit(ix: TransactionInstruction): Instruction {
  return {
    programAddress: address(ix.programId.toBase58()),
    accounts: ix.keys.map((meta) => ({
      address: address(meta.pubkey.toBase58()),
      role: meta.isSigner
        ? meta.isWritable
          ? AccountRole.WRITABLE_SIGNER
          : AccountRole.READONLY_SIGNER
        : meta.isWritable
          ? AccountRole.WRITABLE
          : AccountRole.READONLY,
    })),
    data: new Uint8Array(ix.data),
  };
}

export interface Sent {
  ok: boolean;
  /** The custom error code of the failing instruction, if it failed with one. */
  code: number | undefined;
  logs: string[];
}

export interface DecodedEvent {
  name: string;
  data: Record<string, unknown>;
}

export class Chain {
  readonly svm = new LiteSVM();

  private constructor(readonly deployer: KeyPairSigner) {}

  /** A chain with the program deployed through the upgradeable loader, `deployer` as authority. */
  static async start(): Promise<Chain> {
    const chain = new Chain(await generateKeyPairSigner());
    chain.svm.addProgramFromFile(PROGRAM_ID, programPath.pathname);
    chain.fund(chain.deployer.address);
    chain.setUpgradeAuthority(chain.deployer.address);
    return chain;
  }

  fund(owner: Address, sol = 10n) {
    this.svm.airdrop(owner, lamports(sol * 1_000_000_000n));
  }

  async signer(): Promise<KeyPairSigner> {
    const signer = await generateKeyPairSigner();
    this.fund(signer.address);
    return signer;
  }

  async programDataAddress(): Promise<Address> {
    const [programData] = await getProgramDerivedAddress({
      programAddress: LOADER_V3,
      seeds: [getAddressEncoder().encode(PROGRAM_ID)],
    });
    return programData;
  }

  /** Rewrites the upgrade authority in the program data account; `null` makes it immutable. */
  setUpgradeAuthority(authority: Address | null) {
    const program = this.svm.getAccount(PROGRAM_ID);
    if (!program.exists) throw new Error('The program is not deployed');
    const programData = address(new PublicKey(program.data.slice(4, 36)).toBase58());
    const account = this.svm.getAccount(programData);
    if (!account.exists) throw new Error('The program data account is missing');
    // UpgradeableLoaderState::ProgramData: u32 tag 3, u64 slot, Option<Pubkey>, then the ELF.
    const data = new Uint8Array(account.data);
    data[12] = authority ? 1 : 0;
    data.set(authority ? getAddressEncoder().encode(authority) : new Uint8Array(32), 13);
    this.svm.setAccount({ ...account, data });
  }

  /** A mint account with the given decimals, owned by classic SPL Token unless told otherwise. */
  async createMint(decimals = 6, owner: Address = TOKEN_PROGRAM_ADDRESS): Promise<Address> {
    const mint = (await generateKeyPairSigner()).address;
    const data = getMintEncoder().encode({
      mintAuthority: this.deployer.address,
      supply: 0n,
      decimals,
      isInitialized: true,
      freezeAuthority: null,
    });
    this.svm.setAccount({
      address: mint,
      programAddress: owner,
      executable: false,
      lamports: lamports(this.svm.minimumBalanceForRentExemption(BigInt(getMintSize()))),
      space: BigInt(getMintSize()),
      data: new Uint8Array(data),
    });
    return mint;
  }

  /** A token account of `mint` owned by `owner`, holding `amount` base units; at `at` if given. */
  async createTokenAccount(
    owner: Address,
    mint: Address,
    amount = 0n,
    at?: Address,
  ): Promise<Address> {
    const account = at ?? (await generateKeyPairSigner()).address;
    const data = getTokenEncoder().encode({
      mint,
      owner,
      amount,
      delegate: null,
      state: AccountState.Initialized,
      isNative: null,
      delegatedAmount: 0n,
      closeAuthority: null,
    });
    this.svm.setAccount({
      address: account,
      programAddress: TOKEN_PROGRAM_ADDRESS,
      executable: false,
      lamports: lamports(this.svm.minimumBalanceForRentExemption(BigInt(getTokenSize()))),
      space: BigInt(getTokenSize()),
      data: new Uint8Array(data),
    });
    return account;
  }

  /** Token balance and owner of a token account. */
  token(at: Address): { amount: bigint; owner: Address; mint: Address; programAddress: Address } {
    const account = this.svm.getAccount(at);
    if (!account.exists) throw new Error(`No token account at ${at}`);
    const decoded = getTokenDecoder().decode(account.data);
    return {
      amount: decoded.amount,
      owner: decoded.owner,
      mint: decoded.mint,
      programAddress: account.programAddress,
    };
  }

  lamports(at: Address): bigint {
    return this.svm.getBalance(at) ?? 0n;
  }

  now(): bigint {
    return this.svm.getClock().unixTimestamp;
  }

  setTime(unixTimestamp: bigint) {
    const clock = this.svm.getClock();
    this.svm.setClock(
      new Clock(
        clock.slot,
        clock.epochStartTimestamp,
        clock.epoch,
        clock.leaderScheduleEpoch,
        unixTimestamp,
      ),
    );
  }

  /** Sends one transaction; the first signer pays the fee. */
  async send(instructions: TransactionInstruction[], signers: KeyPairSigner[]): Promise<Sent> {
    const [payer] = signers;
    if (!payer) throw new Error('A transaction needs a fee payer');
    const message = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(payer.address, m),
      (m) =>
        setTransactionMessageLifetimeUsingBlockhash(
          { blockhash: this.svm.latestBlockhash(), lastValidBlockHeight: 0n },
          m,
        ),
      (m) => appendTransactionMessageInstructions(instructions.map(toKit), m),
    );
    const unique = [...new Map(signers.map((s) => [s.address, s.keyPair])).values()];
    const transaction = await signTransaction(unique, compileTransaction(message));
    const result = this.svm.sendTransaction(transaction);
    // A new blockhash per transaction, so two identical transactions are not deduplicated.
    this.svm.expireBlockhash();
    if (result instanceof FailedTransactionMetadata) {
      const error = result.err();
      // Fieldless errors are plain enum numbers; an instruction error carries the inner error.
      const inner =
        typeof error === 'object' && 'err' in error && typeof error.err === 'function'
          ? error.err()
          : undefined;
      const code =
        inner && typeof inner === 'object' && 'code' in inner ? Number(inner.code) : undefined;
      return { ok: false, code, logs: result.meta().logs() };
    }
    return { ok: true, code: undefined, logs: result.logs() };
  }

  /** Decodes a program account by its IDL name, or returns null if the account does not exist. */
  fetch<T>(name: string, at: Address): (T & { size: number; owner: Address }) | null {
    const account = this.svm.getAccount(at);
    if (!account.exists) return null;
    const decoded = program.coder.accounts.decode<T>(name, Buffer.from(account.data));
    return { ...decoded, size: account.data.length, owner: account.programAddress };
  }
}

/** Anchor events from a transaction's logs. */
export function events(sent: Sent): DecodedEvent[] {
  return sent.logs
    .filter((line) => line.startsWith('Program data: '))
    .map((line) => program.coder.events.decode(line.slice('Program data: '.length)))
    .filter((event): event is DecodedEvent => event !== null);
}
