import type { BestOf, FormatTemplate, Game } from './schema.js';
/**
 * Plain cups for community tournaments (P-12, ADR 0018): a bracket and nothing else, for any of
 * the three games. The organizer picks the shape, the series lengths and, in single elimination,
 * a third-place match; the points are the rules', so every bracket on the site is scored alike.
 *
 * A cup is made per tournament and published with its round, so it names no reference event and
 * is not one of `FORMAT_TEMPLATES`, which describe tier-1 events.
 */
export declare const CUP_FORMATS: {
    readonly 'cup-4': {
        readonly name: "Single elimination, 4 teams";
        readonly teams: 4;
        readonly style: "single-elimination";
    };
    readonly 'cup-8': {
        readonly name: "Single elimination, 8 teams";
        readonly teams: 8;
        readonly style: "single-elimination";
    };
    readonly 'cup-16': {
        readonly name: "Single elimination, 16 teams";
        readonly teams: 16;
        readonly style: "single-elimination";
    };
    readonly 'cup-double-8': {
        readonly name: "Double elimination, 8 teams";
        readonly teams: 8;
        readonly style: "double-elimination";
    };
};
export type CupFormat = keyof typeof CUP_FORMATS;
export interface CupOptions {
    format: CupFormat;
    game: Game;
    /** Length of every series but the final. */
    bestOf: BestOf;
    finalBestOf: BestOf;
    /** A match between the semifinal losers, single elimination only. */
    thirdPlace?: boolean;
}
export declare function isCupFormat(value: unknown): value is CupFormat;
/** The template of a cup: one Bracket round, locked 5 minutes before the first match. */
export declare function cupTemplate(options: CupOptions): FormatTemplate;
//# sourceMappingURL=cups.d.ts.map