import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, summaryComment } from '../analysis.js';
import { exactTokenizer, invalidateEdited } from '../host.js';
import { confirmManualReview, optimizationRows, assessOptimizations, applyOptimizations, savings } from '../optimize.js';
import { inspectSummaryBatch, resolveSummaryBatch, restorableSummary, undoSummary, unresolvedSummaryBatches } from '../summary-workflow.js';
import { renderOptimizations } from '../review.js';
import { generationMessages, validationMessages, optimizeDraft, validateOptimization,
    validateSummaryContent } from '../summary.js';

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
function validationResponse(messages, options = {}) {
    const input = JSON.parse(messages[1].content);
    const issues = (options.issues || []).map(issue => typeof issue === 'string' ? {
        id: 'draft', kind: 'unsupported_addition', meaning: issue,
        impact: 'Synthetic character impact', correction: 'Synthetic correction',
    } : issue);
    return { valid: options.valid ?? issues.length === 0, issues,
        review: options.review || (input.reviewPlan || []).map(field => ({
            id: field.id, class: 'character', status: 'preserved',
        })) };
}
async function assess(data, options = {}) {
    const rows = optimizationRows(analyze(data, 0), limit);
    const calls = [];
    const result = await assessOptimizations(rows, options.counter || counter, {}, new AbortController().signal,
        noop, noop, async (_, messages) => {
            const { state, task } = JSON.parse(messages[1].content);
            calls.push({ state, task });
            if (options.timeout) throw Error('Timed out');
            if (task === 'validate_summary' && options.validationError) throw options.validationError;
            if (task === 'validate_summary') {
                if (options.validation && !Array.isArray(options.validation.issues))
                    return JSON.stringify(options.validation);
                return JSON.stringify(validationResponse(messages, options.validation));
            }
            const draft = { content: state.previousSummary.content.replace(' Find shelter.', ''),
                warnings: [], coverage: [{ id: state.coverageIds[0], disposition: 'preserved', reason: '' }] };
            options.edit?.(draft);
            return JSON.stringify(draft);
        });
    return { result, calls };
}

test('optimization prompts use a shared character-state contract instead of source archiving', () => {
    const row = optimizationRows(analyze(fixture(), 0), limit).find(item => item.state);
    assert.ok(row);
    const prompts = [generationMessages(row.state), validationMessages(row.state, { warnings: [] })]
        .map(messages => messages[0].content);
    assert.match(prompts[0], /current character state/);
    assert.match(prompts[0], /First classify each source passage as character, episode, mixed or uncertain/);
    assert.match(prompts[0], /Do not create History or another archive section/);
    assert.match(prompts[1], /Perform phase 1 before phase 2/);
    assert.match(prompts[1], /In phase 2 compare the protected character meaning/);
    assert.match(prompts[1], /retained_episode/);
    for (const prompt of prompts) {
        assert.match(prompt, /lasting fact relevant to future characterization/);
        assert.match(prompt, /VectFox/);
        assert.match(prompt, /single action or reaction|one isolated action/);
        assert.doesNotMatch(prompt, /Preserve all open commitments|preserve every distinct fact|every original claim survives/i);
        assert.doesNotMatch(prompt, /tieGroups|approvedRawOverrides|state.winners|out_of_scope|Use superseded/);
    }
});

test('both Optimize writers and the validator require relevance classification before fidelity review', () => {
    const { state } = optimizationRows(analyze(fixture(), 0), limit).find(item => item.state);
    const short = generationMessages(state)[0].content;
    state.previousSummary.content = state.previousSummary.content.replace('Find shelter.', 'Walk past the gate. '.repeat(300));
    const [writer, packet] = generationMessages(state);
    const grouped = JSON.parse(packet.content);
    assert.equal(grouped.task, 'extract_memory');
    assert.ok(grouped.fields.every(field => Array.isArray(field.evidence)));
    assert.match(writer.content, /fields\[\]\.evidence/);
    assert.doesNotMatch(writer.content, /state\.previousSummary/);
    assert.match(short, /state\.previousSummary\.content/);
    const validation = validationMessages(state, { warnings: [] });
    const validator = validation[0].content;
    const input = JSON.parse(validation[1].content);
    assert.match(validator, /state\.previousSummary\.content/);
    assert.ok(input.reviewPlan.length > 0);
    assert.equal(input.reviewPlan[0].id, 'F0');
    for (const prompt of [short, writer.content, validator]) {
        assert.match(prompt, /generalized lasting facts|generalized lasting fact/);
        assert.match(prompt, /VectFox/);
        assert.match(prompt, /single action or reaction|one isolated action/);
    }
    assert.match(validator, /review contains exactly one object for every reviewPlan id/);
    assert.match(validator, /issues contains objects, never strings/);
    assert.match(validator, /concrete incorrect portrayal or decision/);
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
    assert.match(validation[0].content, /Check the proposal in both directions/);
});

test('long Optimize groups evidence, binds every field by ID and supports explicit episode omission', async () => {
    const { state } = optimizationRows(analyze(fixture(), 0), limit).find(item => item.state);
    state.previousSummary.content = state.previousSummary.content
        .replace('Find shelter. Find shelter.', 'Find shelter.\n- Goals= ' + 'Survey the ridge. '.repeat(400))
        .replace('trust=low', 'trust=low; conflict=' + 'Disputed the route. '.repeat(45)
            + '; commitment=' + 'Return the boat only if insured. '.repeat(12).trim());
    const input = JSON.parse(generationMessages(state)[1].content);
    assert.deepEqual(input.requestedIds, ['F0', 'F1', 'F2', 'F3']);
    assert.equal(input.fields[0].evidence.length, 2);
    assert.equal(input.fields.at(-1).id, 'F3');
    const run = (values, warnings = []) => optimizeDraft(state, {}, null, async () => JSON.stringify({ values, warnings }));
    const pairs = [['F0', 'Find shelter and survey the ridge.'], ['F1', 'low'], ['F2', 'route disputed'],
        ['F3', input.fields.at(-1).evidence[0]]];
    const draft = await run(pairs);
    assert.match(draft.content, /- Goals= Find shelter and survey the ridge\.\n- Relationships=\n  - Kai= trust=low; conflict=route disputed/);
    assert.equal(draft.coverage[0].disposition, 'preserved');
    assert.ok(draft.content.includes('commitment=' + input.fields.at(-1).evidence[0]));
    assert.match((await run(pairs.map(pair => pair[0] === 'F2' ? ['F2', 'disputed route; still open'] : pair))).content,
        /disputed route, still open/);
    await assert.rejects(run(pairs.slice(1)), /missing IDs F0/);
    assert.ok(draft.content.length < state.previousSummary.content.length / 2);
    const omitted = await run(pairs.map(pair => pair[0] === 'F2' ? [pair[0], null] : pair));
    assert.doesNotMatch(omitted.content, /conflict=/);
    assert.match(omitted.content, /commitment=/);
    for (const values of [pairs.slice(1), [...pairs, pairs[0]], [...pairs, ['F1', 'high']],
        pairs.map(pair => pair[0] === 'F2' ? ['F2', 'quiet; trust=high'] : pair),
        pairs.map(pair => pair[0] === 'F1' ? [pair[0], ''] : pair),
        [pairs[0], ['F0', 'safe\n- Goals= extra'], ...pairs.slice(1)]])
        await assert.rejects(run(values), /Invalid optimization fields/);
    await assert.rejects(run(pairs, ['uncertain']), /uncertainty/);
    assert.deepEqual(JSON.parse(validationMessages(state, draft)[1].content).state, state);
});

test('structured optimization validation enforces episode omission and mixed diagnostics', async () => {
    const { state } = optimizationRows(analyze(fixture(), 0), limit).find(item => item.state);
    const original = state.previousSummary.content;
    const proposal = { content: original, warnings: [],
        coverage: [{ id: state.coverageIds[0], disposition: 'preserved', reason: '' }] };
    const input = JSON.parse(validationMessages(state, proposal)[1].content);
    const review = input.reviewPlan.map(field => ({ id: field.id, class: 'character', status: 'preserved' }));
    const run = (answer, draft = proposal) => validateOptimization(state, draft, {}, null,
        async () => JSON.stringify(answer));
    await run({ valid: true, issues: [], review });
    const omittedReview = review.map((entry, index) => index === 0
        ? { ...entry, class: 'episode', status: 'omitted' } : entry);
    const omittedProposal = { ...proposal, content: original.replace(/^- Goals=.*\n/m, '') };
    await run({ valid: true, issues: [], review: omittedReview }, omittedProposal);
    await assert.rejects(run({ valid: true, issues: [], review: omittedReview }), /retained despite omitted review/);
    await assert.rejects(run({ valid: true, issues: [], review: review.slice(1) }), /invalid structure/);
    const uncertain = review.map((entry, index) => index === 0
        ? { ...entry, class: 'uncertain', status: 'uncertain' } : entry);
    await assert.rejects(run({ valid: true, issues: [], review: uncertain }),
        /did not report every rejected or uncertain review/);
    const retained = review.map((entry, index) => index === 0
        ? { ...entry, class: 'episode', status: 'retained' } : entry);
    await assert.rejects(run({ valid: true, issues: [], review: retained }),
        /did not report every rejected or uncertain review/);
    const issue = { id: input.reviewPlan[0].id, kind: 'retained_episode', meaning: 'Synthetic episode',
        impact: 'Synthetic character impact', correction: 'Remove the episode' };
    await assert.rejects(run({ valid: false, issues: [issue], review: retained }), error =>
        error.code === 'SUMMARY_VALIDATION_FAILED' && error.issues[0].includes('Synthetic character impact'));
    const secondIssue = { ...issue, meaning: 'Another synthetic episode' };
    await assert.rejects(run({ valid: false, issues: [issue, secondIssue], review: retained }), error =>
        error.code === 'SUMMARY_VALIDATION_FAILED' && error.issues.length === 2);
    const missing = { id: input.reviewPlan[0].id, kind: 'missing_character', meaning: 'Synthetic character loss',
        impact: 'Synthetic character impact', correction: 'Restore the character fact' };
    const mixedMissing = review.map((entry, index) => index === 0
        ? { ...entry, class: 'mixed', status: 'missing' } : entry);
    await assert.rejects(run({ valid: false, issues: [missing, issue], review: mixedMissing }), error =>
        error.code === 'SUMMARY_VALIDATION_FAILED' && error.issues.length === 2);
    const mixedRetained = review.map((entry, index) => index === 0
        ? { ...entry, class: 'mixed', status: 'retained_episode' } : entry);
    await assert.rejects(run({ valid: false, issues: [missing, issue], review: mixedRetained }), error =>
        error.code === 'SUMMARY_VALIDATION_FAILED' && error.issues.length === 2);
});

test('Optimize rejects ambiguous Relationships labels instead of losing their values', async () => {
    const { state } = optimizationRows(analyze(fixture(), 0), limit).find(item => item.state);
    state.previousSummary.content = state.previousSummary.content.replace('- Relationships=\n  - Kai= trust=low',
        '- Relationships= Kai= trust=low');
    const proposal = { content: state.previousSummary.content, warnings: [],
        coverage: [{ id: state.coverageIds[0], disposition: 'preserved', reason: '' }] };
    assert.doesNotThrow(() => validateSummaryContent(state.previousSummary.content, state.output));
    assert.throws(() => validateSummaryContent(state.previousSummary.content, state.output, [], 'optimize'),
        /invalid npc_update format/);
    assert.throws(() => validationMessages(state, proposal), /Ambiguous Relationships section/);
    await assert.rejects(optimizeDraft(state, {}, null, async () => {
        throw Error('Ambiguous input must not reach the model.');
    }), /Ambiguous Relationships section/);
});

test('reviewed structure permits episode relationship omission but not character removal', async () => {
    const { state } = optimizationRows(analyze(fixture(), 0), limit).find(item => item.state);
    state.previousSummary.content = state.previousSummary.content.replace('trust=low', 'role=partner; trust=low');
    const original = state.previousSummary.content;
    const draft = { content: original.replace('; trust=low', ''), warnings: [],
        coverage: [{ id: state.coverageIds[0], disposition: 'preserved', reason: '' }] };
    const input = JSON.parse(validationMessages(state, draft)[1].content);
    const review = input.reviewPlan.map(field => ({ id: field.id, class: 'character', status: 'preserved' }));
    const run = answer => validateOptimization(state, draft, {}, null, async () => JSON.stringify(answer));
    await assert.rejects(run({ valid: true, issues: [], review }), /Relationship property set changed/);
    const trustId = input.reviewPlan.find(field => field.property === 'trust').id;
    const episodeReview = review.map(entry => entry.id === trustId
        ? { ...entry, class: 'episode', status: 'omitted' } : entry);
    await run({ valid: true, issues: [], review: episodeReview });
});

test('ambiguous duplicate section removals fail closed instead of shifting identity', async () => {
    for (const removed of [1, 2]) {
        const { state } = optimizationRows(analyze(fixture(), 0), limit).find(item => item.state);
        const goals = ['- Goals= Synthetic episode one.', '- Goals= Synthetic lasting goal two.',
            '- Goals= Synthetic lasting goal three.'];
        state.previousSummary.content = state.previousSummary.content
            .replace('- Goals= Find shelter. Find shelter.', goals.join('\n'));
        const proposal = { content: state.previousSummary.content.replace(goals[removed - 1] + '\n', ''),
            warnings: [], coverage: [{ id: state.coverageIds[0], disposition: 'preserved', reason: '' }] };
        const input = JSON.parse(validationMessages(state, proposal)[1].content);
        const review = input.reviewPlan.map(field => ({
            id: field.id,
            class: field.label === 'Goals' && field.occurrence === removed ? 'episode' : 'character',
            status: field.label === 'Goals' && field.occurrence === removed ? 'omitted' : 'preserved',
        }));
        await assert.rejects(validateOptimization(state, proposal, {}, null,
            async () => JSON.stringify({ valid: true, issues: [], review })),
        /Ambiguous duplicate section change/);
    }
});

test('unambiguous duplicate character consolidation remains available', async () => {
    for (const removed of [1, 2]) {
        const { state } = optimizationRows(analyze(fixture(), 0), limit).find(item => item.state);
        const goals = ['- Goals= Synthetic lasting goal one.', '- Goals= Synthetic lasting goal two.',
            '- Goals= Synthetic lasting goal three.'];
        state.previousSummary.content = state.previousSummary.content
            .replace('- Goals= Find shelter. Find shelter.', goals.join('\n'));
        const proposal = { content: state.previousSummary.content.replace(goals[removed - 1] + '\n', ''),
            warnings: [], coverage: [{ id: state.coverageIds[0], disposition: 'preserved', reason: '' }] };
        const input = JSON.parse(validationMessages(state, proposal)[1].content);
        const review = input.reviewPlan.map(field => ({ id: field.id, class: 'character', status: 'preserved' }));
        await validateOptimization(state, proposal, {}, null,
            async () => JSON.stringify({ valid: true, issues: [], review }));
    }
});

test('duplicate episode omission fails closed when a renumbered survivor remains', async () => {
    const { state } = optimizationRows(analyze(fixture(), 0), limit).find(item => item.state);
    const goals = ['- Goals= Synthetic episode one.', '- Goals= Synthetic episode two.'];
    state.previousSummary.content = state.previousSummary.content
        .replace('- Goals= Find shelter. Find shelter.', goals.join('\n'));
    const proposal = { content: state.previousSummary.content.replace(goals[0] + '\n', ''),
        warnings: [], coverage: [{ id: state.coverageIds[0], disposition: 'preserved', reason: '' }] };
    const input = JSON.parse(validationMessages(state, proposal)[1].content);
    const review = input.reviewPlan.map(field => ({ id: field.id,
        class: field.label === 'Goals' ? 'episode' : 'character',
        status: field.label === 'Goals' ? 'omitted' : 'preserved' }));
    await assert.rejects(validateOptimization(state, proposal, {}, null,
        async () => JSON.stringify({ valid: true, issues: [], review })), /retained despite omitted review/);
});

test('an omitted duplicate cannot survive while character meaning is relocated', async () => {
    const { state } = optimizationRows(analyze(fixture(), 0), limit).find(item => item.state);
    state.previousSummary.content = state.previousSummary.content.replace('- Goals= Find shelter. Find shelter.',
        '- Goals= Synthetic episode.\n- Goals= Synthetic character goal.\n- Beliefs= Synthetic existing belief.');
    const proposal = { content: state.previousSummary.content
        .replace('- Goals= Synthetic character goal.\n', '')
        .replace('- Beliefs= Synthetic existing belief.',
            '- Beliefs= Synthetic existing belief. Synthetic character goal.'),
        warnings: [], coverage: [{ id: state.coverageIds[0], disposition: 'preserved', reason: '' }] };
    const input = JSON.parse(validationMessages(state, proposal)[1].content);
    const review = input.reviewPlan.map(field => ({
        id: field.id,
        class: field.label === 'Goals' && field.occurrence === 1 ? 'episode' : 'character',
        status: field.label === 'Goals' && field.occurrence === 1 ? 'omitted' : 'preserved',
    }));
    await assert.rejects(validateOptimization(state, proposal, {}, null,
        async () => JSON.stringify({ valid: true, issues: [], review })),
    /Ambiguous duplicate section change/);
});

test('optimization rejects relationship roles longer than three words', async () => {
    const { state } = optimizationRows(analyze(fixture(), 0), limit).find(item => item.state);
    state.previousSummary.content = state.previousSummary.content
        .replace('trust=low', 'role=partner lover confidant ally; trust=low');
    const request = async () => JSON.stringify({ content: state.previousSummary.content, warnings: [],
        coverage: [{ id: state.coverageIds[0], disposition: 'preserved', reason: '' }] });
    await assert.rejects(optimizeDraft(state, {}, null, request), /role exceeds three words/);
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
        const node = { tag, append: noop, setAttribute: noop };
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
        const node = { tag, append: noop, setAttribute: noop };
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
    let reviewPrompt = '';
    assert.equal(confirmManualReview(item, text => { reviewPrompt = text; return false; }), false);
    assert.match(reviewPrompt, /every lasting character fact, development, current relationship meaning/);
    assert.match(reviewPrompt, /condition, qualifier and unresolved tension is preserved/);
    assert.match(reviewPrompt, /no weakened conditions or false attribution/);
    assert.match(reviewPrompt, /no facts, motives, habits or closure were invented/);
    assert.match(reviewPrompt, /no unsupported generalizations or additions were introduced/);
    assert.match(reviewPrompt, /no new contradictions were introduced/);
    assert.match(reviewPrompt, /only nonqualifying episode detail was omitted/);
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

test('manual override applies a failed generated draft with structure changes', async () => {
    const data = fixture();
    const { result } = await assess(data, {
        edit: draft => { draft.content = draft.content.replace(/^- Goals=.*\n/m, ''); },
        validation: { valid: false, issues: ['Lost condition'] },
    });
    const [item] = result;
    assert.equal(item.structureChanges.changed, true);
    assert.equal(item.reviewRequired, true);
    assert.equal(item.validated, undefined);
    const { args, stored } = setup(data, [item]);
    await assert.rejects(applyOptimizations(args), /Unverified/);
    assert.throws(() => confirmManualReview({ ...item }, () => true));
    let prompt = '';
    assert.equal(confirmManualReview(item, text => { prompt = text; return false; }), false);
    assert.match(prompt, /overriding both the validation result and the structure-change safeguard/);
    await assert.rejects(applyOptimizations(args), /Unverified/);
    assert.equal(confirmManualReview(item, () => true), true);
    await applyOptimizations(args);
    assert.equal(stored.entries[1].disable, true);
    assert.doesNotMatch(stored.entries[6].content, /- Goals=/);
    assert.match(args.log.history[0].items.find(item => item.operation === 'disable').reason,
        /structure-change override/);
});

test('manual override also applies to an edited draft after failed validation', async () => {
    const data = fixture();
    const rows = optimizationRows(analyze(data, 0), limit).filter(row => row.uid === 1);
    const editedText = rows[0].original.replace(/^- Goals=.*\n/m, '');
    let calls = 0;
    const result = await assessOptimizations(rows, counter, {}, new AbortController().signal, noop, noop,
        async (_, messages) => {
            calls++;
            assert.equal(JSON.parse(messages[1].content).task, 'validate_summary');
            return JSON.stringify(validationResponse(messages, { valid: false, issues: ['Lost condition'] }));
        }, editedText);
    assert.equal(calls, 1);
    const [item] = result;
    assert.equal(item.edited, true);
    assert.equal(item.structureChanges.changed, true);
    assert.equal(item.reviewRequired, true);
    const { args, stored } = setup(data, [item]);
    await assert.rejects(applyOptimizations(args), /Unverified/);
    assert.equal(confirmManualReview(item, () => true), true);
    await applyOptimizations(args);
    assert.equal(stored.entries[1].disable, true);
    assert.doesNotMatch(stored.entries[6].content, /- Goals=/);
});

test('missing validator diagnostics and malformed responses have distinct explanations', async () => {
    const rejected = await assess(fixture(), { validation: { valid: false, issues: [] } });
    assert.match(rejected.result[0].reason, /without giving a reason/);
    const malformed = await assess(fixture(), { validation: { valid: true } });
    assert.match(malformed.result[0].reason, /unavailable.*invalid structure/);
});

test('completed Optimize copies tolerate host metadata edits without offering unsafe undo', async () => {
    const data = fixture(), { result } = await assess(data);
    const { args, stored } = setup(data, result);
    await applyOptimizations(args);
    const log = { history: JSON.parse(JSON.stringify(args.log.history)), persist: noop };
    for (const batch of log.history) stored.entries[batch.summaryUid].displayIndex = 42;
    await invalidateEdited(log, 'Synthetic', stored);
    assert.equal(unresolvedSummaryBatches(log.history, 'Synthetic', stored).length, 0);
    for (const batch of log.history) {
        assert.equal(batch.items[0].status, 'changed externally');
        assert.deepEqual(await restorableSummary(batch, stored, log.history), []);
    }
});

test('Optimize recognizes a final check interruption only with independently matching saved copies', async () => {
    const data = fixture(), { result } = await assess(data);
    const { args, stored, io } = setup(data, result.slice(0, 1));
    const check = io.check;
    io.check = expected => {
        check(expected);
        if (stored.entries[1].disable) throw Error('Final check interrupted');
    };
    await assert.rejects(applyOptimizations(args), /Final check interrupted/);
    const [batch] = args.log.history;
    assert.equal(batch.status, 'interrupted');
    stored.entries[6].displayIndex = 42;
    await invalidateEdited({ ...args.log, persist: noop }, 'Synthetic', stored);
    assert.equal(batch.items[0].status, 'changed externally');
    const matches = async (record = batch, book = stored) =>
        (await inspectSummaryBatch(record, book))?.matchingOptimization;
    assert.equal(await matches(), true);
    const legacy = structuredClone(batch);
    delete legacy.savedActivationHash;
    assert.equal(await matches(legacy), true);
    assert.equal(unresolvedSummaryBatches(args.log.history, 'Synthetic', stored).length, 1);
    for (const patch of [{ undoStarted: true }, { optimize: false }, { templateHash: 'invalid' },
        { status: 'restoring' }, { contentHash: 'invalid' }])
        assert.equal(await matches({ ...batch, ...patch }), false);
    for (const change of [{ disable: true }, { role: 2 }, { key: [] }, { content: block('Mira') },
        { characterFilter: { names: ['Someone'] } }]) {
        const copy = structuredClone(stored);
        Object.assign(copy.entries[6], change);
        assert.equal(await matches(batch, copy), false);
    }
    const duplicate = structuredClone(stored);
    duplicate.entries[7] = { ...duplicate.entries[6], uid: 7 };
    assert.equal(await matches(batch, duplicate), false);
    stored.entries[1].displayIndex = 99;
    assert.equal(await matches(), false);
});

test('acknowledging a verified optimization does not reopen the edited summary it retired', async () => {
    const data = fixture(), { result } = await assess(data);
    const first = setup(data, result.slice(0, 1));
    await applyOptimizations(first.args);
    const log = { history: first.args.log.history, persist: noop };
    first.stored.entries[6].displayIndex = 42;
    await invalidateEdited(log, 'Synthetic', first.stored);
    const next = await assess(first.stored);
    const second = setup(first.stored, next.result.filter(row => row.uid === 6));
    second.args.log = log;
    await applyOptimizations(second.args);
    const pending = () => unresolvedSummaryBatches(log.history, 'Synthetic', second.stored);
    assert.deepEqual(pending(), []);
    const latest = log.history.at(-1);
    latest.status = 'interrupted';
    assert.ok(pending().includes(latest));
    resolveSummaryBatch(latest, log);
    assert.deepEqual(pending(), []);
    latest.undoStarted = true;
    assert.equal(pending().length, 1);
    delete latest.undoStarted;
    latest.items[1].status = 'writing';
    assert.equal(pending().length, 1);
    latest.items[1].status = 'verified';
    second.stored.entries[latest.summaryUid].disable = true;
    assert.equal(pending().length, 1);
});

test('field findings link to the original passage and dirty edits cannot use manual approval', async t => {
    const nodes = [];
    let focused = null, action;
    const createElement = tag => {
        const node = { tag, append: noop, setAttribute: noop, scrollIntoView() { focused = this; } };
        nodes.push(node);
        return node;
    };
    globalThis.document = { createElement };
    t.after(() => { delete globalThis.document; });
    const data = fixture();
    const { result } = await assess(data, { validation: {
        valid: false,
        review: [{ id: 'F0', class: 'character', status: 'missing' },
            { id: 'F1', class: 'character', status: 'preserved' }],
        issues: [{ id: 'F0', kind: 'missing_character', meaning: 'Seek a home',
            impact: 'The scout would leave.', correction: 'Keep her goal.' }],
    } });
    const row = result[0];
    assert.ok(confirmManualReview(row, () => true));
    renderOptimizations({ main: createElement('main'), footer: createElement('footer'), label: {},
        writable: true, rows: [row], tokenizer: 'Synthetic', selection: [row], choose: value => action = value });
    const find = value => nodes.find(node => node.textContent === value);
    assert.ok(find('Goals · Seek a home'));
    find('Show affected passage').onclick();
    assert.match(focused.textContent, /^- Goals=/);
    assert.equal(focused.className, 'nr-affected');
    const edit = nodes.find(node => node.tag === 'textarea');
    edit.value = edit.value.replace('shelter', 'a home');
    edit.oninput();
    assert.equal(find('Apply selected').disabled, true);
    assert.equal(nodes.find(node => node.type === 'checkbox').disabled, true);
    find('Revalidate').onclick();
    assert.deepEqual(action, { type: 'optimizeOne', uid: row.uid, selected: [], editedText: edit.value });
});
