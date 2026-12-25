import test from 'node:test';
import assert from 'node:assert/strict';
import { canonical } from '../analysis.js';
import { describePlacement, migrateUpdateEntries, migrationPlan, normalizePlacement, updateEntryName } from '../placement.js';

const update = (uid, comment, extra = {}) => ({ uid, comment, content: '<npc_update name="Lena">Synthetic</npc_update>',
    disable: false, order: 100, depth: 4, position: 0, role: 0, outletName: '', key: ['Lena'], ...extra });
function fixture() {
    return { entries: {
        0: { uid: 0, comment: 'Character: Lena', content: '<npc name="Lena">Profile</npc>', order: 1, depth: 2, position: 0 },
        1: update(1, 'Update for Lena'),
        2: update(2, 'Update Lena #2', { disable: true }),
        3: update(3, 'Update #3 for Lena'),
        4: update(4, 'Update Lena Summary'),
        5: update(5, 'Update notes', { order: 8, depth: 9 }),
    } };
}
function fakeIO(data) {
    const stored = structuredClone(data), calls = [];
    const defaults = { order: 100, depth: 4, position: 0, role: 0, outletName: '' };
    return { stored, calls,
        async check(expected) {
            assert.equal(canonical(stored), canonical(expected));
            calls.push(['check']);
        },
        beforeDispatch() {}, guard() {},
        async set(uid, field, value, expected) {
            assert.equal(canonical(stored), canonical({ ...expected, entries: { ...expected.entries,
                [uid]: { ...expected.entries[uid], [field]: stored.entries[uid][field] } } }));
            calls.push(['set', uid, field, value]);
            const target = stored.entries[uid];
            if (!Object.hasOwn(target, field)) target[field] = defaults[field];
            const decoded = String(value).replace(/\\([{}|])/g, '$1');
            if (typeof target[field] === 'number') target[field] = Number(decoded);
            else target[field] = decoded;
        },
        async verify(expected) {
            assert.equal(canonical(stored), canonical(expected));
            calls.push(['verify']);
        },
    };
}
const atDepth = { order: 42, depth: 7, position: 4, role: 2 };

test('placement validation covers every position and position-dependent fields', () => {
    assert.deepEqual(normalizePlacement(atDepth), atDepth);
    assert.deepEqual(normalizePlacement({ order: 1, depth: 2, position: 1, role: 2, outletName: 'ignored' }),
        { order: 1, depth: 2, position: 1 });
    assert.deepEqual(normalizePlacement({ order: 1, depth: 2, position: 7, outletName: ' npc ' }),
        { order: 1, depth: 2, position: 7, outletName: 'npc' });
    assert.equal(normalizePlacement(null), null);
    assert.equal(describePlacement(atDepth), 'Order 42 · Depth 7 · At Depth · Role: Assistant');
    for (const value of [{ order: -1, depth: 4, position: 0 }, { order: 1.5, depth: 4, position: 0 },
        { order: 100, depth: 4 }, { order: 100, depth: 4, position: 8 },
        { order: 100, depth: 4, position: 4 }, { order: 100, depth: 4, position: 4, role: 3 },
        { order: 100, depth: 4, position: 7 }, { order: 100, depth: 4, position: 7, outletName: ' ' }, []]) {
        assert.throws(() => normalizePlacement(value), /integer|outlet name|Invalid entry placement/);
    }
});

test('migration recognizes charSaver and summary comments without touching profiles or unrelated entries', () => {
    const data = fixture();
    assert.equal(updateEntryName(data.entries[0]), null);
    assert.equal(updateEntryName(data.entries[5]), null);
    const plan = migrationPlan(data, atDepth);
    assert.equal(plan.entryCount, 4);
    assert.equal(plan.changes.length, 16);
    assert.deepEqual([...new Set(plan.changes.map(change => change.uid))], [1, 2, 3, 4]);
});

test('migration verifies every applicable field, includes disabled updates and is idempotent', async () => {
    const data = fixture(), io = fakeIO(data);
    const before = structuredClone(data), progress = [], verifiedAtProgress = [];
    const result = await migrateUpdateEntries({ data, placement: atDepth, io,
        onProgress: event => {
            progress.push(event);
            verifiedAtProgress.push(io.calls.filter(call => call[0] === 'verify').length);
        } });
    assert.deepEqual(result, { entryCount: 4, changedEntries: 4, changedFields: 16 });
    for (const uid of [1, 2, 3, 4]) {
        assert.equal(io.stored.entries[uid].order, 42);
        assert.equal(io.stored.entries[uid].depth, 7);
        assert.equal(io.stored.entries[uid].position, 4);
        assert.equal(io.stored.entries[uid].role, 2);
        assert.equal(io.stored.entries[uid].outletName, '');
        assert.equal(io.stored.entries[uid].content, before.entries[uid].content);
        assert.equal(io.stored.entries[uid].disable, before.entries[uid].disable);
        assert.deepEqual(io.stored.entries[uid].key, before.entries[uid].key);
    }
    assert.deepEqual(io.stored.entries[0], before.entries[0]);
    assert.deepEqual(io.stored.entries[5], before.entries[5]);
    assert.equal(io.calls.filter(call => call[0] === 'set').length, 16);
    assert.equal(io.calls.filter(call => call[0] === 'verify').length, 16);
    assert.deepEqual(progress.map(event => event.completed), Array.from({ length: 16 }, (_, index) => index + 1));
    assert.deepEqual(verifiedAtProgress, Array.from({ length: 16 }, (_, index) => index + 1));
    assert.ok(progress.every(event => event.total === 16));
    const second = fakeIO(io.stored);
    const repeated = await migrateUpdateEntries({ data: io.stored, placement: atDepth, io: second });
    assert.deepEqual(repeated, { entryCount: 4, changedEntries: 0, changedFields: 0 });
    assert.equal(second.calls.length, 0);
});

test('Outlet migration writes its name and leaves irrelevant role settings unchanged', async () => {
    const data = { entries: { 1: update(1, 'Update for Lena', { position: 1, role: 1, outletName: 'old' }) } };
    const io = fakeIO(data);
    const result = await migrateUpdateEntries({ data, placement: { order: 42, depth: 7, position: 7, outletName: ' npc ' }, io });
    assert.deepEqual(result, { entryCount: 1, changedEntries: 1, changedFields: 4 });
    assert.equal(io.stored.entries[1].position, 7);
    assert.equal(io.stored.entries[1].outletName, 'npc');
    assert.equal(io.stored.entries[1].role, 1);
});

test('Outlet migration preserves literal backslashes through host decoding', async () => {
    const outletName = String.raw`npc\{one}\|{two}`;
    const data = { entries: { 1: update(1, 'Update for Lena') } };
    const io = fakeIO(data);
    const result = await migrateUpdateEntries({ data,
        placement: { order: 42, depth: 7, position: 7, outletName }, io });
    assert.deepEqual(result, { entryCount: 1, changedEntries: 1, changedFields: 4 });
    assert.equal(io.stored.entries[1].outletName, outletName);
    assert.equal(io.calls.find(call => call[0] === 'set' && call[2] === 'outletName')[3],
        String.raw`npc\\{one}\\|{two}`);
});

test('non-depth and non-Outlet migration does not require irrelevant fields', () => {
    const data = fixture();
    delete data.entries[1].role;
    delete data.entries[1].outletName;
    const plan = migrationPlan(data, { order: 42, depth: 7, position: 1 });
    assert.equal(plan.changes.length, 12);
    assert.ok(plan.changes.every(change => !['role', 'outletName'].includes(change.field)));
});

test('missing numeric fields use host defaults and can be migrated', async () => {
    const data = { entries: { 1: update(1, 'Update for Lena') } };
    for (const field of ['order', 'depth', 'position', 'role']) delete data.entries[1][field];
    const io = fakeIO(data);
    const result = await migrateUpdateEntries({ data, placement: atDepth, io });
    assert.deepEqual(result, { entryCount: 1, changedEntries: 1, changedFields: 4 });
    assert.equal(io.stored.entries[1].order, 42);
    assert.equal(io.stored.entries[1].depth, 7);
    assert.equal(io.stored.entries[1].position, 4);
    assert.equal(io.stored.entries[1].role, 2);
});

test('null System roles stay untouched while missing roles are initialized', async () => {
    const data = { entries: {
        1: update(1, 'Update for Lena', { role: null }),
        2: update(2, 'Update Lena #2'),
    } };
    delete data.entries[2].role;
    const io = fakeIO(data);
    const result = await migrateUpdateEntries({ data,
        placement: { order: 100, depth: 4, position: 4, role: 0 }, io });
    assert.deepEqual(result, { entryCount: 2, changedEntries: 2, changedFields: 3 });
    assert.equal(io.stored.entries[1].role, null);
    assert.equal(io.stored.entries[2].role, 0);
    assert.equal(io.calls.filter(call => call[0] === 'set' && call[2] === 'role').length, 1);
    assert.equal(io.calls.some(call => call[0] === 'set' && call[1] === 1 && call[2] === 'role'), false);
});

test('migration fails before writes for invalid field types or ambiguous UIDs', async () => {
    for (const mutate of [
        data => { data.entries[2].order = '100'; },
        data => { data.entries[2].order = undefined; },
        data => { data.entries[2].role = '0'; },
        data => { data.entries[2].role = null; },
        data => { data.entries[2].uid = 99; },
    ]) {
        const data = fixture();
        mutate(data);
        const io = fakeIO(data);
        await assert.rejects(migrateUpdateEntries({ data, placement: atDepth, io }));
        assert.equal(io.calls.length, 0);
        assert.equal(canonical(io.stored), canonical(data));
    }
});
