import { entriesRootMemo } from './memo.js';
/**
 * How the platform anchors entries roots on Solana (Solana hackathon work, December 2026), public
 * so anyone can see exactly what runs: right after a round locks, and again every few minutes for
 * any round still without an anchor, the platform's worker calls `anchor` or `sweep` below.
 *
 * Idempotent: before sending, it looks for the exact memo among the recent transactions of every
 * known signer (its own key, and the key that anchored rounds by hand from GitHub Actions), and
 * records a transaction it finds instead of sending another one. It sends only to Solana devnet
 * until stage 3 keeps the root in the pool account. A round nobody entered is not anchored.
 *
 * Storage and the Solana client are passed in: the platform's are Postgres and `@solana/kit`.
 */
/** Genesis hash of Solana devnet: anchors go there and nowhere else until stage 3. */
export const DEVNET_GENESIS_HASH = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
/** How far back to look for an anchor already sent, per signer. RPCs allow up to 1000. */
export const SIGNATURES_TO_SCAN = 1000;
/** Splits an RPC memo field into memo texts: "[4] a; b; [2] cd" → ["a; b", "cd"]. */
export function memoTexts(field) {
    if (!field)
        return [];
    const texts = [];
    let rest = field;
    while (rest.length > 0) {
        const match = /^\[(\d+)\] /.exec(rest);
        if (!match)
            return texts.length ? texts : [field];
        const start = match[0].length;
        const length = Number(match[1]);
        texts.push(rest.slice(start, start + length));
        rest = rest.slice(start + length).replace(/^; /, '');
    }
    return texts;
}
export function createAnchorer(deps) {
    const clock = deps.now ?? (() => new Date());
    const signers = [
        ...new Set([...(deps.writer ? [deps.writer.address] : []), ...deps.knownSigners]),
    ];
    let devnet;
    async function requireDevnet() {
        devnet ??= deps.reader.genesisHash().then((hash) => {
            if (hash !== DEVNET_GENESIS_HASH) {
                throw new Error(`the Solana RPC is not devnet (genesis ${hash}); entries roots go to devnet`);
            }
        });
        try {
            await devnet;
        }
        catch (error) {
            devnet = undefined;
            throw error;
        }
    }
    async function find(text) {
        for (const signer of signers) {
            const transactions = await deps.reader.transactionsOf(signer, SIGNATURES_TO_SCAN);
            // Oldest first: if a memo went out twice, the first one is the anchor.
            const found = [...transactions]
                .reverse()
                .find((t) => !t.failed && memoTexts(t.memo).includes(text));
            if (found)
                return { signature: found.signature, signer };
        }
        return null;
    }
    async function anchor(contestId) {
        const state = await deps.store.state(contestId);
        if (!state)
            return { contestId, status: 'not-locked' };
        if (state.anchor)
            return { contestId, status: 'anchored' };
        if (state.count === 0)
            return { contestId, status: 'empty' };
        const text = entriesRootMemo({ contest: contestId, root: state.root, count: state.count });
        const record = async (found) => {
            const result = await deps.store.record(contestId, state.root, found);
            if (!result.recorded && result.reason !== 'already') {
                throw new Error(`could not record the anchor of contest ${contestId}: ${result.reason}`);
            }
        };
        const found = await find(text);
        if (found) {
            await record({ ...found, at: clock() });
            return { contestId, status: 'found', ...found };
        }
        if (!deps.writer)
            return { contestId, status: 'waiting-for-key' };
        await requireDevnet();
        const signature = await deps.writer.sendMemo(text);
        await record({ signature, signer: deps.writer.address, at: clock() });
        return { contestId, status: 'sent', signature, signer: deps.writer.address };
    }
    /** Anchors every round that is due; one failure does not stop the others. */
    async function sweep() {
        const result = { outcomes: [], failed: [] };
        for (const due of await deps.store.due()) {
            try {
                result.outcomes.push(await anchor(due.contestId));
            }
            catch (error) {
                result.failed.push({
                    contestId: due.contestId,
                    error: error instanceof Error ? error.message : String(error),
                });
            }
        }
        return result;
    }
    return { anchor, sweep };
}
//# sourceMappingURL=anchoring.js.map