import type { BestOf, BracketRound, BracketStage } from './schema.js';
interface StageBase {
    id: string;
    name: string;
}
type RoundSpec = Pick<BracketRound, 'name' | 'bestOf' | 'points'>;
/** Points from the rules: upper 10 / 15 / 20, lower 5 / 10 / 15 / 20, grand final 40. */
export declare const DOUBLE_ELIMINATION_8_POINTS: {
    readonly ubqf: 10;
    readonly ubsf: 15;
    readonly ubf: 20;
    readonly lbr1: 5;
    readonly lbqf: 10;
    readonly lbsf: 15;
    readonly lbf: 20;
    readonly gf: 40;
};
/** Points from the rules: doubling each round, final 40. */
export declare const SINGLE_ELIMINATION_8_POINTS: {
    readonly qf: 10;
    readonly sf: 20;
    readonly final: 40;
};
/** The same doubling for 16 teams: the round of 16 is worth 5. */
export declare const SINGLE_ELIMINATION_POINTS: {
    readonly qf: 10;
    readonly sf: 20;
    readonly final: 40;
    readonly r16: 5;
};
/**
 * A third-place decider between the semifinal losers: worth a quarterfinal, since it decides
 * no title (founder decision, 12 December 2026).
 */
export declare const THIRD_PLACE_POINTS = 10;
/** Six-team double elimination: the 8-team points without the first lower round. */
export declare const DOUBLE_ELIMINATION_6_POINTS: {
    readonly ubqf: 10;
    readonly ubsf: 15;
    readonly ubf: 20;
    readonly lbqf: 10;
    readonly lbsf: 15;
    readonly lbf: 20;
    readonly gf: 40;
};
export interface DoubleElimination8Options extends StageBase {
    /** Round names in the organizer's wording, keyed by round id. */
    names?: Partial<Record<keyof typeof DOUBLE_ELIMINATION_8_POINTS, string>>;
    bestOf: BestOf;
    grandFinalBestOf: BestOf;
}
/** Eight teams; positions 1–8 fill the four upper quarterfinals from the top. */
export declare function doubleElimination8(options: DoubleElimination8Options): BracketStage;
export interface DoubleElimination6Options extends StageBase {
    bestOf: BestOf;
    grandFinalBestOf: BestOf;
}
/**
 * Six teams, as at BLAST Slam VIII and IX: positions 1 and 4 start in the upper semifinals,
 * positions 2–3 and 5–6 in the upper quarterfinals. Every lower-bracket match pairs an upper
 * semifinal loser with the quarterfinal loser from the other half.
 */
export declare function doubleElimination6(options: DoubleElimination6Options): BracketStage;
export interface SingleElimination8Options extends StageBase {
    rounds: Record<keyof typeof SINGLE_ELIMINATION_8_POINTS, Omit<RoundSpec, 'points'>>;
    /**
     * A third-place decider between the semifinal losers, played before the final. Events that
     * play none drop it on import (`withoutThirdPlace`).
     */
    thirdPlace?: Omit<RoundSpec, 'points'>;
}
/** Eight teams; positions 1–8 fill the four quarterfinals from the top. */
export declare function singleElimination8(options: SingleElimination8Options): BracketStage;
export type SingleEliminationRound = keyof typeof SINGLE_ELIMINATION_POINTS;
/** The rounds of a single-elimination bracket, first to last, by its number of teams. */
declare const SINGLE_ELIMINATION_ROUNDS: {
    readonly 4: readonly ["sf", "final"];
    readonly 8: readonly ["qf", "sf", "final"];
    readonly 16: readonly ["r16", "qf", "sf", "final"];
};
export type SingleEliminationTeams = keyof typeof SINGLE_ELIMINATION_ROUNDS;
export interface SingleEliminationOptions extends StageBase {
    teams: SingleEliminationTeams;
    /** Every round the size plays; others are ignored. */
    rounds: Partial<Record<SingleEliminationRound, Omit<RoundSpec, 'points'>>>;
    /** A third-place decider between the semifinal losers, played before the final. */
    thirdPlace?: Omit<RoundSpec, 'points'>;
}
/** Four, eight or sixteen teams; the positions fill the first round from the top. */
export declare function singleElimination(options: SingleEliminationOptions): BracketStage;
/**
 * The seed at each starting position, from the top, so the best seeds meet as late as possible:
 * 1–8, 4–5, 3–6 and 2–7 for eight teams. The first series of the bracket pairs seed 1 with the
 * last one; seeds 1 and 2 sit in opposite halves and can only meet in the final.
 */
export declare function seedPositions(teams: number): number[];
/**
 * The stage without its third-place decider, for an event that plays none: what an import keeps
 * when PandaScore lists no decider. A stage without one comes back as it is.
 */
export declare function withoutThirdPlace(stage: BracketStage): BracketStage;
/** The stage's third-place decider round, if it has one. */
export declare function thirdPlaceRound(stage: BracketStage): BracketRound | undefined;
export interface SingleElimination6Options extends StageBase {
    rounds: Record<keyof typeof SINGLE_ELIMINATION_8_POINTS, Omit<RoundSpec, 'points'>>;
}
/**
 * Six teams with two byes: positions 1 and 2 enter in the semifinals, 3–6 play the
 * quarterfinals. Same points as eight teams.
 */
export declare function singleElimination6(options: SingleElimination6Options): BracketStage;
export {};
//# sourceMappingURL=brackets.d.ts.map