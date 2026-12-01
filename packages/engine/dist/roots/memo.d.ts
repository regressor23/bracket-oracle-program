/**
 * Until stage 3 records the entries root inside a pool account, the platform anchors it on Solana
 * as an SPL Memo: one transaction per contest, sent right after lock and signed by the platform's
 * anchoring key. The memo is plain ASCII so explorers show it as is:
 *
 *   bracket-oracle:entries-root:v1:<contest>:<root>:<count>
 *
 * `root` is the 64-character lowercase hex root from `entriesRoot`, and `count` is the number of
 * leaves (entries frozen at lock). Contest ids cannot contain a colon, so the fields split cleanly.
 */
export declare const ENTRIES_ROOT_MEMO_PREFIX = "bracket-oracle:entries-root:v1";
export interface EntriesRootMemo {
    contest: string;
    root: string;
    count: number;
}
/** The memo text that anchors one contest's entries root. */
export declare function entriesRootMemo(memo: EntriesRootMemo): string;
/** Reads an anchoring memo back; returns null for any other memo text. */
export declare function parseEntriesRootMemo(text: string): EntriesRootMemo | null;
//# sourceMappingURL=memo.d.ts.map