import { doubleElimination8, singleElimination } from './brackets.js';
/**
 * Plain cups for community tournaments (P-12, ADR 0018): a bracket and nothing else, for any of
 * the three games. The organizer picks the shape, the series lengths and, in single elimination,
 * a third-place match; the points are the rules', so every bracket on the site is scored alike.
 *
 * A cup is made per tournament and published with its round, so it names no reference event and
 * is not one of `FORMAT_TEMPLATES`, which describe tier-1 events.
 */
export const CUP_FORMATS = {
    'cup-4': { name: 'Single elimination, 4 teams', teams: 4, style: 'single-elimination' },
    'cup-8': { name: 'Single elimination, 8 teams', teams: 8, style: 'single-elimination' },
    'cup-16': { name: 'Single elimination, 16 teams', teams: 16, style: 'single-elimination' },
    'cup-double-8': { name: 'Double elimination, 8 teams', teams: 8, style: 'double-elimination' },
};
export function isCupFormat(value) {
    return typeof value === 'string' && Object.hasOwn(CUP_FORMATS, value);
}
const STAGE = { id: 'playoffs', name: 'Playoffs' };
function cupBracket({ format, bestOf, finalBestOf, thirdPlace }) {
    const cup = CUP_FORMATS[format];
    if (cup.style === 'double-elimination') {
        if (thirdPlace) {
            throw new Error('double elimination decides third place in the lower final, with no match');
        }
        return doubleElimination8({ ...STAGE, bestOf, grandFinalBestOf: finalBestOf });
    }
    return singleElimination({
        ...STAGE,
        teams: cup.teams,
        rounds: {
            r16: { name: 'Round of 16', bestOf },
            qf: { name: 'Quarterfinals', bestOf },
            sf: { name: 'Semifinals', bestOf },
            final: { name: 'Final', bestOf: finalBestOf },
        },
        ...(thirdPlace ? { thirdPlace: { name: 'Third place', bestOf } } : {}),
    });
}
/** The template of a cup: one Bracket round, locked 5 minutes before the first match. */
export function cupTemplate(options) {
    if (!isCupFormat(options.format))
        throw new Error(`unknown cup "${String(options.format)}"`);
    return {
        id: options.format,
        version: 1,
        game: options.game,
        name: CUP_FORMATS[options.format].name,
        stages: [cupBracket(options)],
        rounds: { bracket: { stage: STAGE.id, lockMinutesBefore: 5 } },
    };
}
//# sourceMappingURL=cups.js.map