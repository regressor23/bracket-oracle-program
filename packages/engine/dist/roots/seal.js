import { hashCanonical } from '../hash.js';
import { entryLeafHash } from './entries.js';
import { verifyProof } from './merkle.js';
import { entriesRootMemo } from './memo.js';
export function checkRoundSeal(seal) {
    const memo = entriesRootMemo({ contest: seal.contest, root: seal.root, count: seal.count });
    const read = seal.anchor?.chain?.status ?? 'unavailable';
    const chain = !seal.anchor
        ? 'pending'
        : read === 'match' && seal.memo !== memo
            ? 'mismatch'
            : read;
    return {
        memo,
        chain,
        entries: seal.entries.map((e) => {
            let document = false;
            try {
                document = hashCanonical(e.document) === e.leaf.prediction;
            }
            catch {
                document = false;
            }
            let included = false;
            try {
                const hash = entryLeafHash(e.leaf);
                included = hash === e.hash && verifyProof(hash, e.proof, seal.root);
            }
            catch {
                included = false;
            }
            return { entry: e.leaf.entry, wallet: e.leaf.wallet, document, included };
        }),
    };
}
//# sourceMappingURL=seal.js.map