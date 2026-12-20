import { ANALYSIS_VERSION, analyze, canonical, hash } from './analysis.js';
import { EVIDENCE_VERSION, assess, evidence, scoreProblem, settled } from './decision.js';

export const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
export const ids = rows => rows.map(r => r.entry.uid).sort((a,b) => a-b);
export function ensure(ok, message = 'Evidence changed. Scan and assess again.') {
    if (!ok) throw Error(message);
}

export function chatScanDecision(chat, previous, interval) {
    const count = chat.filter(message => !message.is_system).length;
    if (!Number.isSafeInteger(previous) || count < previous) return { count, due: false, reset: true };
    return { count, due: count - previous >= interval, reset: false };
}

// Automatic scans reuse assessment results while a group's update entries stay unchanged.
export const assessmentMark = async group => ({
    mark: await hash([ANALYSIS_VERSION, EVIDENCE_VERSION,
        group.rows.map(r => r.entry), (group.summaries || []).map(r => r.entry),
        group.rows.map(r => ({ uid: r.entry.uid, replacements: r.replacements, protections: r.protections })),
        group.issues || [], group.assessmentInputs || [], group.current || []]),
    candidates: group.candidates.map(r => r.entry.uid),
    decisions: Object.fromEntries(group.candidates.filter(r => r.decision)
        .map(r => [r.entry.uid, r.decision])),
});

const markedConclusion = decision => typeof decision?.evidenceMark === 'string' && decision.evidenceMark.length > 0
    && Array.isArray(decision.removals) && decision.removals.every(Number.isSafeInteger) && settled(decision.scores);

export async function carryDecisions(previous, scan) {
    let reused = 0;
    if (!previous) return reused;
    for (const group of scan.groups) {
        const mark = await assessmentMark(group);
        const old = previous.groups.get(group.name);
        if (!old || old.mark !== mark.mark || canonical(mark.candidates) !== canonical(old.candidates)) continue;
        for (const row of group.candidates) {
            const decision = old.decisions[row.entry.uid];
            if (!markedConclusion(decision)) continue;
            const state = evidence(group, row, decision.removals);
            const evidenceMark = state ? await hash(state) : null;
            if (evidenceMark && decision.evidenceMark === evidenceMark) {
                row.decision = decision;
                row.reused = true;
                reused++;
            }
        }
    }
    return reused;
}

// A concluded decision is final for its exact removal set and versioned evidence; inconclusive results may be retried.
export function reusable(row, removals) {
    return markedConclusion(row.decision) && canonical(row.decision.removals) === canonical(removals);
}

export function needsAutomaticAssessment(group) {
    const removals = ids(group.candidates);
    return group.candidates.some(row => !reusable(row, removals));
}

export function emptyAssessment(book) {
    return { book, groups: new Map() };
}

export async function recordAssessment(store, book, group) {
    if (store.book !== book) { store.book = book; store.groups.clear(); }
    store.groups.set(group.name, await assessmentMark(group));
    return store;
}

export function pruneAssessment(store, book, scan) {
    if (!store || store.book !== book) return;
    const names = new Set(scan.groups.map(group => group.name));
    for (const name of [...store.groups.keys()]) if (!names.has(name)) store.groups.delete(name);
}

// Only concluded decisions persist; NPC names stay inert Map keys, never object keys.
export function serializeAssessment(store) {
    if (!store) return null;
    const groups = [];
    for (const [name, mark] of store.groups)
        groups.push([name, { mark: mark.mark, candidates: mark.candidates,
            decisions: Object.fromEntries(Object.entries(mark.decisions).filter(([, d]) => markedConclusion(d))) }]);
    return { book: store.book, groups };
}

export function parseAssessment(data) {
    if (!data || typeof data.book !== 'string' || !Array.isArray(data.groups)) return null;
    const groups = new Map();
    for (const entry of data.groups) {
        const [name, mark] = Array.isArray(entry) ? entry : [];
        if (typeof name !== 'string' || !mark || typeof mark !== 'object' || Array.isArray(mark)
            || typeof mark.mark !== 'string' || !Array.isArray(mark.candidates)
            || !mark.candidates.every(Number.isSafeInteger)
            || !mark.decisions || typeof mark.decisions !== 'object' || Array.isArray(mark.decisions)) continue;
        groups.set(name, mark);
    }
    return { book: data.book, groups };
}

export async function evaluate(group, rows, config, signal, check, report, request, { force = false, record = null } = {}) {
    const removals = ids(rows);
    for (const row of rows) {
        await check();
        const state = evidence(group, row, removals);
        const evidenceMark = state ? await hash(state) : null;
        await check();
        if (!force && reusable(row, removals) && row.decision.evidenceMark === evidenceMark) continue;
        report(row);
        const decision = await assess(config, state, signal, request);
        await check();
        row.decision = { ...decision, removals, evidenceMark };
        row.reused = false;
        if (record) await record(group);
    }
}

export function eligible(row) {
    return row.evidenceComplete !== false && !row.reason && !!row.decision
        && !row.decision.reason && !scoreProblem(row.decision.scores);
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
        startRound(round, sets.reduce((total, [, rows]) => total + rows.filter(row => !reusable(row, ids(rows))).length, 0));
        for (const [group, rows] of sets) {
            await checkGroup(group, rows, round);
            for (const row of rows) {
                if (!eligible(row)) selected.delete(row);
            }
            const remaining = rows.filter(row => selected.has(row));
            ensure(remaining.length < rows.length || !needsAssessment(remaining), 'Assessment did not finish checking this selection.');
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
            reason: 'Fully superseded · Assessment passed', replacements: [...new Set(r.replacements.map(x => x.to.uid))],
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

async function preflight(rows, data, recent) {
    const selectedIds = ids(rows);
    ensure(rows.length && new Set(selectedIds).size === selectedIds.length, 'Invalid selection.');
    ensure(rows.every(row => eligible(row) && row.decision?.evidenceMark), 'Assessment evidence missing.');
    ensure(rows.every(row => (row.replacements || []).every(replacement =>
        !selectedIds.includes(replacement.to.uid))), 'Replacement witness is also selected.');
    const groups = analyze(data, recent).groups, seen = new Set();
    for (const group of groups) {
        const selected = rows.filter(row => row.name === group.name);
        if (!selected.length) continue;
        for (const row of selected) seen.add(row.entry.uid);
        const removalIds = ids(selected);
        ensure(!needsAssessment(selected), 'Assess the exact selection first.');
        for (const row of selected) {
            const current = group.rows.find(candidate => candidate.entry.uid === row.entry.uid);
            ensure(current && !current.reason && group.candidates.some(candidate =>
                candidate.entry.uid === row.entry.uid), 'Assessment evidence missing.');
            const state = evidence(group, current, removalIds);
            ensure(state && await hash(state) === row.decision.evidenceMark,
                'Assessment evidence changed. Assess the exact selection again.');
            ensure(current.replacements.every(replacement => !removalIds.includes(replacement.to.uid)),
                'Replacement witness is also selected.');
        }
    }
    ensure(seen.size === rows.length, 'Assessment evidence missing.');
}

export async function apply({ batch, items, rows, undo = false, data, recent, io }) {
    const expected = structuredClone(data);
    for (const item of items) {
        const entry = expected.entries[item.uid];
        ensure(entry && item.before === false && item.status === (undo ? 'verified' : 'pending'),
            'Entry status changed before write preflight.');
        ensure(await hash(entry) === (undo ? item.disabled : item.fingerprint),
            'Entry changed before write preflight.');
    }
    if (!undo) {
        ensure(rows.length && canonical(ids(rows)) === canonical(items.map(i => i.uid).sort((a,b)=>a-b)));
        await preflight(rows, data, recent);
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
