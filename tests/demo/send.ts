// Sends a transaction to a public RPC that rate-limits (devnet answers 429 Too Many Requests
// under load) without ever running it twice.
//
// The transaction is signed once. Every retry resends those same bytes, so the network sees one
// signature and executes it at most once. Confirmation is by polling getSignatureStatuses, not a
// websocket subscription, and a 429 on any call only means "wait and ask again".

import type { Commitment, SignatureStatus, TransactionSignature } from '@solana/web3.js';

/** The part of web3.js's Connection this module needs; a fake in the tests. */
export interface SendConnection {
  sendRawTransaction(
    raw: Uint8Array,
    options: { skipPreflight: boolean; maxRetries: number },
  ): Promise<TransactionSignature>;
  getSignatureStatuses(
    signatures: TransactionSignature[],
  ): Promise<{ value: (SignatureStatus | null)[] }>;
  getBlockHeight(commitment?: Commitment): Promise<number>;
}

export interface SendOptions {
  /** The block height after which the transaction's blockhash expires. */
  lastValidBlockHeight: number;
  /** Wait between polls of the signature's status. */
  pollMs?: number;
  /** First wait after a 429; it doubles up to maxBackoffMs. */
  backoffMs?: number;
  maxBackoffMs?: number;
  /** Resend the same bytes every this many polls while the signature is unknown. */
  resendEvery?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** A failed transaction: it landed, and the program or the runtime rejected it. */
export class TransactionFailed extends Error {
  readonly signature: TransactionSignature;
  readonly err: unknown;
  constructor(signature: TransactionSignature, err: unknown) {
    super(`transaction ${signature} failed: ${JSON.stringify(err)}`);
    this.signature = signature;
    this.err = err;
  }
}

export const isRateLimited = (error: unknown) =>
  /\b429\b|too many requests/i.test(error instanceof Error ? error.message : String(error));

const reached = (status: SignatureStatus) =>
  status.confirmationStatus === 'confirmed' || status.confirmationStatus === 'finalized';

/**
 * Sends `raw` (a signed transaction whose first signature is `signature`) and waits until it is
 * confirmed. Throws TransactionFailed if it failed on chain, and an Error if the blockhash
 * expired before it landed. Any other error than a 429 is thrown at once.
 */
export async function sendSigned(
  connection: SendConnection,
  raw: Uint8Array,
  signature: TransactionSignature,
  options: SendOptions,
): Promise<TransactionSignature> {
  const pollMs = options.pollMs ?? 1_000;
  const firstBackoff = options.backoffMs ?? 1_000;
  const maxBackoff = options.maxBackoffMs ?? 16_000;
  const resendEvery = options.resendEvery ?? 5;
  const sleep = options.sleep ?? defaultSleep;

  let backoff = firstBackoff;
  // Runs `call`; on a 429 waits and returns undefined so the loop asks again.
  const politely = async <T>(call: () => Promise<T>): Promise<T | undefined> => {
    try {
      const result = await call();
      backoff = firstBackoff;
      return result;
    } catch (error) {
      if (!isRateLimited(error)) throw error;
      await sleep(backoff);
      backoff = Math.min(backoff * 2, maxBackoff);
      return undefined;
    }
  };
  // The first send is simulated, so a program error comes back at once with its logs. Resends of
  // the same bytes skip the simulation: it would fail once the first copy has landed.
  const resend = (simulate: boolean) =>
    politely(async () => {
      try {
        return await connection.sendRawTransaction(raw, {
          skipPreflight: !simulate,
          maxRetries: 0,
        });
      } catch (error) {
        // An earlier copy that we thought was refused has landed after all.
        if (/already been processed/i.test(error instanceof Error ? error.message : '')) {
          return signature;
        }
        throw error;
      }
    });

  let sent = await resend(true);
  for (let poll = 1; ; poll++) {
    const statuses = await politely(() => connection.getSignatureStatuses([signature]));
    const status = statuses?.value[0] ?? null;
    if (status?.err) throw new TransactionFailed(signature, status.err);
    if (status && reached(status)) return signature;

    if (status === null && statuses !== undefined) {
      const height = await politely(() => connection.getBlockHeight('confirmed'));
      if (height !== undefined && height > options.lastValidBlockHeight) {
        throw new Error(`transaction ${signature} expired before it landed`);
      }
      if (sent === undefined || poll % resendEvery === 0) {
        sent = (await resend(sent === undefined)) ?? sent;
      }
    }
    await sleep(pollMs);
  }
}

/**
 * Runs a read-only RPC call, waiting and asking again while the RPC answers 429. Any other error,
 * or a 429 after `attempts` tries, is thrown.
 */
export async function withRetry<T>(
  call: () => Promise<T>,
  { attempts = 8, backoffMs = 1_000, maxBackoffMs = 16_000, sleep = defaultSleep } = {},
): Promise<T> {
  let backoff = backoffMs;
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      if (!isRateLimited(error) || attempt >= attempts) throw error;
      await sleep(backoff);
      backoff = Math.min(backoff * 2, maxBackoffMs);
    }
  }
}

function defaultSleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}
