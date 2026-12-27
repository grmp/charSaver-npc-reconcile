import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, summaryComment } from '../analysis.js';
import { exactTokenizer } from '../host.js';
import { confirmManualReview, optimizationRows, assessOptimizations, applyOptimizations, savings } from '../optimize.js';
import { restorableSummary, undoSummary, unresolvedSummaryBatches } from '../summary-workflow.js';
import { renderOptimizations } from '../review.js';
import { generationMessages, validationMessages, optimizeDraft } from '../summary.js';

const block = (name, minute = 1) => '<npc_update name="' + name + '" timestamp="2025-01-01T10:0' + minute + '">\n'
    + '- Goals= Find shelter. Find shelter.\n- Relationships=\n  - Kai= trust=low\n</npc_update>';
const summary = (uid, name) => ({ uid, disable: false, key: ['Z', 'B', 'Z'], role: 1,
    comment: summaryComment(name), content: block(name) });
const fixture = () => ({ entries: {
    1: summary(1, 'Mira'), 2: summary(2, 'Theo'),
    3: { ...summary(3, 'Mira'), disable: true },
    4: { ...summary(4, 'Mira'), comment: 'Update Mira', content: block('Mira', 2) },
    5: { uid: 5, disable: false, comment: 'Cast', content: '<npc name="Mira">Profile</npc>' },
} });
const noop = () => {};
const limit = 10000;
const counter = { check: noop, count: text => text.includes('shelter. Find') ? 1000 : 850 };
async function assess(data, options = {}) {
    const rows = optimizationRows(analyze(data, 0), limit);
    const calls = [];
    const result = await assessOptimizations(rows, options.counter || counter, {}, new AbortController().signal,
        noop, noop, async (_, messages) => {
            const { state, task } = JSON.parse(messages[1].content);
            calls.push({ state, task });
            if (options.timeout) throw Error('Timed out');
            if (task === 'validate_summary' && options.validationError) throw options.validationError;
            if (task === 'validate_summary') return JSON.stringify(options.validation || { valid: true, issues: [] });
            const draft = { content: state.previousSummary.content.replace(' Find shelter.', ''),
                warnings: [], coverage: [{ id: state.coverageIds[0], disposition: 'preserved', reason: '' }] };
            options.edit?.(draft);
            return JSON.stringify(draft);
        });
    return { result, calls };
}

test('optimization prompts prioritize aggressive deduplication and compression', () => {
    const row = optimizationRows(analyze(fixture(), 0), limit).find(item => item.state);
    assert.ok(row);
    const prompts = [generationMessages(row.state), validationMessages(row.state, { warnings: [] })]
        .map(messages => messages[0].content);
    assert.match(prompts[0], /Aggressively deduplicate across lines and sections/);
    assert.match(prompts[0], /empty outline/);
    assert.match(prompts[0], /Merge repeated labels/);
    assert.doesNotMatch(prompts[0], /compress every line|soft guide/);
    assert.match(prompts[1], /Reject a near-copy/);
    assert.match(prompts[1], /Incidental location/);
    assert.match(prompts[0], /extract lasting effects and pending obligations from every scene/);
    assert.match(prompts[0], /past exception from a current rule/);
    assert.match(prompts[1], /Omission of disposable narrative alone is never a defect/);
    assert.match(prompts[1], /allowing consolidation and relocation/);
    assert.match(prompts[1], /turning point, deadline and condition/);
    assert.match(prompts[1], /Reject missing changes, lost causes, weakened terms, invented closure/);
    assert.match(prompts[1], /Accept omission of irrelevant episodic or third-party detail/);
    assert.match(prompts[1], /Flag scene recaps/);
    assert.match(prompts[1], /concrete incorrect portrayal or decision/);
    assert.match(prompts[1], /each proposed claim against the original/);
    for (const prompt of prompts) {
        assert.doesNotMatch(prompt, /tieGroups|approvedRawOverrides|state.winners|out_of_scope|Use superseded/);
        assert.match(prompt, /Preserve character development and relationship turning points/);
        assert.match(prompt, /Preserve all open commitments/);
        assert.match(prompt, /exact terms, timing, conditions, exceptions/);
        assert.match(prompt, /Omit scene chronology/);
        assert.match(prompt, /third-party biographies/);
        assert.match(prompt, /exactly the same set of section labels/);
        assert.match(prompt, /Never sacrifice these to meet a length target/);
        assert.doesNotMatch(prompt, /every original claim survives|union of their details|keep the full incident/i);
    }
});

test('both Optimize writers and the validator distinguish protected changes and terms from illustrative evidence', () => {
    const { state } = optimizationRows(analyze(fixture(), 0), limit).find(item => item.state);
    const short = generationMessages(state)[0].content;
    state.previousSummary.content = state.previousSummary.content.replace('Find shelter.', 'Walk past the gate. '.repeat(300));
    const [writer, packet] = generationMessages(state);
    assert.equal(JSON.parse(packet.content).task, 'extract_memory');
    const validator = validationMessages(state, { warnings: [] })[0].content;
    for (const prompt of [short, writer.content, validator]) {
        assert.match(prompt, /prior stance, decisive cause, changed stance/);
        assert.match(prompt, /lasting guilt, softened defenses/);
        assert.match(prompt, /who knows a consequential secret/);
        assert.match(prompt, /third-party finances and biographies by default/);
        assert.match(prompt, /exact conditional loan terms/);
        assert.match(prompt, /Omit the fleet inventory/);
    }
    assert.match(validator, /accept the absence of shipyard names/);
    assert.match(validator, /makes the conditional promise unconditional/);
    assert.match(validator, /Do not mix disposable evidence into a valid correction/);
    assert.match(validator, /Report unresolved material uncertainty/);
});

test('long Optimize sources get a soft writing goal without biasing validation', () => {
    const { state } = optimizationRows(analyze(fixture(), 0), limit).find(item => item.state);
    state.previousSummary.content = state.previousSummary.content.replace('Find shelter.', 'Walk past the gate. '.repeat(200));
    const words = state.previousSummary.content.trim().split(/\s+/u).length;
    const prompt = generationMessages(state)[0].content;
    assert.ok(prompt.includes('roughly ' + Math.round(words * 0.4) + ' words'));
    assert.match(prompt, /Exceed it whenever necessary/);
    assert.doesNotMatch(prompt, /Walk past the gate/);
    assert.doesNotMatch(validationMessages(state, {})[0].content, /soft guide|source words/);
});

test('Optimize groups repeated labels and guides long fields without duplicating evidence or steering validation', () => {
    const { state } = optimizationRows(analyze(fixture(), 0), limit).find(item => item.state);
    state.previousSummary.content = state.previousSummary.content
        .replace('Find shelter. Find shelter.', 'Find shelter.\n- Goals= ' + 'Survey the ridge. '.repeat(100))
        .replace('trust=low', 'trust=low; conflict=' + 'Disputed the route. '.repeat(45));
    const [system, user] = generationMessages(state);
    const packet = JSON.parse(user.content);
    assert.deepEqual(packet.state, state);
    assert.deepEqual(packet.writingPlan.sections, [{ label: 'Goals', suggestedWords: 100 }]);
    assert.deepEqual(packet.writingPlan.relationships, [{ counterpart: 'Kai', properties: [
        { property: 'trust' }, { property: 'conflict', suggestedWords: 30 },
    ] }]);
    assert.doesNotMatch(JSON.stringify(packet.writingPlan), /ridge|route/);
    assert.match(system.content, /Keep already concise fields verbatim/);
    const validation = validationMessages(state, {});
    assert.doesNotMatch(validation[1].content, /writingPlan|suggestedWords/);
    assert.match(validation[0].content, /Reject lost exclusivity/);
});

test('long Optimize groups evidence, binds values by ID and rejects unsafe reconstruction', async () => {
    const { state } = optimizationRows(analyze(fixture(), 0), limit).find(item => item.state);
    state.previousSummary.content = state.previousSummary.content
        .replace('Find shelter. Find shelter.', 'Find shelter.\n- Goals= ' + 'Survey the ridge. '.repeat(400))
        .replace('trust=low', 'trust=low; conflict=' + 'Disputed the route. '.repeat(45)
            + '; commitment=' + 'Return the boat only if insured. '.repeat(12).trim());
    const input = JSON.parse(generationMessages(state)[1].content);
    assert.deepEqual(input.requestedIds, ['F0', 'F2']);
    assert.equal(input.fields[0].evidence.length, 2);
    assert.equal(input.fields.at(-1).id, undefined);
    const run = (values, warnings = []) => optimizeDraft(state, {}, null, async () => JSON.stringify({ values, warnings }));
    const pairs = [['F2', 'route disputed'], ['F0', 'Find shelter and survey the ridge.']];
    const draft = await run(pairs);
    assert.match(draft.content, /- Goals= Find shelter and survey the ridge\.\n- Relationships=\n  - Kai= trust=low; conflict=route disputed/);
    assert.equal(draft.coverage[0].disposition, 'preserved');
    assert.ok(draft.content.includes('commitment=' + input.fields.at(-1).evidence[0]));
    assert.match((await run([['F2', 'disputed route; still open'], pairs[1]])).content, /disputed route, still open/);
    await assert.rejects(run(pairs.slice(1)), /missing IDs F2/);
    assert.ok(draft.content.length < state.previousSummary.content.length / 2);
    for (const values of [pairs.slice(1), [...pairs, pairs[0]], [...pairs, ['F1', 'high']],
        [['F2', 'quiet; trust=high'], pairs[1]], [pairs[0], ['F0', 'safe\n- Goals= extra']]])
        await assert.rejects(run(values), /Invalid optimization fields/);
    await assert.rejects(run(pairs, ['uncertain']), /uncertainty/);
    assert.deepEqual(JSON.parse(validationMessages(state, draft)[1].content).state, state);
});

test('exact ID counting refuses estimates, failed round trips and tokenizer changes', () => {
    const api = { ENCODE_TOKENIZERS: [3], tokenizers: { LLAMA: 3, NONE: 0 },
        getFriendlyTokenizerName: () => ({ tokenizerId: 3, tokenizerKey: 'llama', tokenizerName: 'Llama' }),
        getTextTokens: () => [2, 1], decodeTextTokens: () => ({ text: 'sample' }) };
    const exact = exactTokenizer(api);
    assert.equal(exact.count('sample'), 2);
    assert.throws(() => exact.count('changed'));
    api.getTextTokens = () => [];
    assert.throws(() => exact.count('sample'));
    api.getFriendlyTokenizerName = () => ({ tokenizerId: 0, tokenizerKey: 'none', tokenizerName: 'Estimate' });
    assert.throws(() => exact.check());
    assert.throws(() => exactTokenizer(api));
    assert.equal(savings(1000, 850).preselected, true);
    assert.equal(savings(1000, 851).preselected, false);
    assert.equal(savings(100000, 85001).preselected, false);
    assert.throws(() => savings(0, 0));
});

test('each active summary alone is sent, including one without updates, with independent validation at any savings', async () => {
    const { result, calls } = await assess(fixture());
    assert.deepEqual(result.map(r => r.uid), [1, 2]);
    assert.ok(result.every(row => row.validated));
    assert.equal(calls.length, 4);
    for (const { state } of calls) {
        assert.deepEqual(state.updates, []);
        assert.equal(state.previousSummary.content, block(state.npc));
        assert.deepEqual(state.coverageIds, ['summary:' + state.previousSummary.uid]);
    }
    const below = await assess(fixture(), { counter: { ...counter, count: () => 100 } });
    assert.equal(below.calls.length, 4);
    assert.ok(below.result.every(row => row.validated && !row.preselected));
});

test('ambiguous and malformed summaries stay visible and blocked', async () => {
    const data = fixture();
    data.entries[6] = summary(6, 'Mira');
    let run = await assess(data);
    assert.equal(run.result.filter(r => r.name === 'Mira' && r.reason).length, 2);
    data.entries[6].content = 'malformed';
    run = await assess(data);
    assert.equal(run.calls.length, 0);
    assert.equal(run.result.length, 3);
});

test('no repair, warning bypass, unsupported coverage, section or property loss', async () => {
    for (const edit of [
        draft => draft.warnings.push(draft.coverage[0].id + ' uncertain'),
        draft => draft.coverage.pop(),
        draft => Object.assign(draft.coverage[0], { disposition: 'out_of_scope', reason: 'Scene only' }),
        draft => Object.assign(draft.coverage[0], { disposition: 'superseded', reason: 'shorter' }),
        draft => draft.content = draft.content.replace('Goals', 'History'),
        draft => draft.content = draft.content.replace('trust', 'role'),
        draft => draft.content = draft.content.replace('10:01', '10:02'),
    ]) {
        const { result, calls } = await assess(fixture(), { edit });
        assert.ok(result.every(r => r.reason && !r.validated));
        assert.equal(calls.length, 2);
    }
    for (const options of [{ timeout: true }, { validation: { valid: false, issues: ['Lost condition'] } },
        { validation: { valid: true, issues: ['Unsupported claim'] } }]) {
        assert.ok((await assess(fixture(), options)).result.every(r => r.reason && !r.validated));
    }
});

function setup(data, selected) {
    const stored = structuredClone(data);
    const io = { guard: noop, persist: noop, check: expected => assert.deepEqual(expected, stored),
        verify: expected => assert.deepEqual(expected, stored),
        async create(before, allocated) {
            const uid = Object.keys(stored.entries).length + 1;
            await allocated(uid);
            stored.entries[uid] = { uid, disable: false, comment: '', content: '', key: [], role: 0 };
            return { uid, data: structuredClone(stored) };
        },
        async set(uid, field, value) {
            stored.entries[uid][field] = ['key','role','disable'].includes(field) ? JSON.parse(value) : value;
        } };
    const args = { selected, scope: { book: 'Synthetic' }, data, log: { history: [] }, counter, limit,
        writer: () => io, guard: noop };
    return { args, stored, io };
}

test('two verified copies preserve keys, placement, updates, profiles and allow independent undo', async () => {
    const data = fixture(), { result } = await assess(data);
    const { args, stored, io } = setup(data, result);
    await applyOptimizations(args);
    assert.equal(args.log.history.length, 2);
    for (const uid of [3, 4, 5]) assert.deepEqual(stored.entries[uid], data.entries[uid]);
    for (const uid of [1, 2]) {
        assert.equal(stored.entries[uid].disable, true);
        assert.deepEqual(stored.entries[uid + 5], { ...data.entries[uid], uid: uid + 5, content: result[uid - 1].content });
    }
    const batch = args.log.history[0], items = await restorableSummary(batch, stored, args.log.history);
    await undoSummary({ batch, items, data: stored, io });
    assert.equal(stored.entries[1].disable, false);
    assert.equal(stored.entries[6].disable, true);
    assert.equal(stored.entries[7].disable, false);
});

test('changed or forged selection fails before allocating the first replacement', async () => {
    const data = fixture(), { result } = await assess(data);
    const { args } = setup(data, result);
    await assert.rejects(applyOptimizations({ ...args, selected: [{ ...result[0] }] }), /Unverified/);
    data.entries[2].key.reverse();
    data.entries[2].role = 2;
    await assert.rejects(applyOptimizations(args), /changed/);
    assert.equal(args.log.history.length, 0);
});

test('interruption leaves the original active, blocks later UIDs and requires History', async () => {
    const data = fixture(), { result } = await assess(data);
    const { args, stored, io } = setup(data, result);
    const set = io.set;
    io.set = async (uid, field, value) => {
        if (field === 'disable' && value === 'false') throw Error('Interrupted');
        await set(uid, field, value);
    };
    await assert.rejects(applyOptimizations(args), /Interrupted/);
    assert.equal(stored.entries[1].disable, false);
    assert.equal(stored.entries[6].disable, true);
    assert.equal(stored.entries[7], undefined);
    assert.equal(unresolvedSummaryBatches(args.log.history, 'Synthetic', stored).length, 1);
});

test('only selected verified UIDs are submitted and totals follow selection', async () => {
    const nodes = [], createElement = tag => {
        const node = { tag, append: noop };
        nodes.push(node);
        return node;
    };
    globalThis.document = { createElement };
    const { result } = await assess(fixture());
    const label = {};
    let choice;
    renderOptimizations({ main: createElement('main'), footer: createElement('footer'), label, writable: true,
        rows: [...result, { uid: 9, reason: 'Blocked' }], tokenizer: 'Synthetic', choose: value => choice = value });
    const boxes = nodes.filter(node => node.tag === 'input');
    assert.equal(boxes[2].disabled, true);
    boxes[0].checked = false;
    boxes[0].onchange();
    assert.match(label.textContent, /1 selected · 150 tokens/);
    nodes.find(node => node.textContent === 'Apply selected').onclick();
    assert.deepEqual(choice.selected, [result[1]]);
    delete globalThis.document;
});

test('stop between replacements keeps the first verified operation and does not allocate the second', async () => {
    const data = fixture(), { result } = await assess(data);
    const { args, stored } = setup(data, result);
    args.guard = () => {
        if (args.log.history[0]?.status === 'complete') throw Error('Stop');
    };
    await assert.rejects(applyOptimizations(args), /Stop/);
    assert.deepEqual(args.log.history.map(b => b.status), ['complete']);
    assert.equal(stored.entries[6].disable, false);
    assert.deepEqual(stored.entries[2], data.entries[2]);
    assert.equal(stored.entries[7], undefined);
});

test('host mismatch or changed counts invalidate the entire approval before writing', async () => {
    const data = fixture(), { result } = await assess(data);
    const { args, stored } = setup(data, result);
    stored.entries[4].content = block('Mira', 3);
    await assert.rejects(applyOptimizations(args));
    assert.equal(args.log.history.length, 0);
    const changing = { ...counter };
    const run = await assess(data, { counter: changing });
    const retry = setup(data, run.result);
    changing.count = () => 1;
    await assert.rejects(applyOptimizations({ ...retry.args, counter: changing }), /counts changed/);
    assert.equal(retry.args.log.history.length, 0);
});

test('unsupported activation templates never reach the model', async () => {
    const data = fixture();
    data.entries[1].characterFilter = { names: ['Mira'] };
    data.entries[2].key = [null];
    const { result, calls } = await assess(data);
    assert.equal(calls.length, 0);
    assert.ok(result.every(row => row.reason));
});

test('loss of coordination between generation and validation stops the entire assessment', async () => {
    const rows = optimizationRows(analyze(fixture(), 0), limit);
    let checks = 0, requests = 0;
    await assert.rejects(assessOptimizations(rows, counter, {}, new AbortController().signal, () => {
        if (++checks === 2) throw Error('Host changed');
    }, noop, async () => {
        requests++;
        return JSON.stringify({ content: rows[0].original.replace(' Find shelter.', ''), warnings: [],
            coverage: [{ id: 'summary:1', disposition: 'preserved', reason: '' }] });
    }), /Host changed/);
    assert.equal(requests, 1);
});

test('manual selection applies validated drafts below 15%, at equal cost and at higher cost', async t => {
    const nodes = [];
    const createElement = tag => {
        const node = { tag, append: noop };
        nodes.push(node);
        return node;
    };
    globalThis.document = { createElement };
    t.after(() => { delete globalThis.document; });
    for (const after of [851, 1000, 1050]) {
        nodes.length = 0;
        const data = fixture(), label = {};
        const meter = { check: noop, count: text => text.includes('shelter. Find') ? 1000 : after };
        const { result } = await assess(data, { counter: meter });
        let choice;
        renderOptimizations({ main: createElement('main'), footer: createElement('footer'), label, writable: true,
            rows: result, tokenizer: 'Synthetic', choose: value => choice = value });
        const box = nodes.find(node => node.tag === 'input');
        const apply = nodes.find(node => node.textContent === 'Apply selected');
        assert.equal(box.checked, false);
        assert.equal(box.disabled, false);
        assert.equal(apply.disabled, true);
        box.checked = true;
        box.onchange();
        assert.equal(apply.disabled, false);
        if (after > 1000) assert.match(label.textContent, /50 extra tokens/);
        apply.onclick();
        const { args, stored } = setup(data, choice.selected);
        await applyOptimizations({ ...args, counter: meter });
        assert.equal(stored.entries[1].disable, true);
        assert.equal(stored.entries[6].content, result[0].content);
        assert.deepEqual(stored.entries[2], data.entries[2]);
    }
});

test('manual review binds the exact failed draft and keeps local safeguards mandatory', async () => {
    const data = fixture();
    const { result } = await assess(data, { validationError: Error('Summary request timed out') });
    const [item, other] = result;
    assert.match(item.reason, /unavailable.*timed out/);
    const { args, stored } = setup(data, [item]);
    await assert.rejects(applyOptimizations(args), /Unverified/);
    assert.throws(() => confirmManualReview({ ...item }, () => true));
    assert.equal(confirmManualReview(item, () => false), false);
    await assert.rejects(applyOptimizations(args), /Unverified/);
    assert.equal(confirmManualReview(item, () => true), true);
    await assert.rejects(applyOptimizations({ ...args, selected: [item, other] }), /Unverified/);
    assert.equal(args.log.history.length, 0);
    await applyOptimizations(args);
    assert.equal(stored.entries[1].disable, true);
    assert.equal(stored.entries[2].disable, false);
    const blocked = await assess(data, { edit: draft => draft.coverage.pop() });
    assert.throws(() => confirmManualReview(blocked.result[0], () => true));
});

test('missing validator diagnostics and malformed responses have distinct explanations', async () => {
    const rejected = await assess(fixture(), { validation: { valid: false, issues: [] } });
    assert.match(rejected.result[0].reason, /without giving a reason/);
    const malformed = await assess(fixture(), { validation: { valid: true } });
    assert.match(malformed.result[0].reason, /unavailable.*invalid structure/);
});
