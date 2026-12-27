# Format templates

Every tournament on Bracket Oracle starts from one of these templates. A template lists the stages
of the event, which stage each round predicts, the slots of the bracket and the points for every
pick. Pools are scored with exactly these numbers; an admin may change the points for one
tournament only before its round opens, and the changed copy is published with the round.

| File                 | Event                                | Groups round                   | Bracket round                         |
| -------------------- | ------------------------------------ | ------------------------------ | ------------------------------------- |
| `ti.json`            | The International                    | Swiss to 4 wins, 16 teams: 190 | Double elimination, 8 teams: 195      |
| `pgl-wallachia.json` | PGL Wallachia                        | Swiss to 3 wins, 16 teams: 180 | Double elimination, 8 teams: 195      |
| `blast-slam.json`    | BLAST Slam                           | Four GSL groups: 80            | Double elimination, 6 teams: 165      |
| `cs2-major.json`     | CS2 Major                            | Stage 3, Swiss, 16 teams: 180  | Single elimination, 8 teams: 120 + 10 |
| `lol-worlds.json`    | League of Legends World Championship | Swiss stage, 16 teams: 180     | Single elimination, 8 teams: 120      |
| `lol-msi.json`       | Mid-Season Invitational              | None (play-in not predicted)   | Double elimination, 8 teams, Bo5: 195 |

Numbers are the most base points a perfect prediction earns, before the exact-score bonus (+5 for
a Bo3, +10 for a Bo5) and the underdog multiplier. Each template's `reference` names the edition it
was checked against on Liquipedia. "+ 10" is the third-place decider (below): it counts only at an
event that plays one.

`format.schema.json` is the JSON Schema (draft 2020-12) of a template. It covers the shape; the
engine's `validateFormat` also checks the slot wiring, the Swiss records behind every bucket and
the bucket sizes. Check any template yourself:

```bash
node packages/verify/dist/cli.js format packages/engine/formats/ti.json
```

## Cups

Community tournaments start from a plain cup instead: a bracket for Dota 2, CS2 or LoL, with no
group stage and no reference event. `cupTemplate({ format, game, bestOf, finalBestOf, thirdPlace })`
makes the template, and the copy the organizer chose is published with the round.

| Format         | Bracket                      | Series | Points     |
| -------------- | ---------------------------- | ------ | ---------- |
| `cup-4`        | Single elimination, 4 teams  | 3      | 80 (+ 10)  |
| `cup-8`        | Single elimination, 8 teams  | 7      | 120 (+ 10) |
| `cup-16`       | Single elimination, 16 teams | 15     | 160 (+ 10) |
| `cup-double-8` | Double elimination, 8 teams  | 14     | 195        |

"+ 10" is an optional third-place match. The round of 16 is worth 5 points per series, and points
double every round up to 40 for the final. `seedPositions(teams)` gives the seed at each starting
position: seed 1 meets the last seed first, and seeds 1 and 2 can only meet in the final.

## How slots work

Bracket slots name where each team comes from: a starting position (`position`, numbered from the
top of the bracket), or the winner or loser of an earlier slot (`winnerOf`, `loserOf`). The same
edges appear in PandaScore's `previous_matches`, so an imported bracket can be matched to its
template by shape. A pick is the winner of a slot; picked losers drop to the lower bracket on
their own.

## Third-place decider

A single-elimination bracket may have one round on the `third-place` side, with one slot between
the losers of the two series that feed the final (PGL Major Singapore 2026 played the first one at
a Major; PGL and ESL tier-1 events play one too). It is worth a quarterfinal: 10 points, plus the
exact-score bonus. Its winner places third and its loser fourth; the champion still comes from the
final. An event that plays no decider drops the round on import (`withoutThirdPlace`), and a
replay of such an event does the same, so `cs2-major` keeps 120 there.

## Changing a template

Edit `src/formats/templates.ts`, bump the template's `version`, then regenerate the files:

```bash
pnpm --filter @bracket-oracle/engine formats:export
```

A test fails while these files differ from the code.
