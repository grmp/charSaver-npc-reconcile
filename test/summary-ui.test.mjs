import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { summaryComment } from '../analysis.js';

class Element {
    constructor(tag) {
        this.tag = tag;
        this.children = [];
        this.value = this.textContent = '';
        this.inert = this.disabled = this.hidden = false;
        this.attributes = {};
    }
    append(child) { this.children.push(child); child.parent = this; }
    add(child) { this.append(child); }
    replaceChildren(...children) { this.children = []; for (const child of children) this.append(child); }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); }
    addEventListener() {}
    setAttribute(key, value) { this.attributes[key] = String(value); }
    removeAttribute(key) { delete this.attributes[key]; }
    showModal() { this.open = true; }
    focus() {}
    scrollIntoView() {}
    get tree() { return [this, ...this.children.flatMap(child => child.tree)]; }
}
const body = new Element('body'), form = new Element('form'), input = new Element('textarea');
body.append(form); form.append(input);
const find = text => body.tree.find(element => element.textContent === text);
const modal = () => body.tree.find(element => element.open);
const document = { body, createElement: tag => new Element(tag),
    querySelector: selector => selector === '#send_textarea' ? input : body,
    querySelectorAll: () => [form, input], addEventListener() {}, removeEventListener() {} };
const events = {};
const eventSource = {
    on(key, fn) { (events[key] ??= []).push(fn); },
    makeFirst(key, fn) { (events[key] ??= []).unshift(fn); },
    makeLast(key, fn) { this.on(key, fn); },
    async emit(key, ...args) { for (const fn of events[key] || []) await fn(...args); },
};
function optimizationValidationResponse(messages, issues = []) {
    const input = JSON.parse(messages[1].content);
    const response = { valid: issues.length === 0, issues: issues.map(meaning => ({
        id: 'draft', kind: 'unsupported_addition', meaning,
        impact: 'Synthetic character impact', correction: 'Synthetic correction',
    })), review: (input.reviewPlan || []).map(field => ({
        id: field.id, class: 'character', status: 'preserved',
    })) };
    return response;
}
const entry = (uid, content, comment = '') => ({ uid, content, comment, disable: false, key: ['Lena'] });
const block = minute => '<npc_update name="Lena" timestamp="2025-01-01T10:0' + minute + '">\n'
    + '- Relationships=\n  - Marcus= role=partner; trust=' + minute + '\n</npc_update>';
const parseArray = value => {
    try {
        const parsed = JSON.parse(value);
        if (Array.isArray(parsed)) return parsed.map(String);
    } catch {}
    return value.split(',').map(item => item.trim()).filter(Boolean);
};
const data = { entries: {
    0: entry(0, '<npc name="Lena">Synthetic profile</npc>', 'Profile'),
    1: entry(1, block(1).replace('role=partner; trust=1', 'background=shared text; trust=1\n    continued text'), 'Update #1 for Lena'),
    2: entry(2, block(2), 'Update #2 for Lena'),
} };
const storage = new Map(), warnings = [], confirmations = [], requests = [], requestOptions = [],
    connectionTests = [], writes = [];
const tabStorage = new Map();
const streamingGate = Promise.withResolvers();
let freshGate = null, generationMode = 'valid';
const c = {
    extensionSettings: { npcReconcile: { savedKey: 'dummy', summaryProfile: 'p1', summaryTokens: 100,
        summaryTimeout: 1, summaryInputLimit: 120000 }, connectionManager: { profiles: [
        { id: 'p1', name: 'Synthetic profile', api: 'openai', mode: 'cc' },
    ] }, disabledExtensions: [] },
    chatMetadata: { characterSaverWorld: 'Example' }, characters: [], eventSource,
    eventTypes: new Proxy({}, { get: (_, key) => key }), getCurrentChatId: () => 'Chat',
    getWorldInfoNames: () => ['Example'], getRequestHeaders: () => ({}),
    loadWorldInfo: async () => structuredClone(data), saveSettingsDebounced() {},
    accountStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    SlashCommandParser: { commands: {
        createentry: { callback: async args => {
            assert.equal(args.file, 'Example');
            assert.ok(input.disabled && modal());
            const uid = Math.max(0, ...Object.keys(data.entries).map(Number)) + 1;
            data.entries[uid] = { uid, content: '', comment: '', disable: false, key: [],
                order: 100, depth: 4, position: 0, role: 0, outletName: '' };
            writes.push(['create', uid]);
            await eventSource.emit('WORLDINFO_UPDATED', 'Example', data);
            return String(uid);
        } },
        setentryfield: { callback: async (args, value) => {
            assert.equal(args.file, 'Example');
            assert.ok(input.disabled && modal());
            const target = data.entries[args.uid], decoded = String(value).replace(/\\([{}|])/g, '$1');
            if (args.field === 'disable') target.disable = decoded === 'true';
            else if (Array.isArray(target[args.field])) target[args.field] = parseArray(decoded);
            else if (typeof target[args.field] === 'number') target[args.field] = Number(decoded);
            else target[args.field] = decoded;
            writes.push(['set', Number(args.uid), args.field, decoded]);
            await eventSource.emit('WORLDINFO_UPDATED', 'Example', data);
        } },
    } },
};
async function until(predicate, timeoutMs = 2000) {
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
        if (predicate()) return;
        await sleep(5);
    }
    assert.fail('Timed out waiting for summary UI. ' + warnings.join(', '));
}

test('full summary lifecycle uses two mocked requests, verified copy-on-write and ordered undo', async () => {
    registerHooks({ resolve(specifier, context, next) {
        if (specifier === '../../../../script.js')
            return { shortCircuit: true, url: 'data:text/javascript,export const isGenerating=()=>false' };
        if (specifier === '../../../tokenizers.js') {
            const mock = `export const tokenizers = { LLAMA: 3 }, ENCODE_TOKENIZERS = [3];
                export const getFriendlyTokenizerName = () => ({ tokenizerId: 3, tokenizerKey: 'llama', tokenizerName: 'Synthetic' });
                export const getTextTokens = (_, text) => Array.from(text, c => c.codePointAt(0));
                export const decodeTextTokens = (_, ids) => ({ text: String.fromCodePoint(...ids) });`;
            return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(mock) };
        }
        if (specifier === '../../shared.js')
            return { shortCircuit: true, url: 'data:text/javascript,export const ConnectionManagerRequestService=globalThis.__summaryService;' };
        return next(specifier, context);
    } });
    globalThis.__summaryService = {
        getSupportedProfiles: () => [{ id: 'p1', name: 'Synthetic profile', api: 'openai', mode: 'cc' }],
        sendRequest: async (profileId, messages, maxTokens, options) => {
            assert.equal(profileId, 'p1');
            if (messages.length === 1 && messages[0].content === 'Synthetic connectivity check. No real NPC.') {
                connectionTests.push({ maxTokens, options });
                return { choices: [{ finish_reason: 'stop', message: { content: 'Synthetic connection ok' } }],
                    usage: { prompt_tokens: 4, completion_tokens: 2 } };
            }
            requests.push(messages);
            requestOptions.push(options);
            if (generationMode === 'combine') {
                const { state, task } = JSON.parse(messages[1].content);
                if (task === 'validate_summary') return { content: JSON.stringify(state.npc === 'Moth'
                    ? {valid:false, issues:['The promise is missing.']} : {valid:true, issues:[]}) };
                return { content: JSON.stringify({
                    content: block(4).replace('Lena', state.npc), warnings: [],
                    coverage: state.coverageIds.map(id => ({ id, disposition: 'preserved', reason: 'Synthetic evidence' })),
                }) };
            }
            if (generationMode === 'optimize') {
                const { state, task } = JSON.parse(messages[1].content);
                if (task === 'validate_summary' && state.npc === 'Dara')
                    return { content: JSON.stringify(optimizationValidationResponse(messages,
                        ['Check synthetic goal', 'Check synthetic trust'])) };
                if (task === 'validate_summary')
                    return { content: JSON.stringify(optimizationValidationResponse(messages)) };
                const content = state.previousSummary.content.replace(/(Stay safe\. )+/g, '');
                return { content: JSON.stringify({ content: state.npc === 'Dara'
                    ? content.replace(/^- Goals=.*\n/m, '') : content,
                    warnings: [], coverage: state.coverageIds.map(id => ({ id, disposition: 'preserved', reason: '' })) }) };
            }
            if (generationMode === 'winners') {
                const { state, task } = JSON.parse(messages[1].content);
                if (task === 'validate_summary') return { content: JSON.stringify({
                    valid: true, issues: [], openThreads: [{ index: 0, kind: 'open_story', quote: 'An earlier invitation' }],
                }) };
                return { content: JSON.stringify({
                    content: block(2).replace('</npc_update>', '- Background= An earlier invitation was sent.\n</npc_update>'),
                    warnings: task === 'generate_summary' ? ['Synthetic question'] : ['update:2: Outcome of the invitation unknown.'],
                    coverage: state.coverageIds.map(id => ({ id, disposition: 'preserved', reason: 'Synthetic evidence' })),
                }) };
            }
            if (generationMode === 'uncertainty' && requests.length === 2) {
                const { draft, reviewQuestions } = JSON.parse(messages[1].content);
                assert.deepEqual(reviewQuestions.highlighted, ['update:2']);
                return { content: draft };
            }
            if (generationMode === 'recovery') {
                if (requests.length === 2) return { content: '{"valid":' };
                if (requests.length === 3) return { content: JSON.stringify({ valid: false, issues: ['Missing synthetic detail'] }) };
                if (requests.length === 4) {
                    const { draft, issues } = JSON.parse(messages[1].content);
                    assert.deepEqual(issues, ['Missing synthetic detail']);
                    assert.equal(maxTokens, 200);
                    return { content: draft.replace('Synthetic preserved fact', 'Synthetic preserved fact and missing detail') };
                }
            }
            if (requests.length === 1) {
                const { state } = JSON.parse(messages[1].content);
                assert.ok(state.updates.some(update => update.unparsed === true
                    && update.issues.some(issue => issue.code === 'ambiguous-multiline'
                        && issue.summaryDisposition === 'carry-raw')));
                const content = '<npc_update name="' + state.output.name + '" timestamp="' + state.output.timestamp + '">\n'
                    + '- Relationships=\n  - Marcus= role=partner; trust=high\n'
                    + '- Beliefs= Synthetic preserved fact\n</npc_update>';
                const uncertain = generationMode === 'uncertainty';
                const answer = { content: JSON.stringify({ content,
                    warnings: uncertain ? ['Synthetic uncertainty'] : [],
                    coverage: state.coverageIds.map(id => ({ id, disposition: 'preserved', reason: 'Synthetic evidence' })),
                }), usage: { input_tokens: 10, output_tokens: 5 },
                reasoning: uncertain ? 'Synthetic uncertainty thinking' : 'Synthetic generation thinking' };
                if (uncertain) return answer;
                return async function* () {
                    yield { text: '', state: { reasoning: 'Synthetic generation' } };
                    await streamingGate.promise;
                    yield { text: answer.content.slice(0, 10), state: { reasoning: answer.reasoning } };
                    yield { text: answer.content, state: { reasoning: answer.reasoning } };
                };
            }
            return { content: JSON.stringify({ valid: true, issues: [] }), usage: { input_tokens: 10, output_tokens: 2 },
                reasoning: 'Synthetic validation thinking' };
        },
    };
    Object.assign(globalThis, { document, Option: class extends Element {
        constructor(name, value) { super('option'); this.textContent = name; this.value = value; }
    }, SillyTavern: { getContext: () => c }, confirm: message => { confirmations.push(message); return true; },
    toastr: { info() {}, warning: message => warnings.push(message) },
    sessionStorage: { getItem: key => tabStorage.get(key), setItem: (key, value) => tabStorage.set(key, value),
        removeItem: key => tabStorage.delete(key) },
    localStorage: { ...c.accountStorage, getItem: key => storage.get(key) ?? null },
    fetch: async url => {
        assert.equal(url, '/api/worldinfo/get');
        if (freshGate) await freshGate;
        return { ok: true, json: async () => structuredClone(data) };
    } });
    Object.defineProperty(navigator, 'locks', { value: { request: (_, __, fn) => fn({}) }, configurable: true });
    await import('../index.js');
    await eventSource.emit('APP_READY');
    await until(() => find('Summary connection · Configured'));
    find('Test summary connection').onclick();
    await until(() => connectionTests.length === 1);
    assert.equal(connectionTests[0].maxTokens, 100);
    assert.equal(connectionTests[0].options.extractData, false);
    assert.deepEqual(warnings, []);
    const run = find('Review memories').onclick();
    await until(() => find('Characters'));
    assert.equal(find('Characters').attributes['aria-pressed'], 'true');
    await until(() => find('Create summary'));
    assert.equal(find('Check for redundant memories'), undefined);
    const create = find('Create summary');
    assert.equal(create.disabled, false);
    create.onclick();
    await until(() => find('Thinking…'));
    assert.equal(find('Model thinking').parent.open, false);
    assert.ok(modal().tree.some(element => element.textContent.endsWith('Synthetic generation')));
    assert.equal(requests.length, 1);
    assert.equal(writes.length, 0);
    assert.equal(find('Apply summary'), undefined);
    streamingGate.resolve();
    await until(() => find('Apply summary'));
    assert.equal(requests.length, 2);
    assert.ok(requestOptions.every(options => options.extractData === false && options.stream === true));
    assert.equal(writes.length, 0);
    assert.ok(modal().tree.some(element => element.textContent === 'Proposed summary'));
    assert.ok(modal().tree.some(element => element.textContent.includes('Validate · request 2/2 · complete')));
    assert.equal(find('Model thinking').parent.open, false);
    assert.ok(modal().tree.some(element => element.textContent.includes('Synthetic generation thinking')));
    assert.ok(modal().tree.some(element => element.textContent.includes('Synthetic validation thinking')));
    find('Apply summary').onclick();
    await until(() => find('Update summary') && modal());
    const uid = Number(writes.find(write => write[0] === 'create')[1]);
    assert.equal(data.entries[uid].comment, summaryComment('Lena'));
    assert.equal(data.entries[uid].disable, false);
    assert.match(data.entries[uid].content, /^<npc_update /);
    assert.equal(data.entries[1].disable, true);
    assert.equal(data.entries[2].disable, true);
    assert.equal(requests.length, 2);
    assert.ok(confirmations.some(message => message.includes('Source UIDs 1, 2')));
    assert.deepEqual(warnings, []);
    assert.ok(input.disabled && form.inert && modal());
    assert.ok(modal().tree.some(element => element.textContent.includes('Lena · Summary saved.')));
    const appliedJournalKey = [...storage.keys()].find(key => key.startsWith('npc-reconcile-journal:'));
    assert.ok(appliedJournalKey);
    assert.doesNotMatch(storage.get(appliedJournalKey), /Synthetic generation thinking|Synthetic validation thinking/);
    find('Close').onclick();
    await run;
    assert.ok(!input.disabled && !form.inert && !modal());
    // Branch the fixture to exercise a manual edit, then resume the pristine undo case.
    const pristine = storage.get(appliedJournalKey), pristineEntry = structuredClone(data.entries[uid]);
    const priorWrites = writes.length;
    data.entries[uid].order = 888;
    const edited = find('Review memories').onclick();
    await until(() => find('History'));
    assert.equal(find('Mark as resolved'), undefined);
    find('History').onclick();
    await until(() => find('Undo summary compaction'));
    assert.ok(find('Undo summary compaction').disabled);
    assert.ok(find('Edited after completion. Your changes are preserved. Undo is unavailable.'));
    find('Close').onclick();
    await edited;
    assert.ok(!input.disabled && !form.inert && !modal());
    assert.equal(data.entries[uid].order, 888);
    assert.equal(writes.length, priorWrites);
    assert.equal(requests.length, 2);
    data.entries[uid] = pristineEntry;
    storage.set(appliedJournalKey, pristine);
    const undo = find('Memory history').onclick();
    await until(() => find('Undo summary compaction'));
    find('Undo summary compaction').onclick();
    await undo;
    assert.equal(data.entries[uid].disable, true);
    assert.equal(data.entries[1].disable, false);
    assert.equal(data.entries[2].disable, false);
    assert.deepEqual(warnings, []);
    const requestCount = requests.length, writeCount = writes.length;
    const interrupted = JSON.parse(storage.get(appliedJournalKey));
    interrupted.at(-1).status = 'interrupted';
    for (const item of interrupted.at(-1).items) item.status = item.operation === 'create' ? 'writing' : 'pending';
    storage.set(appliedJournalKey, JSON.stringify(interrupted));
    const recovery = find('Memory history').onclick();
    const keep = 'Keep originals and close attempt';
    await until(() => find(keep));
    assert.ok(find('All 2 originals are active and unchanged.'));
    assert.equal(find('Undo summary compaction'), undefined);
    data.entries[1].disable = true;
    find(keep).onclick();
    await until(() => find('Mark as resolved'));
    assert.ok(find('1 of 1 inactive originals match except for deactivation.'));
    assert.ok(find('No active summary found for this NPC.'));
    assert.equal(find(keep), undefined);
    assert.equal(JSON.parse(storage.get(appliedJournalKey)).at(-1).status, 'interrupted');
    data.entries[1].disable = false;
    find('Check saved state again').onclick();
    await until(() => find(keep));
    find(keep).onclick();
    await recovery;
    assert.equal(JSON.parse(storage.get(appliedJournalKey)).at(-1).status, 'resolved');
    assert.equal(writes.length, writeCount);
    assert.equal(requests.length, requestCount);
    // Every original can still be active even when every saved fingerprint differs.
    delete interrupted.at(-1).undoStarted;
    storage.set(appliedJournalKey, JSON.stringify(interrupted));
    for (const id of [1, 2]) data.entries[id].displayIndex = id;
    const stale = find('Review memories').onclick();
    await until(() => find('History'));
    assert.equal(find('Check for redundant memories'), undefined);
    assert.equal(find('Recheck memories'), undefined);
    find('History').onclick();
    const discard = 'Keep reviewed entries and discard draft';
    await until(() => find(discard));
    assert.ok(find('2 of 2 originals are active. 0 match the approved active entries.'));
    assert.ok(find('Active but changed · 1, 2'));
    assert.equal(find(keep), undefined);
    assert.equal(find('Resume save'), undefined);
    data.entries[2].disable = true;
    find(discard).onclick();
    await until(() => find('Inactive · 2'));
    assert.equal(find(discard), undefined);
    assert.equal(JSON.parse(storage.get(appliedJournalKey)).at(-1).status, 'interrupted');
    data.entries[2].disable = false;
    find('Check saved state again').onclick();
    await until(() => find(discard));
    find(discard).onclick();
    await stale;
    assert.equal(JSON.parse(storage.get(appliedJournalKey)).at(-1).status, 'resolved');
    assert.equal(writes.length, writeCount);
    assert.equal(requests.length, requestCount);
    for (const id of [1, 2]) delete data.entries[id].displayIndex;
    data.entries[4] = entry(4, block(3), 'Update #3 for Lena');
    data.entries[uid].disable = false;
    data.entries[5] = entry(5, block(4), summaryComment('Lena'));
    const journalKey = [...storage.keys()].find(key => key.startsWith('npc-reconcile-journal:'));
    const saved = JSON.parse(storage.get(journalKey));
    saved.at(-1).status = 'interrupted';
    storage.set(journalKey, JSON.stringify(saved));
    const blockedRun = find('Review memories').onclick();
    await until(() => find('Characters'));
    await until(() => find('Update summary'));
    assert.equal(find('Update summary').disabled, true);
    assert.ok(modal().tree.some(element => element.textContent.includes('unfinished save')));
    let openFresh;
    freshGate = new Promise(resolve => { openFresh = resolve; });
    find('Close').onclick();
    await sleep(20);
    find('Close').onclick();
    openFresh();
    freshGate = null;
    await until(() => find('Mark as resolved'));
    assert.ok(input.disabled && form.inert && modal());
    const lockRequest = navigator.locks.request;
    navigator.locks.request = (_, __, fn) => fn(null);
    find('Mark as resolved').onclick();
    await sleep(20);
    assert.equal(JSON.parse(storage.get(journalKey)).at(-1).status, 'interrupted');
    navigator.locks.request = lockRequest;
    find('Mark as resolved').onclick();
    await until(() => JSON.parse(storage.get(journalKey)).at(-1).status === 'resolved');
    assert.ok(input.disabled && form.inert && modal());
    assert.equal(data.entries[uid].disable, false);
    assert.equal(data.entries[5].disable, false);
    assert.ok(modal().tree.some(element => element.textContent.includes('Conflicting active summaries')));
    data.entries[uid].disable = true;
    data.entries[5].disable = true;
    await eventSource.emit('WORLDINFO_UPDATED', 'Example', data);
    await blockedRun;
    const resolvedRun = find('Review memories').onclick();
    await until(() => find('Characters'));
    assert.equal(find('Characters').attributes['aria-pressed'], 'true');
    await until(() => find('Create summary'));
    assert.equal(find('Check for redundant memories'), undefined);
    assert.equal(find('Create summary').disabled, false);
    find('Close').onclick();
    await resolvedRun;
    assert.ok(!input.disabled && !form.inert && !modal());
    assert.equal(requests.length, requestCount);
    assert.equal(writes.length, writeCount);
    assert.deepEqual(warnings, []);

    requests.length = requestOptions.length = 0;
    generationMode = 'uncertainty';
    const uncertainWrites = writes.length;
    const uncertainRun = find('Review memories').onclick();
    await until(() => find('Characters'));
    await until(() => find('Create summary') && !find('Create summary').disabled);
    find('Create summary').onclick();
    await until(() => find('Recheck and revise'));
    assert.ok(find('Synthetic uncertainty'));
    assert.equal(requests.length, 1);
    assert.equal(writes.length, uncertainWrites);
    assert.equal(find('Apply summary'), undefined);
    assert.equal(find('Create summary'), undefined);
    assert.ok(input.disabled && form.inert && modal());
    const search = modal().tree.find(node => node.type === 'search');
    search.value = 'Update 2';
    search.oninput();
    assert.ok(find('1 matching · 0 highlighted'));
    const highlight = modal().tree.find(node => node.attributes['aria-label'] === 'Highlight Update 2');
    highlight.checked = true;
    highlight.onchange();
    assert.ok(find('1 matching · 1 highlighted'));
    find('Recheck and revise').onclick();
    await until(() => requests.length === 2 && find('Skip this NPC') && !modal().tree.find(n => n.tag === 'main').inert);
    assert.equal(find('Apply summary'), undefined);
    assert.equal(writes.length, uncertainWrites);
    assert.ok(find('Skip this NPC').className.includes('nr-primary'));
    find('Skip this NPC').onclick();
    await until(() => find('Create summary'));
    assert.equal(requests.length, 2);
    assert.equal(writes.length, uncertainWrites);
    assert.deepEqual(warnings, []);
    find('Close').onclick();
    await uncertainRun;
    assert.ok(!input.disabled && !form.inert && !modal());
    requests.length = 0;
    generationMode = 'recovery';
    const recoveryRun = find('Review memories').onclick();
    await until(() => find('Characters'));
    await until(() => find('Create summary'));
    find('Create summary').onclick();
    await until(() => find('Retry validation'));
    assert.equal(requests.length, 2);
    assert.ok(modal().tree.some(node => node.textContent.includes('appears cut off')));
    assert.equal(find('Apply summary'), undefined);
    find('Retry validation').onclick();
    await until(() => find('Revise and validate'));
    assert.equal(requests.length, 3);
    assert.ok(find('Missing synthetic detail'));
    assert.equal(find('Apply summary'), undefined);
    const limit = modal().tree.find(node => node.type === 'number');
    limit.value = '200';
    limit.oninput();
    find('Revise and validate').onclick();
    await until(() => find('Apply summary'));
    const inputs = requests.map(messages => JSON.parse(messages[1].content));
    assert.deepEqual(inputs.map(item => item.task), ['generate_summary', 'validate_summary',
        'validate_summary', 'revise_summary', 'validate_summary']);
    assert.deepEqual(inputs[1], inputs[2]);
    assert.match(inputs[4].proposal.content, /missing detail/);
    assert.equal(writes.length, uncertainWrites);
    assert.equal(c.extensionSettings.npcReconcile.summaryTokens, 100);
    assert.ok(confirmations.some(text => text.includes('validation only? 1 paid request')));
    assert.ok(confirmations.some(text => text.includes('revision and independent validation')));
    find('Close').onclick();
    await recoveryRun;
    requests.length = 0;
    generationMode = 'winners';
    data.entries[4].disable = true;
    data.entries[2].content = block(2).replace('</npc_update>', '- Background= Sent an invitation.\n</npc_update>');
    data.entries[1].content = block(2).replace('trust=2', 'trust=1');
    const winnerRun = find('Review memories').onclick();
    await until(() => find('Characters'));
    await until(() => find('Create summary'));
    const radio = uid => modal().tree.find(element => element.type === 'radio' && element.value === uid);
    assert.equal(radio('').checked, true);
    assert.equal(radio('1').checked, false);
    radio('1').checked = true;
    radio('1').onchange();
    assert.equal(requests.length, 0);
    find('Create summary').onclick();
    await until(() => find('Recheck and revise'));
    assert.equal(radio('1').checked, true);
    radio('2').checked = true;
    radio('2').onchange();
    find('Recheck and revise').onclick();
    await until(() => find('Apply summary'));
    assert.deepEqual(requests.map(messages => JSON.parse(messages[1].content).state.winners[0].uid), [1, 2, 2]);
    assert.deepEqual(JSON.parse(requests[2][1].content).reviewQuestions.questions, ['update:2: Outcome of the invitation unknown.']);
    assert.ok(find('Open story threads preserved (1)'));
    assert.ok(find('An earlier invitation'));
    assert.ok(confirmations.some(text => text.includes('Winning updates') && text.includes('Update 2 (2)')));
    assert.ok(modal().tree.some(node => node.textContent.includes('Winning updates') && node.textContent.includes('Update 2 (2)')));
    assert.equal(writes.length, uncertainWrites);
    const setField = c.SlashCommandParser.commands.setentryfield;
    const original = setField.callback;
    setField.callback = async (args, value) => {
        if (args.field === 'content') throw Error('Interrupted');
        await original(args, value);
    };
    find('Apply summary').onclick();
    await until(() => find('Resume save'));
    assert.equal(tabStorage.size, 1);
    assert.match([...tabStorage.values()][0], /^<npc_update/);
    assert.doesNotMatch(storage.get(journalKey), /npc_update|Marcus|Synthetic generation/);
    const createdCount = writes.filter(write => write[0] === 'create').length;
    assert.ok(confirmations.at(-1).includes('Update 2 (2)'));
    setField.callback = original;
    find('Resume save').onclick();
    await until(() => find('Update summary'));
    assert.equal(tabStorage.size, 0);
    assert.equal(writes.filter(write => write[0] === 'create').length, createdCount);
    assert.equal(requests.length, 3);
    assert.equal(data.entries[1].disable, true);
    assert.equal(data.entries[2].disable, true);
    assert.equal(data.entries[4].disable, true);
    assert.equal(data.entries[1].content, block(2).replace('trust=2', 'trust=1'));
    find('Close').onclick();
    await winnerRun;
    generationMode = 'valid';
    generationMode = 'optimize';
    requests.length = 0;
    const before = writes.length;
    data.entries[20] = entry(20, block(2).replace('Lena', 'Dara').replace('- Relationships=',
        '- Goals= ' + 'Stay safe. '.repeat(9) + 'Stay safe.\n- Relationships='), summaryComment('Dara'));
    const optimizeRun = find('Review memories').onclick();
    await until(() => find('Characters'));
    await until(() => find('Optimize all summaries'));
    const draftInput = modal().tree.find(node => node.attributes['aria-label'] === 'Edited draft for UID 20');
    draftInput.value = data.entries[20].content;
    draftInput.oninput();
    draftInput.parent.tree.find(n => n.textContent === 'Validate edited draft').onclick();
    await until(() => find('Discard drafts'));
    assert.equal(requests.length, 1);
    assert.equal(JSON.parse(requests[0][1].content).task, 'validate_summary');
    assert.equal(find('Apply selected').disabled, true);
    assert.ok(find('Confirm manual review and select'));
    assert.equal(writes.length, before);
    requests.length = 0;
    find('Discard drafts').onclick();
    await until(() => find('Optimize all summaries'));
    modal().tree.find(n => n.attributes['aria-label'] === 'Optimize Dara').onclick();
    await until(() => find('Discard drafts'));
    assert.equal(requests.length, 2);
    assert.ok(requests.every(messages => JSON.parse(messages[1].content).state.previousSummary.uid === 20));
    assert.match(confirmations.at(-1), /UID 20.*Optimize 1 of 2.*Up to 2/s);
    assert.equal(writes.length, before);
    requests.length = 0;
    find('Discard drafts').onclick();
    await until(() => find('Optimize all summaries'));
    find('Optimize all summaries').onclick();
    await until(() => find('Apply selected'));
    assert.equal(requests.length, 4);
    const boxes = modal().tree.filter(node => node.type === 'checkbox');
    assert.equal(boxes.length, 2);
    assert.equal(boxes.filter(box => box.checked).length, 0);
    assert.equal(boxes.filter(box => box.disabled).length, 1);
    assert.ok(modal().tree.some(node => node.textContent.includes('Independent validation failed.')
        && node.textContent.includes('Check synthetic goal') && node.textContent.includes('Check synthetic trust')),
    JSON.stringify(modal().tree.map(node => node.textContent)));
    assert.equal(find('Apply selected').disabled, true);
    const approve = find('Confirm manual review and select');
    const originalConfirm = globalThis.confirm;
    let declinedReview = '';
    globalThis.confirm = message => { declinedReview = message; return false; };
    approve.onclick();
    assert.equal(find('Apply selected').disabled, true);
    assert.match(declinedReview, /every lasting character fact, development, current relationship meaning/);
    assert.match(declinedReview, /condition, qualifier and unresolved tension is preserved/);
    assert.match(declinedReview, /no weakened conditions or false attribution/);
    assert.match(declinedReview, /no facts, motives, habits or closure were invented/);
    assert.match(declinedReview, /no unsupported generalizations or additions were introduced/);
    assert.match(declinedReview, /no new contradictions were introduced/);
    assert.match(declinedReview, /only nonqualifying episode detail was omitted/);
    globalThis.confirm = originalConfirm;
    approve.onclick();
    assert.match(confirmations.at(-1), /UID 20.*Dara/);
    assert.equal(boxes.filter(box => box.checked).length, 1);
    assert.ok(boxes.every(box => !box.disabled));
    assert.ok(find('Validated'));
    assert.equal(writes.length, before);
    find('Apply selected').onclick();
    await optimizeRun;
    assert.equal(data.entries[20].disable, true, warnings.join(', '));
    assert.equal(data.entries[21].disable, false);
    assert.equal(data.entries[21].comment, summaryComment('Dara'));
    assert.ok(confirmations.at(-1).includes('Original UIDs: 20'));
    assert.match(confirmations.at(-1), /without successful independent validation · UIDs: 20/);
    assert.match(confirmations.at(-1), /Manual override includes structure changes · UIDs: 20/);
    assert.match(storage.get(journalKey), /Manually reviewed/);
    assert.match(storage.get(journalKey), /structure-change override/);
    assert.doesNotMatch(storage.get(journalKey), /npc_update|Stay safe|Check synthetic/);
    data.entries[22] = entry(22, data.entries[20].content.replace('Dara', 'Nora'), summaryComment('Nora'));
    const nextRun = find('Review memories').onclick();
    await until(() => find('Characters'));
    await until(() => modal().tree.find(n => n.attributes['aria-label'] === 'Optimize Nora'));
    modal().tree.find(n => n.attributes['aria-label'] === 'Optimize Nora').onclick();
    await until(() => find('Apply selected'));
    find('Apply selected').onclick();
    await nextRun;
    assert.equal(data.entries[22].disable, true);
    const optimizationHistory = JSON.parse(storage.get(journalKey));
    for (const record of optimizationHistory.slice(-2)) record.status = 'interrupted';
    storage.set(journalKey, JSON.stringify(optimizationHistory));
    data.entries[21].displayIndex = 12;
    const savedWrites = writes.length, savedRequests = requests.length;
    const reviewCopies = find('Memory history').onclick();
    const confirmMatches = 'Confirm matching optimizations (2)';
    await until(() => find(confirmMatches));
    globalThis.confirm = () => false;
    const declined = find(confirmMatches);
    declined.onclick();
    await until(() => find(confirmMatches) && find(confirmMatches) !== declined);
    globalThis.confirm = originalConfirm;
    assert.equal(JSON.parse(storage.get(journalKey)).at(-1).status, 'interrupted');
    data.entries[21].key = ['Changed'];
    find(confirmMatches).onclick();
    await until(() => find('Mark as resolved'));
    assert.equal(find(confirmMatches), undefined);
    assert.ok(find('Confirm matching optimizations (1)'));
    assert.equal(JSON.parse(storage.get(journalKey)).at(-1).status, 'interrupted');
    data.entries[21].key = [...data.entries[20].key];
    find('Check saved state again').onclick();
    await until(() => find(confirmMatches));
    find(confirmMatches).onclick();
    await reviewCopies;
    assert.equal(JSON.parse(storage.get(journalKey)).at(-1).status, 'resolved');
    assert.equal(JSON.parse(storage.get(journalKey)).at(-2).status, 'resolved');
    assert.equal(writes.length, savedWrites);
    assert.equal(requests.length, savedRequests);
    // Review two isolated NPCs in one queue, edit one and save under one approval.
    const named = name => modal()?.tree.find(n => n.attributes['aria-label'] === name);
    data.entries[25] = entry(25, block(4).replace('Lena', 'River'), 'Update for River');
    data.entries[26] = entry(26, block(4).replace('Lena', 'Robin'), 'Update for Robin');
    generationMode = 'combine';
    requests.length = 0;
    const queue = find('Review memories').onclick();
    await until(() => named('Search characters'));
    const characterSearch = named('Search characters');
    characterSearch.value = 'riV';
    characterSearch.oninput();
    assert.equal(named('Select River').parent.hidden, false);
    assert.equal(named('Select Robin').parent.hidden, true);
    assert.equal(find('Optimize all summaries').hidden, true);
    find('Select visible').onclick();
    assert.equal(named('Select River').checked, true);
    characterSearch.value = 'ro';
    characterSearch.oninput();
    assert.equal(named('Select River').checked, false);
    characterSearch.value = 'r';
    characterSearch.oninput();
    named('Filter characters').value = 'new';
    named('Filter characters').onchange();
    named('Sort characters').value = 'name';
    named('Sort characters').onchange();
    for (const name of ['River','Robin']) {
        const box = named('Select ' + name);
        assert.equal(box.parent.hidden, false);
        box.checked = true;
        box.onchange();
    }
    assert.equal(find('Combine selected').disabled, false);
    find('Combine selected').onclick();
    await until(() => find('Apply selected summaries'));
    assert.equal(requests.length, 4);
    assert.deepEqual(requests.map(m => JSON.parse(m[1].content).state.npc), ['River','River','Robin','Robin']);
    assert.equal(writes.length, savedWrites);
    const chooseBoth = () => {
        for (const box of modal().tree.filter(n => n.type === 'checkbox')) {
            assert.equal(box.disabled, false);
            box.checked = true;
            box.onchange();
        }
    };
    chooseBoth();
    const edit = named('Edit proposed memory');
    edit.value = edit.value.replace('trust=4', 'trust=steady');
    edit.oninput();
    assert.equal(modal().tree.filter(n => n.type === 'checkbox' && n.disabled).length, 1);
    find('Revalidate').onclick();
    await until(() => named('Edit proposed memory') !== edit && named('Edit proposed memory'));
    assert.equal(requests.length, 5);
    assert.equal(JSON.parse(requests.at(-1)[1].content).task, 'validate_summary');
    assert.ok(modal().tree.some(n => n.tag === 'ins' && n.textContent.includes('trust=steady')));
    chooseBoth();
    find('Apply selected summaries').onclick();
    // Both copies run the host's 200 ms verification waits for creation and each field.
    await until(() => find('2 summaries saved. Undo is available in History.'), 8000);
    assert.ok(data.entries[25].disable && data.entries[26].disable);
    assert.match(data.entries[27].content, /trust=steady/);
    assert.equal(data.entries[28].comment, summaryComment('Robin'));
    assert.match(confirmations.at(-1), /River.*Source UIDs 25.*Robin.*Source UIDs 26/s);
    generationMode = 'optimize';
    requests.length = 0;
    for (const name of ['River','Robin']) {
        const box = named('Select ' + name);
        box.checked = true;
        box.onchange();
    }
    find('Optimize selected').onclick();
    await until(() => find('Apply selected'));
    assert.equal(requests.length, 4);
    const originalBoxes = modal().tree.filter(n => n.type === 'checkbox');
    for (const box of originalBoxes) { box.checked = true; box.onchange(); }
    const change = named('Edit proposed memory');
    change.value = change.value.replace('trust=steady', 'trust=strong');
    change.oninput();
    assert.equal(originalBoxes[0].disabled, true);
    assert.equal(originalBoxes[0].checked, false);
    assert.equal(originalBoxes[1].checked, true);
    globalThis.confirm = () => false;
    find('Revalidate').onclick();
    await until(() => named('Edit proposed memory') !== change && named('Edit proposed memory'));
    assert.equal(named('Edit proposed memory').value, change.value);
    assert.equal(requests.length, 4);
    globalThis.confirm = originalConfirm;
    find('Revalidate').onclick();
    await until(() => requests.length === 5 && modal().tree.some(n => n.tag === 'ins' && n.textContent.includes('trust=strong')));
    assert.equal(modal().tree.filter(n => n.type === 'checkbox' && n.checked).length, 1);
    assert.equal(JSON.parse(requests[4][1].content).state.previousSummary.uid, 27);
    find('Close').onclick();
    await queue;
    assert.equal(data.entries[27].disable, false);
    assert.match(data.entries[27].content, /trust=steady/);
    // A failed independent check must never join the checked set.
    const writesBeforeFailure = writes.length;
    data.entries[30] = entry(30, block(4).replace('Lena', 'Moth'), 'Update for Moth');
    data.entries[31] = entry(31, block(4).replace('Lena', 'Fern'), 'Update for Fern');
    generationMode = 'combine';
    requests.length = 0;
    const mixed = find('Review memories').onclick();
    await until(() => named('Select Moth'));
    for (const name of ['Moth', 'Fern']) {
        const box = named('Select ' + name);
        box.checked = true;
        box.onchange();
    }
    find('Combine selected').onclick();
    await until(() => find('Why this draft is unavailable'));
    assert.equal(requests.length, 4);
    assert.ok(find('No validated draft. Review this character individually.'));
    const rejected = find('Moth').parent.tree.find(n => n.type === 'checkbox');
    assert.ok(rejected.disabled && !rejected.checked);
    const kept = find('Fern').parent.tree.find(n => n.type === 'checkbox');
    assert.equal(kept.disabled, false);
    kept.checked = true;
    kept.onchange();
    const invalid = named('Edit proposed memory');
    invalid.value = 'incomplete';
    invalid.oninput();
    assert.equal(find('Apply selected summaries').disabled, true);
    find('Revalidate').onclick();
    await until(() => modal().tree.some(n => n.textContent.startsWith('Check failed.')));
    assert.equal(requests.length, 4);
    assert.equal(named('Edit proposed memory').value, 'incomplete');
    assert.equal(find('Apply selected summaries').disabled, true);
    find('Discard drafts').onclick();
    await until(() => named('Select Fern'));
    assert.equal(named('Select Fern').checked, true);
    find('Close').onclick();
    await mixed;
    assert.equal(writes.length, writesBeforeFailure);
    delete globalThis.__summaryService;
});
