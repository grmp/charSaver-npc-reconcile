import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, canonical, hash, summaryComment } from '../analysis.js';
import { summaryEvidence } from '../summary.js';
import { activationConflictFields, activationSources, activationTemplate, activationValues, applySummary,
    createSummaryBatch } from '../summary-workflow.js';

const relationships = (trust = 'high') => '- Relationships=\n  - Marcus= role=partner; trust=' + trust;
const block = (timestamp, body = relationships(), name = 'Lena') =>
    '<npc_update name="' + name + '" timestamp="' + timestamp + '">\n' + body + '\n</npc_update>';
const entry = (uid, content, extra = {}) => ({ uid, content, disable: false, key: ['Lena'], comment: 'Entry ' + uid, ...extra });
const stamp = minute => '2025-07-12T10:' + String(minute).padStart(2, '0');

function fixture() {
    return { entries: {
        0: entry(0, '<npc name="Lena">Original profile</npc>', { comment: 'Profile' }),
        1: entry(1, block(stamp(1), relationships('low') + '\n- Beliefs= Keep this qualification')),
        2: entry(2, block(stamp(2), relationships('high'))),
        3: entry(3, block(stamp(3), relationships('secret')), { disable: true }),
        4: entry(4, block(stamp(1), relationships('other'), 'Other'), { key: ['Other'] }),
    } };
}
const group = data => analyze(data, 0).groups.find(candidate => candidate.name === 'Lena');
function addSummary(data, uid, timestamp, disable = false) {
    data.entries[uid] = entry(uid, block(timestamp, relationships('high') + '\n- Beliefs= Preserved qualification'), {
        comment: summaryComment('Lena'), disable, key: ['Lena'],
    });
}
function summaryFixture() {
    const data = fixture();
    addSummary(data, 5, stamp(2));
    data.entries[1].disable = data.entries[2].disable = true;
    data.entries[6] = entry(6, block(stamp(3), relationships('stable')));
    return data;
}
const summaryContent = state => block(state.output.timestamp,
    relationships('high') + '\n- Beliefs= Preserved qualification');
const override = (uid, extra = {}) => ({ kind: 'activation-template', uid, confirmed: true, ...extra });

const parseArray = value => {
    try {
        const parsed = JSON.parse(value);
        if (Array.isArray(parsed)) return parsed.map(String);
    } catch {}
    return value.split(',').map(item => item.trim()).filter(Boolean);
};
function fakeIO(data) {
    const stored = structuredClone(data), calls = [];
    const io = {
        stored, calls, failWhen: null,
        async check(expected, name = 'setentryfield') {
            assert.equal(canonical(stored), canonical(expected));
            calls.push(['check', name]);
        },
        beforeDispatch() {}, guard() {}, persist() {},
        async create(before, allocated) {
            const uid = Math.max(0, ...Object.keys(stored.entries).map(Number)) + 1;
            stored.entries[uid] = { uid, content: '', disable: false, key: [], comment: '' };
            calls.push(['create', uid]);
            await allocated?.(uid);
            return { uid, data: structuredClone(stored) };
        },
        async set(uid, field, value) {
            calls.push(['set', uid, field, String(value)]);
            if (io.failWhen?.(uid, field, String(value))) throw Error('Injected write failure');
            const target = stored.entries[uid], decoded = String(value).replace(/\\([{}|])/g, '$1');
            if (field === 'disable') target.disable = decoded === 'true';
            else if (Array.isArray(target[field])) target[field] = parseArray(decoded);
            else if (field === 'role' || typeof target[field] === 'number') target[field] = Number(decoded);
            else target[field] = decoded;
        },
        async verify(expected) { assert.equal(canonical(stored), canonical(expected)); },
    };
    return io;
}

test('activationSources lists summaries then rows with validated activation values', () => {
    const data = summaryFixture();
    data.entries[6].position = 4;
    const g = group(data);
    const sources = activationSources(g);
    assert.deepEqual(sources.map(source => source.uid), [5, 6]);
    assert.equal(sources[0].row, g.summaries[0]);
    assert.equal(sources[1].row, g.rows[0]);
    assert.deepEqual(sources[0].values, { key: ['Lena'] });
    assert.deepEqual(sources[1].values, { key: ['Lena'], position: 4 });
    const plain = activationSources(group(fixture()));
    assert.deepEqual(plain.map(source => source.uid), [1, 2]);
    assert.deepEqual(plain.map(source => source.values), [{ key: ['Lena'] }, { key: ['Lena'] }]);
});

test('activationSources keeps unsupported values and character filters fatal', () => {
    const cases = [
        [data => { data.entries[1].position = {}; }, /Unsupported activation value/],
        [data => { data.entries[1].key = ['Lena', 7]; }, /Unsupported activation key/],
        [data => { data.entries[1].probability = Infinity; }, /Unsupported activation number/],
        [data => { data.entries[1].characterFilter = { isExclude: false, names: ['Lena'], tags: [] }; }, /Character-filtered/],
        [data => { data.entries[1].characterFilter = { isExclude: true, names: [], tags: [] }; }, /Character-filtered/],
    ];
    for (const [mutate, message] of cases) {
        const data = fixture();
        mutate(data);
        const g = group(data);
        assert.throws(() => activationSources(g), message);
        assert.throws(() => activationConflictFields(g), message);
    }
});

test('activationConflictFields reports sorted value and missing-versus-explicit conflicts', () => {
    assert.deepEqual(activationConflictFields(group(fixture())), []);
    const valued = fixture();
    valued.entries[2].key = ['Other'];
    assert.deepEqual(activationConflictFields(group(valued)), ['key']);
    const missing = fixture();
    missing.entries[2].probability = 80;
    assert.deepEqual(activationConflictFields(group(missing)), ['probability']);
    const both = fixture();
    both.entries[2].key = ['Other'];
    both.entries[2].probability = 80;
    both.entries[2].position = 3;
    assert.deepEqual(activationConflictFields(group(both)), ['key', 'position', 'probability']);
    const nil = fixture();
    nil.entries[2].probability = null;
    assert.deepEqual(activationConflictFields(group(nil)), ['probability']);
    const withSummary = summaryFixture();
    withSummary.entries[6].position = 1;
    assert.deepEqual(activationConflictFields(group(withSummary)), ['position']);
    const same = fixture();
    same.entries[1].probability = 80;
    same.entries[2].probability = 80;
    assert.deepEqual(activationConflictFields(group(same)), []);
});

test('activationTemplate without an override keeps the existing behavior', () => {
    const data = fixture(), g = group(data), built = summaryEvidence(g);
    assert.ok(built.state, built.reason);
    const template = activationTemplate(g, built.state);
    assert.deepEqual(Object.keys(template).sort(), ['entry', 'policy', 'uid']);
    assert.deepEqual(template.policy, { key: 'union', role: 'latest-update' });
    assert.equal(template.uid, 2);
    assert.equal(template.entry, data.entries[2]);
    assert.equal(activationTemplate(g, built.state, null).uid, 2);
    assert.equal(activationTemplate(g, built.state, undefined).uid, 2);
    const conflicted = fixture();
    conflicted.entries[2].probability = 80;
    const cg = group(conflicted), cbuilt = summaryEvidence(cg);
    assert.throws(() => activationTemplate(cg, cbuilt.state), /Conflicting activation settings across summary sources/);
    assert.throws(() => activationTemplate(cg, cbuilt.state, null), /Conflicting activation settings/);
    const withSummary = summaryFixture(), sg = group(withSummary), sbuilt = summaryEvidence(sg);
    assert.ok(sbuilt.state, sbuilt.reason);
    const baseline = activationTemplate(sg, sbuilt.state);
    assert.equal(baseline.uid, 5);
    assert.equal(baseline.entry, withSummary.entries[5]);
    assert.deepEqual(baseline.policy, { key: 'union', role: 'previous-summary' });
});

test('default activation normalizes key-role defaults and keeps latest role ties fail closed', () => {
    const defaults = fixture();
    delete defaults.entries[1].key;
    defaults.entries[2].key = [];
    delete defaults.entries[1].role;
    defaults.entries[2].role = 0;
    const dg = group(defaults), dbuilt = summaryEvidence(dg);
    assert.ok(dbuilt.state, dbuilt.reason);
    assert.deepEqual(activationConflictFields(dg), []);
    assert.doesNotThrow(() => activationTemplate(dg, dbuilt.state));
    const previous = summaryFixture();
    previous.entries[5].role = 0;
    previous.entries[6].role = 2;
    const pg = group(previous), pbuilt = summaryEvidence(pg);
    assert.ok(pbuilt.state, pbuilt.reason);
    const template = activationTemplate(pg, pbuilt.state);
    assert.equal(template.uid, 5);
    assert.equal(template.entry.role, 0);
    assert.deepEqual(template.policy, { key: 'union', role: 'previous-summary' });
    const tied = fixture();
    tied.entries[2].content = block(stamp(1));
    tied.entries[1].role = 1;
    tied.entries[2].role = 2;
    const tg = group(tied), tbuilt = summaryEvidence(tg);
    assert.ok(tbuilt.state, tbuilt.reason);
    assert.throws(() => activationTemplate(tg, tbuilt.state), /Conflicting activation settings/);
    const selected = activationTemplate(tg, tbuilt.state, override(1));
    assert.equal(selected.entry.role, 1);
});

test('default key union and latest role apply only to the new summary', async () => {
    const data = fixture();
    data.entries[1].key = ['Shared', 'Alpha'];
    data.entries[1].role = 1;
    data.entries[2].key = ['Beta', 'Shared'];
    data.entries[2].role = 2;
    const before = structuredClone(data.entries);
    const g = group(data), built = summaryEvidence(g);
    assert.ok(built.state, built.reason);
    const template = activationTemplate(g, built.state);
    assert.equal(template.uid, 2);
    assert.deepEqual(template.policy, { key: 'union', role: 'latest-update' });
    assert.notEqual(template.entry, data.entries[2]);
    assert.deepEqual(template.entry.key, ['Alpha', 'Beta', 'Shared']);
    assert.equal(template.entry.role, 2);
    assert.deepEqual(data.entries, before);
    const io = fakeIO(data), text = summaryContent(built.state);
    const batch = await createSummaryBatch({ book: 'Book' }, g, built.state, text, template);
    assert.equal(batch.templateHash, await hash(activationValues(template.entry)));
    assert.doesNotMatch(JSON.stringify(batch), /Alpha|Beta|Shared/);
    const { uid } = await applySummary({ batch, name: 'Lena', state: built.state, content: text,
        template, data, io });
    assert.equal(batch.status, 'complete');
    assert.deepEqual(io.stored.entries[uid].key, ['Alpha', 'Beta', 'Shared']);
    assert.equal(io.stored.entries[uid].role, 2);
    assert.deepEqual(io.stored.entries[1].key, ['Shared', 'Alpha']);
    assert.deepEqual(io.stored.entries[2].key, ['Beta', 'Shared']);
    assert.equal(io.stored.entries[1].role, 1);
    assert.equal(io.stored.entries[2].role, 2);
    assert.deepEqual(data.entries, before);
    const sourceWrites = io.calls.filter(call => call[0] === 'set' && call[1] !== uid);
    assert.ok(sourceWrites.length > 0);
    assert.ok(sourceWrites.every(call => call[2] === 'disable' && call[3] === 'true'));
});

test('null key and role defaults are materialized before any Apply write', async () => {
    const apply = async (data, selection = null) => {
        const g = group(data), built = summaryEvidence(g);
        assert.ok(built.state, built.reason);
        const template = activationTemplate(g, built.state, selection);
        const io = fakeIO(data), text = summaryContent(built.state);
        const batch = await createSummaryBatch({ book: 'Book' }, g, built.state, text, template);
        const { uid } = await applySummary({ batch, name: 'Lena', state: built.state, content: text,
            template, data, io });
        assert.equal(batch.status, 'complete');
        return { template, io, uid };
    };
    const latestData = fixture();
    latestData.entries[1].key = null;
    latestData.entries[1].role = null;
    latestData.entries[2].key = null;
    latestData.entries[2].role = null;
    const latest = await apply(latestData);
    assert.deepEqual(latest.template.entry.key, []);
    assert.equal(latest.template.entry.role, 0);
    assert.deepEqual(latest.io.stored.entries[latest.uid].key, []);
    assert.equal(latest.io.stored.entries[latest.uid].role, 0);
    assert.equal(latest.io.stored.entries[1].key, null);
    assert.equal(latest.io.stored.entries[1].role, null);
    const previousData = summaryFixture();
    previousData.entries[5].role = null;
    previousData.entries[6].role = 2;
    const previous = await apply(previousData);
    assert.deepEqual(previous.template.policy, { key: 'union', role: 'previous-summary' });
    assert.equal(previous.template.entry.role, 0);
    assert.equal(previous.io.stored.entries[previous.uid].role, 0);
    assert.equal(previous.io.stored.entries[5].role, null);
    const manualData = fixture();
    manualData.entries[1].key = null;
    manualData.entries[1].role = null;
    manualData.entries[2].probability = 80;
    const manual = await apply(manualData, override(1));
    assert.deepEqual(manual.io.stored.entries[manual.uid].key, []);
    assert.equal(manual.io.stored.entries[manual.uid].role, 0);
    assert.equal(manual.io.stored.entries[1].key, null);
    assert.equal(manual.io.stored.entries[1].role, null);
    assert.equal(manual.template.override.kind, 'activation-template');
});

test('activationTemplate override selects one source while unselected values differ', () => {
    const data = fixture();
    data.entries[2].key = ['Other'];
    data.entries[2].probability = 80;
    const g = group(data), built = summaryEvidence(g);
    assert.ok(built.state, built.reason);
    assert.throws(() => activationTemplate(g, built.state), /Conflicting activation settings/);
    const first = activationTemplate(g, built.state, override(1));
    assert.equal(first.uid, 1);
    assert.equal(first.entry, data.entries[1]);
    assert.equal(first.override.kind, 'activation-template');
    assert.equal(first.override.uid, 1);
    assert.equal(first.override.confirmed, true);
    assert.equal(typeof first.override.sourceFingerprint, 'string');
    assert.deepEqual(activationValues(first.entry), { key: ['Lena'] });
    const second = activationTemplate(g, built.state, override(2));
    assert.equal(second.uid, 2);
    assert.equal(second.entry, data.entries[2]);
    assert.deepEqual(activationValues(second.entry), { key: ['Other'], probability: 80 });
    // The fingerprint covers every source, not only the selected one.
    assert.equal(first.override.sourceFingerprint, second.override.sourceFingerprint);
    const plain = fixture(), pg = group(plain), pbuilt = summaryEvidence(pg);
    assert.ok(pbuilt.state, pbuilt.reason);
    assert.equal(activationTemplate(pg, pbuilt.state).uid, 2);
    assert.equal(activationTemplate(pg, pbuilt.state, override(1)).uid, 1);
    const withSummary = summaryFixture();
    withSummary.entries[6].position = 1;
    const sg = group(withSummary), sbuilt = summaryEvidence(sg);
    assert.ok(sbuilt.state, sbuilt.reason);
    const fromSummary = activationTemplate(sg, sbuilt.state, override(5));
    assert.equal(fromSummary.uid, 5);
    assert.equal(fromSummary.entry, withSummary.entries[5]);
    const fromRow = activationTemplate(sg, sbuilt.state, override(6));
    assert.equal(fromRow.uid, 6);
    assert.deepEqual(activationValues(fromRow.entry), { key: ['Lena'], position: 1 });
});

test('activationTemplate override rejects malformed metadata and unknown UIDs', () => {
    const data = fixture();
    data.entries[2].key = ['Other'];
    const g = group(data), built = summaryEvidence(g);
    assert.ok(built.state, built.reason);
    for (const bad of [
        { kind: 'activation-template', uid: 1, confirmed: false },
        { kind: 'activation-template', uid: 1, confirmed: 'yes' },
        { kind: 'activation-template', uid: 1 },
        { kind: 'other', uid: 1, confirmed: true },
        { kind: 'activation-template', uid: '1', confirmed: true },
        { kind: 'activation-template', uid: 1.5, confirmed: true },
        { kind: 'activation-template', confirmed: true },
        'activation-template',
        42,
        [1],
        true,
    ]) assert.throws(() => activationTemplate(g, built.state, bad), /Invalid activation template override/);
    // UID 0 is the profile, 3 is disabled, 4 belongs to another group, 999 does not exist.
    for (const uid of [0, 3, 4, 999])
        assert.throws(() => activationTemplate(g, built.state, override(uid)), /not a summary source/);
});

test('activationTemplate override still validates every source', () => {
    const unsupported = fixture();
    unsupported.entries[2].key = ['Other'];
    unsupported.entries[2].position = {};
    const ug = group(unsupported), ubuilt = summaryEvidence(ug);
    assert.ok(ubuilt.state, ubuilt.reason);
    assert.throws(() => activationTemplate(ug, ubuilt.state, override(1)), /Unsupported activation value/);
    const filtered = fixture();
    filtered.entries[2].key = ['Other'];
    filtered.entries[2].characterFilter = { isExclude: false, names: ['Lena'], tags: [] };
    const fg = group(filtered), fbuilt = summaryEvidence(fg);
    assert.ok(fbuilt.state, fbuilt.reason);
    assert.throws(() => activationTemplate(fg, fbuilt.state, override(1)), /Character-filtered/);
    const selfFiltered = fixture();
    selfFiltered.entries[1].characterFilter = { isExclude: true, names: [], tags: ['x'] };
    const sg = group(selfFiltered), sbuilt = summaryEvidence(sg);
    assert.ok(sbuilt.state, sbuilt.reason);
    assert.throws(() => activationTemplate(sg, sbuilt.state, override(1)), /Character-filtered/);
});

test('activationTemplate override rejects a stale sourceFingerprint', () => {
    const data = fixture();
    data.entries[2].key = ['Other'];
    const g = group(data), built = summaryEvidence(g);
    assert.ok(built.state, built.reason);
    const template = activationTemplate(g, built.state, override(1));
    const fingerprint = template.override.sourceFingerprint;
    // Unchanged sources revalidate against the carried fingerprint.
    assert.equal(activationTemplate(g, built.state, { ...template.override }).uid, 1);
    data.entries[2].probability = 80;
    const changed = group(data), rebuilt = summaryEvidence(changed);
    assert.ok(rebuilt.state, rebuilt.reason);
    assert.throws(() => activationTemplate(changed, rebuilt.state, { ...template.override }),
        /Summary activation template changed/);
    assert.throws(() => activationTemplate(changed, rebuilt.state,
        { kind: 'activation-template', uid: 1, confirmed: true, sourceFingerprint: 'stale' }),
    /Summary activation template changed/);
    // A fresh selection without a fingerprint recomputes and succeeds.
    const fresh = activationTemplate(changed, rebuilt.state, override(1));
    assert.equal(fresh.uid, 1);
    assert.notEqual(fresh.override.sourceFingerprint, fingerprint);
    // Non-activation edits do not change the activation source fingerprint.
    const commented = fixture();
    commented.entries[2].key = ['Other'];
    const cg = group(commented), cbuilt = summaryEvidence(cg);
    assert.ok(cbuilt.state, cbuilt.reason);
    const before = activationTemplate(cg, cbuilt.state, override(1));
    commented.entries[1].comment = 'Edited comment';
    const after = activationTemplate(group(commented), cbuilt.state, { ...before.override });
    assert.equal(after.override.sourceFingerprint, before.override.sourceFingerprint);
});

test('createSummaryBatch journals only sanitized override metadata', async () => {
    const data = fixture();
    data.entries[2].key = ['Other'];
    data.entries[2].probability = 80;
    const g = group(data), built = summaryEvidence(g);
    assert.ok(built.state, built.reason);
    const template = activationTemplate(g, built.state, override(1));
    const text = summaryContent(built.state);
    const batch = await createSummaryBatch({ book: 'Book' }, g, built.state, text, template);
    assert.deepEqual(batch.activationOverride, { kind: 'activation-template', uid: 1, confirmed: true });
    assert.deepEqual(Object.keys(batch.activationOverride).sort(), ['confirmed', 'kind', 'uid']);
    assert.equal(batch.templateUid, 1);
    assert.equal(batch.templateHash, await hash(activationValues(data.entries[1])));
    assert.equal(batch.kind, 'summary');
    assert.equal(batch.status, 'pending');
    assert.deepEqual(batch.items.map(item => item.uid), [1, 2]);
    assert.doesNotMatch(canonical(batch.activationOverride), /sourceFingerprint/);
    assert.doesNotMatch(JSON.stringify(batch), /sourceFingerprint/);
    assert.doesNotMatch(canonical(batch), /Lena|Other|Marcus|trust|probability|position|npc_update/);
    assert.deepEqual(JSON.parse(JSON.stringify(batch)).activationOverride, batch.activationOverride);
    await assert.rejects(createSummaryBatch({ book: 'Book' }, g, built.state, text,
        { ...template, uid: 2 }), /Summary activation template changed or conflicts/);
    await assert.rejects(createSummaryBatch({ book: 'Book' }, g, built.state, text,
        { ...template, entry: data.entries[2] }), /Summary activation template changed or conflicts/);
    await assert.rejects(createSummaryBatch({ book: 'Book' }, g, built.state, text,
        { ...template, override: override(2) }), /Summary activation template changed or conflicts/);
    await assert.rejects(createSummaryBatch({ book: 'Book' }, g, built.state, text,
        { ...template, override: { ...template.override, confirmed: false } }), /Invalid activation template override/);
});

test('createSummaryBatch revalidates the override against current sources', async () => {
    const data = fixture();
    data.entries[2].key = ['Other'];
    const g = group(data), built = summaryEvidence(g);
    assert.ok(built.state, built.reason);
    const template = activationTemplate(g, built.state, override(1));
    const text = summaryContent(built.state);
    data.entries[2].probability = 80;
    const changed = group(data), rebuilt = summaryEvidence(changed);
    assert.ok(rebuilt.state, rebuilt.reason);
    await assert.rejects(createSummaryBatch({ book: 'Book' }, changed, rebuilt.state, text, template),
        /Summary activation template changed/);
    const fresh = activationTemplate(changed, rebuilt.state, override(1));
    const batch = await createSummaryBatch({ book: 'Book' }, changed, rebuilt.state, text, fresh);
    assert.deepEqual(batch.activationOverride, { kind: 'activation-template', uid: 1, confirmed: true });
});

test('createSummaryBatch without an override keeps the exact existing batch shape', async () => {
    const data = fixture(), g = group(data), built = summaryEvidence(g);
    assert.ok(built.state, built.reason);
    const template = activationTemplate(g, built.state);
    const batch = await createSummaryBatch({ book: 'Book' }, g, built.state, summaryContent(built.state), template);
    assert.deepEqual(Object.keys(batch).sort(), ['book', 'contentHash', 'evidenceMark', 'id', 'items',
        'kind', 'status', 'summaryUid', 'templateHash', 'templateUid', 'time']);
    assert.equal('activationOverride' in batch, false);
    assert.equal(batch.templateUid, 2);
    assert.equal(batch.templateHash, await hash(activationValues(data.entries[2])));
    const conflicted = fixture();
    conflicted.entries[2].probability = 80;
    const cg = group(conflicted), cbuilt = summaryEvidence(cg);
    await assert.rejects(createSummaryBatch({ book: 'Book' }, cg, cbuilt.state, block(stamp(2)),
        { uid: 2, entry: conflicted.entries[2] }), /Conflicting activation settings/);
});

test('template selection and batch creation never mutate source entries', async () => {
    const data = fixture();
    data.entries[2].key = ['Other'];
    data.entries[2].probability = 80;
    const before = structuredClone(data.entries);
    const g = group(data), built = summaryEvidence(g);
    assert.ok(built.state, built.reason);
    const template = activationTemplate(g, built.state, override(1));
    await createSummaryBatch({ book: 'Book' }, g, built.state, summaryContent(built.state), template);
    activationConflictFields(g);
    activationSources(g);
    assert.deepEqual(data.entries, before);
});

test('applySummary with an override activates the selected template and never rewrites source activation', async () => {
    const data = fixture();
    data.entries[2].key = ['Other'];
    data.entries[2].probability = 80;
    const before = structuredClone(data.entries);
    const io = fakeIO(data);
    const g = group(data), built = summaryEvidence(g);
    assert.ok(built.state, built.reason);
    const template = activationTemplate(g, built.state, override(1));
    const text = summaryContent(built.state);
    const batch = await createSummaryBatch({ book: 'Book' }, g, built.state, text, template);
    const { uid } = await applySummary({ batch, name: 'Lena', state: built.state, content: text,
        template, data, io });
    assert.equal(batch.status, 'complete');
    assert.equal(io.stored.entries[uid].disable, false);
    assert.deepEqual(io.stored.entries[uid].key, ['Lena']);
    assert.equal(io.stored.entries[uid].probability, undefined);
    assert.equal(io.stored.entries[uid].comment, summaryComment('Lena'));
    assert.equal(io.stored.entries[1].disable, true);
    assert.equal(io.stored.entries[2].disable, true);
    assert.deepEqual({ ...io.stored.entries[1], disable: before[1].disable }, before[1]);
    assert.deepEqual({ ...io.stored.entries[2], disable: before[2].disable }, before[2]);
    assert.equal(io.stored.entries[2].probability, 80);
    const sourceWrites = io.calls.filter(call => call[0] === 'set' && call[1] !== uid);
    assert.ok(sourceWrites.length > 0);
    assert.ok(sourceWrites.every(call => call[2] === 'disable' && call[3] === 'true'));
    assert.deepEqual(data.entries, before);
});

test('applySummary override can template from the previous summary without rewriting it', async () => {
    const data = summaryFixture();
    data.entries[6].position = 1;
    const io = fakeIO(data);
    const g = group(data), built = summaryEvidence(g);
    assert.ok(built.state, built.reason);
    assert.throws(() => activationTemplate(g, built.state), /Conflicting activation settings/);
    const template = activationTemplate(g, built.state, override(5));
    const text = summaryContent(built.state);
    const batch = await createSummaryBatch({ book: 'Book' }, g, built.state, text, template);
    assert.deepEqual(batch.activationOverride, { kind: 'activation-template', uid: 5, confirmed: true });
    assert.deepEqual(batch.items.map(item => item.uid), [5, 6]);
    const { uid } = await applySummary({ batch, name: 'Lena', state: built.state, content: text,
        template, data, io });
    assert.equal(batch.status, 'complete');
    assert.deepEqual(io.stored.entries[uid].key, ['Lena']);
    assert.equal(io.stored.entries[uid].position, undefined);
    assert.equal(io.stored.entries[5].disable, true);
    assert.deepEqual(io.stored.entries[5].key, ['Lena']);
    assert.equal(io.stored.entries[5].position, undefined);
    assert.equal(io.stored.entries[6].disable, true);
    assert.equal(io.stored.entries[6].position, 1);
    const sourceWrites = io.calls.filter(call => call[0] === 'set' && call[1] !== uid);
    assert.ok(sourceWrites.length > 0);
    assert.ok(sourceWrites.every(call => call[2] === 'disable'));
});

test('applySummary rejects missing or mismatched override metadata', async () => {
    const setup = async () => {
        const data = fixture();
        data.entries[2].key = ['Other'];
        const io = fakeIO(data);
        const g = group(data), built = summaryEvidence(g);
        assert.ok(built.state, built.reason);
        const template = activationTemplate(g, built.state, override(1));
        const text = summaryContent(built.state);
        const batch = await createSummaryBatch({ book: 'Book' }, g, built.state, text, template);
        return { data, io, state: built.state, template, text, batch };
    };
    {
        const { data, io, state, template, text, batch } = await setup();
        delete batch.activationOverride;
        await assert.rejects(applySummary({ batch, name: 'Lena', state, content: text, template, data, io }),
            /Summary activation override changed/);
        assert.equal(batch.status, 'pending');
        assert.equal(io.calls.filter(call => call[0] === 'set').length, 0);
    }
    {
        const { data, io, state, template, text, batch } = await setup();
        const { override: omitted, ...bare } = template;
        await assert.rejects(applySummary({ batch, name: 'Lena', state, content: text,
            template: bare, data, io }), /Summary activation override changed/);
    }
    {
        const { data, io, state, template, text, batch } = await setup();
        batch.activationOverride = { kind: 'activation-template', uid: 2, confirmed: true };
        await assert.rejects(applySummary({ batch, name: 'Lena', state, content: text, template, data, io }),
            /Summary activation override changed/);
    }
    {
        const { data, io, state, template, text, batch } = await setup();
        batch.activationOverride = { kind: 'other', uid: 1, confirmed: true };
        await assert.rejects(applySummary({ batch, name: 'Lena', state, content: text, template, data, io }),
            /Summary activation override changed/);
    }
    {
        const { data, io, state, template, text, batch } = await setup();
        batch.activationOverride = { kind: 'activation-template', uid: 1, confirmed: false };
        await assert.rejects(applySummary({ batch, name: 'Lena', state, content: text, template, data, io }),
            /Summary activation override changed/);
    }
    {
        const { data, io, state, template, text, batch } = await setup();
        const tampered = { ...template, override: { ...template.override, confirmed: false } };
        await assert.rejects(applySummary({ batch, name: 'Lena', state, content: text,
            template: tampered, data, io }), /Summary activation override changed/);
    }
    {
        const { data, io, state, template, text, batch } = await setup();
        const tampered = { ...template, override: { ...template.override, uid: 2 } };
        await assert.rejects(applySummary({ batch, name: 'Lena', state, content: text,
            template: tampered, data, io }), /Summary activation override changed/);
    }
});

test('applySummary without an override is unchanged and accepts old-style batches', async () => {
    const data = fixture(), io = fakeIO(data);
    const g = group(data), built = summaryEvidence(g);
    assert.ok(built.state, built.reason);
    const template = activationTemplate(g, built.state);
    const text = summaryContent(built.state);
    const batch = await createSummaryBatch({ book: 'Book' }, g, built.state, text, template);
    assert.equal('activationOverride' in batch, false);
    const { uid } = await applySummary({ batch, name: 'Lena', state: built.state, content: text,
        template, data, io });
    assert.equal(batch.status, 'complete');
    assert.equal(io.stored.entries[uid].disable, false);
    assert.equal(io.stored.entries[1].disable, true);
    assert.equal(io.stored.entries[2].disable, true);
    // A template carrying an override is rejected for a batch that journals none.
    const other = await createSummaryBatch({ book: 'Book' }, g, built.state, text, template);
    await assert.rejects(applySummary({ batch: other, name: 'Lena', state: built.state, content: text,
        template: { ...template, override: override(2) }, data, io }), /Summary activation override changed/);
});
