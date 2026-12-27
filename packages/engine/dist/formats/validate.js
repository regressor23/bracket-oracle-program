import { formatTemplateSchema, } from './schema.js';
/** Stage kinds the "Groups" round can predict. */
const GROUP_KINDS = new Set(['swiss', 'gsl', 'round-robin']);
function formatRecord(wins, losses) {
    return `${wins}-${losses}`;
}
function parseRecord(record) {
    const [wins, losses] = record.split('-').map(Number);
    return [wins ?? 0, losses ?? 0];
}
/**
 * How many teams finish a Swiss stage on each record, when teams always play opponents with the
 * same record. Returns null when some record group has an odd number of teams, because then the
 * organizer's bye or cross-record pairing decides the split and the counts are not fixed.
 */
export function swissRecordDistribution(stage) {
    const { teams, winsToFinish: maxWins, lossesToFinish: maxLosses, rounds } = stage;
    let active = new Map([[formatRecord(0, 0), teams]]);
    const finished = new Map();
    const add = (map, key, count) => map.set(key, (map.get(key) ?? 0) + count);
    for (let round = 1; round <= rounds && active.size > 0; round += 1) {
        const next = new Map();
        for (const [key, count] of active) {
            if (count % 2 !== 0)
                return null;
            const [wins, losses] = parseRecord(key);
            for (const [w, l] of [
                [wins + 1, losses],
                [wins, losses + 1],
            ]) {
                const done = w === maxWins || l === maxLosses || round === rounds;
                add(done ? finished : next, formatRecord(w, l), count / 2);
            }
        }
        active = next;
    }
    // Fewer rounds than needed is caught by the caller; anything still active did not finish.
    for (const [key, count] of active)
        add(finished, key, count);
    return new Map([...finished].sort(([a], [b]) => {
        const [aw, al] = parseRecord(a);
        const [bw, bl] = parseRecord(b);
        return bw - aw || al - bl;
    }));
}
function checkSwiss(stage, at, issues) {
    const push = (path, message) => issues.push({ path: `${at}${path}`, message });
    if (stage.rounds > stage.winsToFinish + stage.lossesToFinish - 1) {
        push('.rounds', 'no team can play this many rounds before reaching a finishing record');
    }
    const distribution = swissRecordDistribution(stage);
    if (!distribution) {
        push('.teams', 'some record group has an odd number of teams, so bucket sizes are not fixed');
        return;
    }
    const eliminationRecords = new Set(stage.eliminationRound?.records ?? []);
    for (const record of eliminationRecords) {
        if (!distribution.has(record)) {
            push('.eliminationRound.records', `no team can finish the Swiss rounds on ${record}`);
        }
    }
    const eliminationTeams = [...eliminationRecords].reduce((sum, record) => sum + (distribution.get(record) ?? 0), 0);
    if (eliminationTeams % 2 !== 0) {
        push('.eliminationRound.records', 'the elimination round needs an even number of teams');
    }
    const seenIds = new Set();
    const covered = new Map();
    let totalSize = 0;
    stage.buckets.forEach((bucket, index) => {
        const path = `.buckets[${index}]`;
        if (seenIds.has(bucket.id))
            push(`${path}.id`, `duplicate bucket id "${bucket.id}"`);
        seenIds.add(bucket.id);
        totalSize += bucket.size;
        if (bucket.eliminationRound && !stage.eliminationRound) {
            push(`${path}.eliminationRound`, 'this stage has no elimination round');
        }
        let expectedSize = 0;
        for (const record of bucket.records) {
            const count = distribution.get(record);
            if (count === undefined) {
                push(`${path}.records`, `no team can finish on ${record}`);
                continue;
            }
            const inElimination = eliminationRecords.has(record);
            if (inElimination !== Boolean(bucket.eliminationRound)) {
                push(`${path}.records`, inElimination
                    ? `${record} plays the elimination round, so the bucket must say "won" or "lost"`
                    : `${record} does not play the elimination round`);
            }
            const key = inElimination ? `${record}/${bucket.eliminationRound ?? '?'}` : record;
            covered.set(key, (covered.get(key) ?? 0) + 1);
            expectedSize += inElimination ? 0 : count;
        }
        if (bucket.eliminationRound) {
            const coversAll = [...eliminationRecords].every((record) => bucket.records.includes(record));
            if (!coversAll) {
                push(`${path}.records`, 'an elimination-round bucket must list every elimination record');
            }
            expectedSize = eliminationTeams / 2;
        }
        if (bucket.size !== expectedSize) {
            push(`${path}.size`, `expected ${expectedSize} teams for ${bucket.records.join(', ')}`);
        }
        const [wins, losses] = parseRecord(bucket.records[0] ?? '0-0');
        const mustAdvance = bucket.eliminationRound === 'won' ||
            (!bucket.eliminationRound && wins === stage.winsToFinish);
        const mustExit = bucket.eliminationRound === 'lost' ||
            (!bucket.eliminationRound && losses === stage.lossesToFinish);
        if ((mustAdvance && !bucket.advances) || (mustExit && bucket.advances)) {
            push(`${path}.advances`, mustAdvance ? 'these teams advance' : 'these teams are eliminated');
        }
    });
    for (const record of distribution.keys()) {
        const keys = eliminationRecords.has(record) ? [`${record}/won`, `${record}/lost`] : [record];
        for (const key of keys) {
            const times = covered.get(key) ?? 0;
            if (times !== 1) {
                push('.buckets', `${key} must be in exactly one bucket, found ${times}`);
            }
        }
    }
    if (totalSize !== stage.teams) {
        push('.buckets', `bucket sizes add up to ${totalSize}, the stage has ${stage.teams} teams`);
    }
}
function describeSource(source) {
    if ('position' in source)
        return `position ${source.position}`;
    if ('winnerOf' in source)
        return `winner of ${source.winnerOf}`;
    return `loser of ${source.loserOf}`;
}
function checkBracket(stage, at, issues) {
    const push = (path, message) => issues.push({ path: `${at}${path}`, message });
    const roundIndex = new Map();
    stage.rounds.forEach((round, index) => {
        if (roundIndex.has(round.id))
            push(`.rounds[${index}].id`, `duplicate round id "${round.id}"`);
        roundIndex.set(round.id, index);
        if (stage.style === 'single-elimination' && round.side === 'lower') {
            push(`.rounds[${index}].side`, 'a single-elimination bracket has no lower bracket');
        }
        if (round.side === 'third-place' && stage.style !== 'single-elimination') {
            push(`.rounds[${index}].side`, 'only a single-elimination bracket has a third-place decider');
        }
    });
    const thirdPlaceRounds = stage.rounds.filter((round) => round.side === 'third-place');
    if (thirdPlaceRounds.length > 1)
        push('.rounds', 'a bracket has at most one third-place round');
    const sideOf = (roundId) => stage.rounds.find((round) => round.id === roundId)?.side ?? 'upper';
    const slotById = new Map();
    const positions = new Map();
    const winnerUses = new Map();
    const loserUses = new Map();
    stage.slots.forEach((slot, index) => {
        const path = `.slots[${index}]`;
        if (slotById.has(slot.id))
            push(`${path}.id`, `duplicate slot id "${slot.id}"`);
        const ownRound = roundIndex.get(slot.round);
        if (ownRound === undefined)
            push(`${path}.round`, `unknown round "${slot.round}"`);
        const ownSide = sideOf(slot.round);
        const sources = [
            ['top', slot.top],
            ['bottom', slot.bottom],
        ];
        for (const [field, source] of sources) {
            const sourcePath = `${path}.${field}`;
            if ('position' in source) {
                if (source.position > stage.teams) {
                    push(sourcePath, `position ${source.position} is above the ${stage.teams} teams`);
                }
                positions.set(source.position, (positions.get(source.position) ?? 0) + 1);
                // Lower-bracket starts are real formats (DreamLeague: third and fourth of the group
                // start in the lower semifinal); nobody starts in the grand final.
                if (ownSide === 'final')
                    push(sourcePath, 'teams cannot start in the final');
                if (ownSide === 'third-place')
                    push(sourcePath, 'the third-place decider takes two losers');
                continue;
            }
            const from = 'winnerOf' in source ? source.winnerOf : source.loserOf;
            const earlier = slotById.get(from);
            if (!earlier) {
                push(sourcePath, `${describeSource(source)}: no earlier slot with this id`);
                continue;
            }
            if (earlier.round === slot.round) {
                push(sourcePath, `${describeSource(source)} comes from the same round`);
            }
            const fromSide = sideOf(earlier.round);
            if ('winnerOf' in source) {
                winnerUses.set(from, (winnerUses.get(from) ?? 0) + 1);
                const allowed = ownSide === 'final' ? fromSide !== 'final' : fromSide === ownSide;
                if (ownSide === 'third-place')
                    push(sourcePath, 'the third-place decider takes two losers');
                else if (!allowed)
                    push(sourcePath, `the ${fromSide} bracket cannot feed the ${ownSide} side`);
            }
            else {
                loserUses.set(from, (loserUses.get(from) ?? 0) + 1);
                if (ownSide === 'third-place') {
                    // Checked below, once the slot that decides the champion is known.
                }
                else if (stage.style === 'single-elimination') {
                    push(sourcePath, 'single elimination never moves a loser on, except to a third-place decider');
                }
                else if (fromSide !== 'upper' || ownSide !== 'lower') {
                    push(sourcePath, 'only upper-bracket losers move, and only to the lower bracket');
                }
            }
        }
        const top = 'position' in slot.top ? null : Object.values(slot.top)[0];
        const bottom = 'position' in slot.bottom ? null : Object.values(slot.bottom)[0];
        if (top !== null && top === bottom)
            push(path, 'both teams come from the same slot');
        slotById.set(slot.id, { index, round: slot.round });
    });
    for (let position = 1; position <= stage.teams; position += 1) {
        const times = positions.get(position) ?? 0;
        if (times !== 1)
            push('.slots', `position ${position} must start exactly once, found ${times}`);
    }
    for (const [id, times] of [...winnerUses, ...loserUses]) {
        if (times > 1)
            push('.slots', `the result of ${id} is used ${times} times`);
    }
    // The decider's winner goes nowhere either, but it does not decide the champion.
    const isThirdPlace = (slot) => sideOf(slot.round) === 'third-place';
    const champions = stage.slots.filter((slot) => !winnerUses.has(slot.id) && !isThirdPlace(slot));
    if (champions.length !== 1) {
        push('.slots', `exactly one slot must decide the champion, found ${champions.length}`);
    }
    const deciders = stage.slots.filter(isThirdPlace);
    if (thirdPlaceRounds.length > 0 && deciders.length !== 1) {
        push('.slots', `the third-place round needs exactly one slot, found ${deciders.length}`);
    }
    // The decider is played by the two teams that lose the series feeding the final.
    const championSlot = champions.length === 1 ? champions[0] : undefined;
    for (const decider of deciders) {
        const index = stage.slots.indexOf(decider);
        const losers = [decider.top, decider.bottom].flatMap((s) => 'loserOf' in s ? [s.loserOf] : []);
        const semis = championSlot === undefined
            ? []
            : [championSlot.top, championSlot.bottom].flatMap((s) => 'winnerOf' in s ? [s.winnerOf] : []);
        const sameSet = losers.length === 2 && semis.length === 2 && losers.every((id) => semis.includes(id));
        if (!sameSet) {
            push(`.slots[${index}]`, 'the third-place decider takes the losers of the two series that feed the final');
        }
    }
    stage.slots.forEach((slot, index) => {
        const side = sideOf(slot.round);
        if (side === 'third-place')
            return;
        const isChampionSlot = !winnerUses.has(slot.id);
        if (isChampionSlot !== (side === 'final')) {
            push(`.slots[${index}]`, isChampionSlot
                ? 'the slot that decides the champion belongs in a final round'
                : 'only the slot that decides the champion belongs in a final round');
        }
        if (stage.style === 'double-elimination' && side === 'upper' && !loserUses.has(slot.id)) {
            push(`.slots[${index}]`, 'an upper-bracket loser must drop to the lower bracket');
        }
    });
    if (stage.bracketReset && stage.style !== 'double-elimination') {
        push('.bracketReset', 'only a double-elimination grand final can be reset');
    }
}
/** Checks that need the whole template; run after the Zod schema accepts the shape. */
export function checkTemplate(template) {
    const issues = [];
    const stageIndex = new Map();
    template.stages.forEach((stage, index) => {
        const at = `stages[${index}]`;
        if (stageIndex.has(stage.id))
            issues.push({ path: `${at}.id`, message: 'duplicate stage id' });
        stageIndex.set(stage.id, index);
        if (stage.kind === 'swiss')
            checkSwiss(stage, at, issues);
        if (stage.kind === 'bracket')
            checkBracket(stage, at, issues);
        if (stage.kind === 'round-robin' && stage.advancePerGroup >= stage.teamsPerGroup) {
            issues.push({ path: `${at}.advancePerGroup`, message: 'someone has to be eliminated' });
        }
    });
    const { groups, bracket } = template.rounds;
    const bracketIndex = stageIndex.get(bracket.stage);
    const bracketStage = bracketIndex === undefined ? undefined : template.stages[bracketIndex];
    if (!bracketStage) {
        issues.push({ path: 'rounds.bracket.stage', message: `unknown stage "${bracket.stage}"` });
    }
    else if (bracketStage.kind !== 'bracket') {
        issues.push({ path: 'rounds.bracket.stage', message: 'the Bracket round predicts a bracket' });
    }
    if (groups) {
        const groupsIndex = stageIndex.get(groups.stage);
        const groupsStage = groupsIndex === undefined ? undefined : template.stages[groupsIndex];
        if (!groupsStage) {
            issues.push({ path: 'rounds.groups.stage', message: `unknown stage "${groups.stage}"` });
        }
        else if (!GROUP_KINDS.has(groupsStage.kind)) {
            issues.push({
                path: 'rounds.groups.stage',
                message: 'the Groups round predicts a Swiss, GSL or round-robin stage',
            });
        }
        else if (bracketIndex !== undefined && (groupsIndex ?? 0) > bracketIndex) {
            issues.push({ path: 'rounds.groups.stage', message: 'groups must come before the bracket' });
        }
    }
    const predicted = new Set([bracket.stage, groups?.stage]);
    template.stages.forEach((stage, index) => {
        if (stage.kind !== 'not-predicted' && !predicted.has(stage.id)) {
            issues.push({
                path: `stages[${index}].kind`,
                message: 'no round predicts this stage; describe it as "not-predicted"',
            });
        }
    });
    return issues;
}
/** Parses unknown JSON as a format template and runs every check. */
export function validateFormat(input) {
    const parsed = formatTemplateSchema.safeParse(input);
    if (!parsed.success) {
        return {
            ok: false,
            issues: parsed.error.issues.map((issue) => ({
                path: issue.path
                    .map((part, i) => typeof part === 'number' ? `[${part}]` : `${i === 0 ? '' : '.'}${String(part)}`)
                    .join('') || '<root>',
                message: issue.message,
            })),
        };
    }
    const issues = checkTemplate(parsed.data);
    return issues.length === 0 ? { ok: true, template: parsed.data } : { ok: false, issues };
}
//# sourceMappingURL=validate.js.map