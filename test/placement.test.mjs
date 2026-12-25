import test from 'node:test';
import assert from 'node:assert/strict';
import { canonical } from '../analysis.js';
import { migrateUpdateEntries, migrationPlan, normalizePlacement, updateEntryName } from '../placement.js';

const update = (uid, comment, extra = {}) => ({ uid, comment, content: '<npc_update name="Lena">Synthetic</npc_update>',
    disable: false, order: 100, depth: 4, key: ['Lena'], ...extra });
function fixture() {
    return { entries: {
        0: { uid: 0, comment: 'Character: Lena', content: '<npc name="Lena">Profile</npc>', order: 1, depth: 2 },
        1: update(1, 'Update for Lena'),
        2: update(2, 'Update Lena #2', { disable: true }),
        3: update(3, 'Update #3 for Lena'),
        4: update(4, 'Update Lena Summary'),
        5: update(5, 'Update notes', { order: 8, depth: 9 }),
    } };
}
function fakeIO(data) {
    const stored = structuredClone(data), calls = [];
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
            stored.entries[uid][field] = Number(value);
        },
        async verify(expected) {
            assert.equal(canonical(stored), canonical(expected));
            calls.push(['verify']);
        },
    };
}

test('placement validation accepts nonnegative integers and rejects ambiguous values', () => {
    assert.deepEqual(normalizePlacement({ order: 0, depth: 12 }), { order: 0, depth: 12 });
    assert.equal(normalizePlacement(null), null);
    for (const value of [{ order: -1, depth: 4 }, { order: 1.5, depth: 4 },
        { order: 100 }, { order: '100', depth: 4 }, []]) {
        assert.throws(() => normalizePlacement(value), /nonnegative integers|Invalid entry placement/);
    }
});

test('migration recognizes charSaver and summary comments without touching profiles or unrelated entries', () => {
    const data = fixture();
    assert.equal(updateEntryName(data.entries[0]), null);
    assert.equal(updateEntryName(data.entries[5]), null);
    const plan = migrationPlan(data, { order: 42, depth: 7 });
    assert.equal(plan.entryCount, 4);
    assert.equal(plan.changes.length, 8);
    assert.deepEqual([...new Set(plan.changes.map(change => change.uid))], [1, 2, 3, 4]);
});

test('migration verifies every field, includes disabled updates and is idempotent', async () => {
    const data = fixture(), io = fakeIO(data);
    const before = structuredClone(data);
    const result = await migrateUpdateEntries({ data, placement: { order: 42, depth: 7 }, io });
    assert.deepEqual(result, { entryCount: 4, changedEntries: 4, changedFields: 8 });
    for (const uid of [1, 2, 3, 4]) {
        assert.equal(io.stored.entries[uid].order, 42);
        assert.equal(io.stored.entries[uid].depth, 7);
        assert.equal(io.stored.entries[uid].content, before.entries[uid].content);
        assert.equal(io.stored.entries[uid].disable, before.entries[uid].disable);
        assert.deepEqual(io.stored.entries[uid].key, before.entries[uid].key);
    }
    assert.deepEqual(io.stored.entries[0], before.entries[0]);
    assert.deepEqual(io.stored.entries[5], before.entries[5]);
    assert.equal(io.calls.filter(call => call[0] === 'set').length, 8);
    assert.equal(io.calls.filter(call => call[0] === 'verify').length, 8);
    const second = fakeIO(io.stored);
    const repeated = await migrateUpdateEntries({ data: io.stored, placement: { order: 42, depth: 7 }, io: second });
    assert.deepEqual(repeated, { entryCount: 4, changedEntries: 0, changedFields: 0 });
    assert.equal(second.calls.length, 0);
});

test('migration fails before writes for nonnumeric fields or ambiguous UIDs', async () => {
    for (const mutate of [
        data => { delete data.entries[2].depth; },
        data => { data.entries[2].order = '100'; },
        data => { data.entries[2].uid = 99; },
    ]) {
        const data = fixture();
        mutate(data);
        const io = fakeIO(data);
        await assert.rejects(migrateUpdateEntries({ data, placement: { order: 42, depth: 7 }, io }));
        assert.equal(io.calls.length, 0);
        assert.equal(canonical(io.stored), canonical(data));
    }
});
