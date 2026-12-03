// The devnet demo's sender: rate limits (429) are waited out, a transaction is never re-signed,
// and failures and expiry are reported. No network: a fake connection scripts the RPC's answers.

import type { SignatureStatus } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import { type SendConnection, TransactionFailed, sendSigned, withRetry } from './demo/send.ts';

const RAW = Uint8Array.from([1, 2, 3]);
const SIG = 'sig1';
const tooMany = () => new Error('429 Too Many Requests: {"code": 429}');
const status = (
  confirmationStatus: SignatureStatus['confirmationStatus'],
  err: SignatureStatus['err'] = null,
): SignatureStatus => ({
  slot: 1,
  confirmations: null,
  err,
  confirmationStatus,
});
const confirmed = status('confirmed');
const processed = status('processed');
const noSleep = async () => {};

/** Each call takes the next scripted answer for that method; an Error is thrown. */
function fake(script: {
  send?: (string | Error)[];
  status?: (SignatureStatus | null | Error)[];
  height?: (number | Error)[];
}) {
  const sent: { raw: Uint8Array; skipPreflight: boolean }[] = [];
  const next = <T>(list: (T | Error)[] | undefined, fallback: T): T => {
    const answer = list && list.length > 0 ? list.shift()! : fallback;
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const connection: SendConnection = {
    sendRawTransaction: async (raw, options) => {
      sent.push({ raw, skipPreflight: options.skipPreflight });
      return next(script.send, SIG);
    },
    getSignatureStatuses: async () => ({ value: [next(script.status, null)] }),
    getBlockHeight: async () => next(script.height, 100),
  };
  return { connection, sent };
}

describe('sendSigned', () => {
  it('waits out 429s on send and on polls, and resends the same bytes', async () => {
    const { connection, sent } = fake({
      send: [tooMany(), tooMany(), SIG],
      status: [tooMany(), null, null, processed, confirmed],
    });
    const signature = await sendSigned(connection, RAW, SIG, {
      lastValidBlockHeight: 150,
      sleep: noSleep,
    });
    expect(signature).toBe(SIG);
    expect(sent.length).toBeGreaterThanOrEqual(3);
    for (const { raw } of sent) expect(raw).toBe(RAW);
  });

  it('simulates only until one copy has been accepted', async () => {
    const { connection, sent } = fake({
      send: [tooMany(), SIG, SIG],
      status: [null, null, null, null, null, null, confirmed],
    });
    await sendSigned(connection, RAW, SIG, {
      lastValidBlockHeight: 150,
      resendEvery: 2,
      sleep: noSleep,
    });
    expect(sent[0]!.skipPreflight).toBe(false);
    expect(sent[1]!.skipPreflight).toBe(false);
    expect(sent.slice(2).every((s) => s.skipPreflight)).toBe(true);
  });

  it('takes "already been processed" on a resend as sent', async () => {
    const { connection } = fake({
      send: [
        tooMany(),
        new Error('Transaction simulation failed: This transaction has already been processed'),
      ],
      status: [null, null, confirmed],
    });
    await expect(
      sendSigned(connection, RAW, SIG, { lastValidBlockHeight: 150, sleep: noSleep }),
    ).resolves.toBe(SIG);
  });

  it('reports a transaction that failed on chain', async () => {
    const { connection } = fake({
      status: [null, status('confirmed', { InstructionError: [0, { Custom: 6036 }] })],
    });
    await expect(
      sendSigned(connection, RAW, SIG, { lastValidBlockHeight: 150, sleep: noSleep }),
    ).rejects.toBeInstanceOf(TransactionFailed);
  });

  it('gives up once the blockhash has expired', async () => {
    const { connection } = fake({ status: [null, null], height: [140, 151] });
    await expect(
      sendSigned(connection, RAW, SIG, { lastValidBlockHeight: 150, sleep: noSleep }),
    ).rejects.toThrow(/expired before it landed/);
  });

  it('throws any other send error at once', async () => {
    const { connection, sent } = fake({
      send: [new Error('Transaction simulation failed: custom program error: 0x1774')],
    });
    await expect(
      sendSigned(connection, RAW, SIG, { lastValidBlockHeight: 150, sleep: noSleep }),
    ).rejects.toThrow(/custom program error/);
    expect(sent).toHaveLength(1);
  });

  it('backs off exponentially up to the cap while the RPC keeps answering 429', async () => {
    const waits: number[] = [];
    const { connection } = fake({
      status: [tooMany(), tooMany(), tooMany(), tooMany(), confirmed],
    });
    await sendSigned(connection, RAW, SIG, {
      lastValidBlockHeight: 150,
      pollMs: 1,
      backoffMs: 100,
      maxBackoffMs: 300,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    expect(waits.filter((ms) => ms !== 1)).toEqual([100, 200, 300, 300]);
  });
});

describe('withRetry', () => {
  it('asks again after a 429', async () => {
    let calls = 0;
    const value = await withRetry(
      async () => {
        calls++;
        if (calls < 3) throw tooMany();
        return 'ok';
      },
      { sleep: noSleep },
    );
    expect(value).toBe('ok');
    expect(calls).toBe(3);
  });

  it('throws other errors at once and stops after the last attempt', async () => {
    let calls = 0;
    await expect(
      withRetry(
        async () => {
          calls++;
          throw new Error('account not found');
        },
        { sleep: noSleep },
      ),
    ).rejects.toThrow('account not found');
    expect(calls).toBe(1);

    calls = 0;
    await expect(
      withRetry(
        async () => {
          calls++;
          throw tooMany();
        },
        { attempts: 4, sleep: noSleep },
      ),
    ).rejects.toThrow(/429/);
    expect(calls).toBe(4);
  });
});
