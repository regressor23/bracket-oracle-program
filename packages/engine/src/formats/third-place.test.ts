import { describe, expect, it } from 'vitest';
import {
  THIRD_PLACE_POINTS,
  singleElimination8,
  thirdPlaceRound,
  withoutThirdPlace,
} from './brackets.js';
import { bracketOutcome, championSlot, type SeriesResult } from './outcomes.js';
import { maxBasePoints, maxExactScoreBonus, pickCount } from './points.js';
import { resolveBracket } from './resolve.js';
import type { BracketStage, FormatTemplate } from './schema.js';
import { cs2Major, pglWallachia } from './templates.js';
import { validateFormat } from './validate.js';

/**
 * A third-place decider between the semifinal losers (cs2-major version 3, after PGL Major
 * Singapore 2026). Teams as in that Major's playoffs: positions 1–8 from the top of the bracket.
 */

const playoffs = cs2Major.stages.find((s) => s.kind === 'bracket') as BracketStage;
const SINGAPORE = ['fut', 'navi', 'g2', 'nip', 'furia', 'spirit', 'theone', 'vitality'];

const withStage = (stage: BracketStage): FormatTemplate => ({
  ...cs2Major,
  stages: cs2Major.stages.map((s) => (s.id === stage.id ? stage : s)),
});
const issuesOf = (stage: BracketStage) => {
  const result = validateFormat(withStage(stage));
  return result.ok ? [] : result.issues.map((i) => i.message);
};

const win = (winner: string, loser: string, lost = 0, bestOf = 3): SeriesResult => ({
  team1: winner,
  team2: loser,
  score1: Math.ceil(bestOf / 2),
  score2: lost,
});

describe('third-place decider', () => {
  it('is played by the semifinal losers of the player’s own bracket', () => {
    const picks = {
      'qf-1': 'navi',
      'qf-2': 'g2',
      'qf-3': 'furia',
      'qf-4': 'theone',
      'sf-1': 'navi',
      'sf-2': 'furia',
      third: 'g2',
      final: 'navi',
    };
    const { slots, stalePicks } = resolveBracket(playoffs, SINGAPORE, picks);
    expect(stalePicks).toEqual([]);
    expect(slots.find((s) => s.id === 'third')).toMatchObject({
      top: 'g2',
      bottom: 'theone',
      winner: 'g2',
    });
  });

  it('adds a Bo3 worth 10 to the eight-team bracket, and drops out for an event without one', () => {
    expect([pickCount(playoffs), maxBasePoints(playoffs), maxExactScoreBonus(playoffs)]).toEqual([
      8, 130, 45,
    ]);
    const without = withoutThirdPlace(playoffs);
    expect([pickCount(without), maxBasePoints(without), maxExactScoreBonus(without)]).toEqual([
      7, 120, 40,
    ]);
    expect(without).toEqual(
      singleElimination8({
        id: 'playoffs',
        name: 'Playoffs',
        rounds: {
          qf: { name: 'Quarterfinals', bestOf: 3 },
          sf: { name: 'Semifinals', bestOf: 3 },
          final: { name: 'Grand final', bestOf: 5 },
        },
      }),
    );
    expect(issuesOf(without)).toEqual([]);
    expect(thirdPlaceRound(without)).toBeUndefined();

    // A bracket without one comes back as it is.
    const de = pglWallachia.stages[1] as BracketStage;
    expect(withoutThirdPlace(de)).toBe(de);
    expect(THIRD_PLACE_POINTS).toBe(10);
  });

  it('places the decider’s winner third and its loser fourth; the final still names the champion', () => {
    const series = {
      'qf-1': win('navi', 'fut'),
      'qf-2': win('g2', 'nip'),
      'qf-3': win('furia', 'spirit', 1),
      'qf-4': win('theone', 'vitality'),
      'sf-1': win('navi', 'g2'),
      'sf-2': win('furia', 'theone', 1),
      third: win('theone', 'g2', 1),
      final: win('navi', 'furia', 2, 5),
    };
    const outcome = bracketOutcome(playoffs, { positions: SINGAPORE, series });
    expect(outcome.issues).toEqual([]);
    expect(outcome.complete).toBe(true);
    expect(outcome.champion).toBe('navi');
    expect(outcome.placements).toEqual([
      { team: 'navi', from: 1, to: 1 },
      { team: 'furia', from: 2, to: 2 },
      { team: 'theone', from: 3, to: 3 },
      { team: 'g2', from: 4, to: 4 },
      { team: 'fut', from: 5, to: 8 },
      { team: 'nip', from: 5, to: 8 },
      { team: 'spirit', from: 5, to: 8 },
      { team: 'vitality', from: 5, to: 8 },
    ]);

    // Listed after the final, the decider still does not crown anyone.
    const last: BracketStage = {
      ...playoffs,
      slots: [
        ...playoffs.slots.filter((s) => s.id !== 'third'),
        playoffs.slots.find((s) => s.id === 'third')!,
      ],
    };
    expect(issuesOf(last)).toEqual([]);
    expect(championSlot(last).id).toBe('final');
    expect(bracketOutcome(last, { positions: SINGAPORE, series }).champion).toBe('navi');

    // Until the decider is played, the semifinal losers have no place yet.
    const beforeDecider = Object.fromEntries(
      Object.entries(series).filter(([slot]) => slot !== 'third'),
    );
    const waiting = bracketOutcome(playoffs, { positions: SINGAPORE, series: beforeDecider });
    expect(waiting.complete).toBe(false);
    expect(waiting.placements.map((p) => p.team)).not.toContain('g2');
  });

  it('is refused anywhere but between the two semifinal losers of a single-elimination bracket', () => {
    const third = playoffs.slots.find((s) => s.id === 'third')!;
    const reslot = (top: BracketStage['slots'][number]['top'], bottom = third.bottom) => ({
      ...playoffs,
      slots: playoffs.slots.map((s) => (s.id === 'third' ? { ...third, top, bottom } : s)),
    });

    expect(issuesOf(reslot({ winnerOf: 'sf-1' }))).toContain(
      'the third-place decider takes two losers',
    );
    expect(issuesOf(reslot({ loserOf: 'qf-1' }))).toContain(
      'the third-place decider takes the losers of the two series that feed the final',
    );
    expect(issuesOf(reslot({ position: 1 }))).toContain('the third-place decider takes two losers');

    // A loser moving on anywhere else is still refused in single elimination.
    const loserToFinal: BracketStage = {
      ...playoffs,
      slots: playoffs.slots.map((s) =>
        s.id === 'final' ? { ...s, bottom: { loserOf: 'sf-2' } } : s,
      ),
    };
    expect(issuesOf(loserToFinal)).toContain(
      'single elimination never moves a loser on, except to a third-place decider',
    );

    // One decider per bracket, with one slot.
    const twoRounds: BracketStage = {
      ...playoffs,
      rounds: [
        ...playoffs.rounds,
        { id: 'third-2', name: 'Third place', side: 'third-place', bestOf: 3, points: 10 },
      ],
    };
    expect(issuesOf(twoRounds)).toContain('a bracket has at most one third-place round');
    const empty: BracketStage = {
      ...playoffs,
      slots: playoffs.slots.filter((s) => s.id !== 'third'),
    };
    expect(issuesOf(empty)).toContain('the third-place round needs exactly one slot, found 0');
  });

  it('belongs to single elimination only', () => {
    const de = pglWallachia.stages[1] as BracketStage;
    const withDecider: BracketStage = {
      ...de,
      rounds: [
        ...de.rounds.slice(0, -1),
        { id: 'third', name: 'Third place', side: 'third-place', bestOf: 3, points: 10 },
        de.rounds.at(-1)!,
      ],
      slots: [
        ...de.slots.slice(0, -1),
        { id: 'third', round: 'third', top: { loserOf: 'lbsf' }, bottom: { loserOf: 'lbf' } },
        de.slots.at(-1)!,
      ],
    };
    const result = validateFormat({
      ...pglWallachia,
      stages: [pglWallachia.stages[0], withDecider],
    });
    expect(result.ok ? [] : result.issues.map((i) => i.message)).toContain(
      'only a single-elimination bracket has a third-place decider',
    );
  });
});
