import { describe, expect, it } from 'vitest';
import { bracketOutcome, type SeriesResult } from './outcomes.js';
import { seedPositions } from './brackets.js';
import { CUP_FORMATS, cupTemplate, isCupFormat, type CupFormat } from './cups.js';
import { maxBasePoints, maxExactScoreBonus, pickCount } from './points.js';
import { resolveBracket } from './resolve.js';
import type { BestOf, BracketStage, Game } from './schema.js';
import { FORMAT_TEMPLATES } from './templates.js';
import { validateFormat } from './validate.js';

const FORMATS = Object.keys(CUP_FORMATS) as CupFormat[];
const GAMES: Game[] = ['dota2', 'cs2', 'lol'];
const LENGTHS: BestOf[] = [1, 3, 5];

const bracketOf = (format: CupFormat, thirdPlace = false) =>
  cupTemplate({ format, game: 'dota2', bestOf: 3, finalBestOf: 5, thirdPlace })
    .stages[0] as BracketStage;

describe('cup templates', () => {
  it('pass every structural check for each game, series length and third-place choice', () => {
    for (const format of FORMATS) {
      for (const game of GAMES) {
        for (const bestOf of LENGTHS) {
          for (const finalBestOf of LENGTHS) {
            const single = CUP_FORMATS[format].style === 'single-elimination';
            for (const thirdPlace of single ? [false, true] : [false]) {
              const template = cupTemplate({ format, game, bestOf, finalBestOf, thirdPlace });
              expect(validateFormat(template)).toEqual({ ok: true, template });
            }
          }
        }
      }
    }
  });

  it.each([
    // format, series, base points, exact-score bonus with Bo3 series and a Bo5 final
    ['cup-4', 3, 80, 20],
    ['cup-8', 7, 120, 40],
    ['cup-16', 15, 160, 80],
    ['cup-double-8', 14, 195, 75],
  ] as const)('%s: %i series and %i points by the rules', (format, picks, base, bonus) => {
    const stage = bracketOf(format);
    expect([pickCount(stage), maxBasePoints(stage), maxExactScoreBonus(stage)]).toEqual([
      picks,
      base,
      bonus,
    ]);
  });

  it('a third-place match adds one series worth 10 points before the final', () => {
    for (const format of ['cup-4', 'cup-8', 'cup-16'] as const) {
      const [plain, third] = [bracketOf(format), bracketOf(format, true)];
      expect(pickCount(third)).toBe(pickCount(plain) + 1);
      expect(maxBasePoints(third)).toBe(maxBasePoints(plain) + 10);
      expect(third.slots.slice(-2).map((s) => s.id)).toEqual(['third', 'final']);
      expect(third.slots.at(-2)).toMatchObject({
        top: { loserOf: 'sf-1' },
        bottom: { loserOf: 'sf-2' },
      });
    }
    expect(() => bracketOf('cup-double-8', true)).toThrow(/lower final/);
  });

  it('are not tier-1 templates, and an unknown cup is refused', () => {
    expect(FORMAT_TEMPLATES.some((t) => isCupFormat(t.id))).toBe(false);
    expect(FORMAT_TEMPLATES.every((t) => t.reference)).toBe(true);
    expect(cupTemplate({ format: 'cup-8', game: 'cs2', bestOf: 1, finalBestOf: 3 })).toMatchObject({
      id: 'cup-8',
      game: 'cs2',
      name: 'Single elimination, 8 teams',
      rounds: { bracket: { stage: 'playoffs', lockMinutesBefore: 5 } },
    });
    expect(() =>
      cupTemplate({ format: 'cup-32' as CupFormat, game: 'lol', bestOf: 3, finalBestOf: 5 }),
    ).toThrow(/unknown cup/);
  });
});

describe('seeding', () => {
  it('pairs the best seed with the last and keeps seeds 1 and 2 apart until the final', () => {
    expect(seedPositions(4)).toEqual([1, 4, 2, 3]);
    expect(seedPositions(8)).toEqual([1, 8, 4, 5, 3, 6, 2, 7]);
    expect(seedPositions(16)).toEqual([1, 16, 8, 9, 4, 13, 5, 12, 6, 11, 3, 14, 7, 10, 2, 15]);
    for (const wrong of [0, 1, 6, 12, 128, 4.5]) expect(() => seedPositions(wrong)).toThrow();
  });

  it.each(['cup-4', 'cup-8', 'cup-16'] as const)(
    '%s: when the better seed always wins, every round pairs best with worst',
    (format) => {
      const stage = bracketOf(format, true);
      const seeds = seedPositions(stage.teams).map((s) => `seed-${String(s).padStart(2, '0')}`);
      const winners: Record<string, string> = {};
      const series: Record<string, SeriesResult> = {};
      const pairs: Record<string, string[]> = {};
      for (const slot of stage.slots) {
        const { slots } = resolveBracket(stage, seeds, winners);
        const { top, bottom } = slots.find((s) => s.id === slot.id)!;
        const [best, worst] = [top!, bottom!].sort() as [string, string];
        winners[slot.id] = best;
        const need = Math.ceil(stage.rounds.find((r) => r.id === slot.round)!.bestOf / 2);
        series[slot.id] = { team1: best, team2: worst, score1: need, score2: 0 };
        (pairs[slot.round] ??= []).push(`${Number(best.slice(5))}-${Number(worst.slice(5))}`);
      }
      expect(pairs.final).toEqual(['1-2']);
      expect(pairs.sf?.toSorted()).toEqual(['1-4', '2-3']);
      expect(pairs.third).toEqual(['3-4']);
      if (pairs.qf) expect(pairs.qf.toSorted()).toEqual(['1-8', '2-7', '3-6', '4-5']);
      expect(bracketOutcome(stage, { positions: seeds, series })).toMatchObject({
        champion: 'seed-01',
        issues: [],
      });
    },
  );
});
