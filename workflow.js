import { analyze, canonical, hash } from './analysis.js';
import { assess, evidence, scoreProblem } from './decision.js';

export const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
export const ids = rows => rows.map(r => r.entry.uid).sort((a,b) => a-b);
export function ensure(ok, message = 'Evidence changed. Scan and assess again.') {
    if (!ok) throw Error(message);
}

export async function schedule(group, previous, settings) {
    const entries = Object.fromEntries(await Promise.all(group.rows.map(async r => {
        const { content, ...metadata } = r.entry;
        return [r.entry.uid, { metadata: await hash(metadata), length: content.length, hash: await hash(content) }];
    })));
    const profile = await hash(group.profiles);
    const count = group.blocks.length;
    let changed = previous && (previous.profile !== profile || previous.problem !== group.problem);
    // A pure append advances the interval. Any modification of the original prefix invalidates review.
    for (const [id, old] of Object.entries(previous?.entries || {})) {
        const current = entries[id];
        if (old.metadata !== current?.metadata) { changed = true; break; }
        if (old.hash === current.hash) continue;
        const row = group.rows.find(r => String(r.entry.uid) === id);
        if (count <= previous.count || old.hash !== await hash(row.entry.content.slice(0,old.length))) {
            changed = true; break;
        }
    }
    const due = previous ? changed || count >= previous.count + settings.interval
        : count > settings.threshold;
    return { due, snapshot: { profile, entries, count, problem: group.problem } };
}

export async function evaluate(group, rows, config, signal, check, report, request) {
    const removals = ids(rows);
    for (const row of rows) {
        await check();
        report(row);
        const decision = await assess(config, evidence(group, row, removals), signal, request);
        await check();
        row.decision = { ...decision, removals };
    }
}

export function eligible(row) {
    return !row.reason && !!row.decision && !row.decision.reason && !scoreProblem(row.decision.scores);
}
export function needsAssessment(rows) {
    const set = canonical(ids(rows));
    return rows.some(r => !eligible(r) || canonical(r.decision.removals) !== set);
}

export function selectionSets(groups, selected) {
    return groups.map(group => [group, group.candidates.filter(row => selected.has(row))])
        .filter(([, rows]) => needsAssessment(rows));
}

export function selectionRequestLimit(sets) {
    // A group with failures loses at least one entry before the next round.
    return sets.reduce((total, [, rows]) => total + rows.length * (rows.length + 1) / 2, 0);
}

export async function settleSelection(groups, selected, checkGroup, startRound = () => {}) {
    let round = 0;
    for (let sets = selectionSets(groups, selected); sets.length; sets = selectionSets(groups, selected)) {
        round++;
        startRound(round, sets.reduce((total, [, rows]) => total + rows.length, 0));
        for (const [group, rows] of sets) {
            await checkGroup(group, rows, round);
            for (const row of rows) {
                if (!eligible(row)) selected.delete(row);
            }
            const remaining = rows.filter(row => selected.has(row));
            ensure(remaining.length < rows.length || !needsAssessment(remaining), 'Jev did not finish checking this selection.');
        }
    }
    return round;
}

// The journal records intent before dispatch. A lost acknowledgement cannot prove ownership.
export async function createBatch(scope, rows) {
    return { id: crypto.randomUUID(), time: new Date().toISOString(), book: scope.book,
        status: 'pending', items: await Promise.all(rows.map(async r => ({
            uid: r.entry.uid, before: r.entry.disable, fingerprint: await hash(r.entry),
            disabled: await hash({ ...r.entry, disable: true }), status: 'pending',
            reason: 'Fully superseded · Jev passed', replacements: [...new Set(r.replacements.map(x => x.to.uid))],
        }))) };
}

export async function restorable(batch, data, history) {
    const items = [];
    for (const item of batch.items) {
        const entry = data.entries[item.uid];
        const newer = history.slice(history.indexOf(batch)+1).some(b =>
            b.book === batch.book && b.items.some(i => i.uid === item.uid && i.status !== 'pending'));
        if (!newer && item.status === 'verified' && item.before === false && entry?.disable === true
            && item.disabled === await hash(entry)) items.push(item);
    }
    return items;
}

export async function apply({ batch, items, rows, undo = false, data, recent, io }) {
    const expected = structuredClone(data);
    if (!undo) {
        ensure(rows.length && canonical(ids(rows)) === canonical(items.map(i => i.uid).sort((a,b)=>a-b)));
        const groups = analyze(data, recent).groups;
        ensure(rows.every(r => eligible(r) && groups.some(g => g.name === r.name && g.profiles.length === 1
            && g.candidates.some(candidate => candidate.entry.uid === r.entry.uid))), 'Assessment or profile missing.');
        for (const g of groups) {
            const selected = rows.filter(r => r.name === g.name);
            ensure(!needsAssessment(selected), 'Assess the exact selection first.');
        }
    }
    batch.status = undo ? 'restoring' : 'applying';
    io.persist();
    try {
        for (const item of items) {
            const entry = expected.entries[item.uid];
            ensure(item.before === false && item.status === (undo ? 'verified' : 'pending'));
            ensure(await hash(entry) === (undo ? item.disabled : item.fingerprint));
            if (!undo) {
                const remaining = analyze(expected, recent).groups.flatMap(g => g.candidates);
                const candidate = remaining.find(r => r.entry.uid === item.uid);
                ensure(candidate && candidate.replacements.every(x => !items.some(i => i.uid === x.to.uid)));
            }
            await io.check(expected);
            io.beforeDispatch?.();
            item.status = undo ? 'restoring' : 'writing';
            io.persist();
            io.guard();
            entry.disable = !undo; // local comparison copy only
            await io.field(item.uid, !undo, expected);
            await io.verify(expected);
            io.guard();
            item.status = undo ? 'restored' : 'verified';
            io.persist();
        }
        batch.status = undo ? batch.items.some(i => i.status === 'verified') ? 'partially restored' : 'restored' : 'complete';
    } catch (error) {
        batch.status = 'interrupted';
        throw error;
    } finally { io.persist(); }
}

export function lockChat(doc) {
    const controls = [...doc.querySelectorAll('#send_form, #send_textarea, #send_but, #option_regenerate, .swipe_left, .swipe_right')];
    const states = controls.map(el => [el, el.inert, el.disabled]);
    for (const [el] of states) {
        el.inert = true;
        if ('disabled' in el) el.disabled = true;
    }
    // A modal dialog also makes dynamically added controls outside it inert.
    const stop = event => {
        event.preventDefault();
        event.stopImmediatePropagation();
    };
    const keyboard = event => {
        if (!event.target.closest?.('#npc-reconcile-task')) stop(event);
    };
    doc.addEventListener('keydown', keyboard, true);
    doc.addEventListener('keyup', keyboard, true);
    return () => {
        doc.removeEventListener('keydown', keyboard, true);
        doc.removeEventListener('keyup', keyboard, true);
        for (const [el, inert, disabled] of states) {
            el.inert = inert;
            if ('disabled' in el) el.disabled = disabled;
        }
    };
}

export class Gate {
    imports = 0;
    generating = false;
    busy = false;
    async run(fn) {
        ensure(!this.busy, 'Another reconciliation is running.');
        this.busy = true;
        try { return await fn(); } finally { this.busy = false; }
    }
    async wait(idle, signal) {
        const start = Date.now();
        while (this.imports || this.generating || !idle()) {
            signal.throwIfAborted();
            ensure(Date.now()-start < 120000, 'Still busy. Try again after generation and import.');
            await delay(100);
        }
        signal.throwIfAborted();
    }
}
