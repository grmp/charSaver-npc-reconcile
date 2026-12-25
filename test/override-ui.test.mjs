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
    setAttribute(key, value) { this.attributes[key] = value; }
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
const stamp = minute => '2025-01-01T10:0' + minute;
const cleanBlock = (minute, trust = 'high') => '<npc_update name="Lena" timestamp="' + stamp(minute) + '">\n'
    + '- Relationships=\n  - Marcus= role=partner; trust=' + trust + '\n'
    + '- Beliefs= Synthetic preserved fact\n</npc_update>';
const malformedBlock = () => '<npc_update name="Lena" timestamp="' + stamp(1) + '">\n'
    + '- Relationships=\n  - Marcus= role=partner; trust=low\n  - broken row\n'
    + '- Beliefs= Keep this qualification\n</npc_update>';
const entry = (uid, content, order) => ({ uid, content, order, depth: 4, probability: order,
    comment: uid ? 'Update #' + uid + ' for Lena' : 'Profile', disable: false, key: ['Lena'] });
const fixture = () => ({ entries: {
    0: entry(0, '<npc name="Lena">Synthetic profile</npc>', 0),
    1: entry(1, malformedBlock(), 1),
    2: entry(2, cleanBlock(2), 2),
} });
let data = fixture(), shareData = false, repairNextGeneration = false;
const snapshot = () => shareData ? data : structuredClone(data);
const storage = new Map(), warnings = [], confirmations = [], requests = [], writes = [], observedStates = [];
const parseArray = value => {
    try {
        const parsed = JSON.parse(value);
        if (Array.isArray(parsed)) return parsed.map(String);
    } catch {}
    return value.split(',').map(item => item.trim()).filter(Boolean);
};
const c = {
    extensionSettings: { npcReconcile: { savedKey: 'dummy', summaryProfile: 'p1', summaryTokens: 100,
        summaryTimeout: 1, summaryInputLimit: 120000, entryOrder: 2, entryDepth: 4,
        entryPosition: 0, entryRole: 0, entryOutletName: '' }, connectionManager: { profiles: [
        { id: 'p1', name: 'Synthetic profile', api: 'openai', mode: 'cc' },
    ] }, disabledExtensions: [] },
    chatMetadata: { characterSaverWorld: 'Example' }, characters: [], eventSource,
    eventTypes: new Proxy({}, { get: (_, key) => key }), getCurrentChatId: () => 'Chat',
    getWorldInfoNames: () => ['Example'], getRequestHeaders: () => ({}),
    loadWorldInfo: async () => snapshot(), saveSettingsDebounced() {},
    accountStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    SlashCommandParser: { commands: {
        createentry: { callback: async args => {
            assert.equal(args.file, 'Example');
            assert.ok(input.disabled && modal());
            const uid = Math.max(0, ...Object.keys(data.entries).map(Number)) + 1;
            data.entries[uid] = { uid, content: '', comment: '', disable: false, key: [], order: 100, depth: 4,
                position: 0, role: 0, outletName: '', probability: 100 };
            writes.push(['create', uid]);
            await eventSource.emit('WORLDINFO_UPDATED', 'Example', data);
            return String(uid);
        } },
        setentryfield: { callback: async (args, value) => {
            assert.equal(args.file, 'Example');
            assert.ok(input.disabled && modal());
            const target = data.entries[args.uid], decoded = String(value).replace(/\\([{}|])/g, '$1');
            if (args.field === 'disable') target.disable = decoded === 'true';
            else if (typeof target[args.field] === 'number') target[args.field] = Number(decoded);
            else if (Array.isArray(target[args.field])) target[args.field] = parseArray(decoded);
            else target[args.field] = decoded;
            writes.push(['set', Number(args.uid), args.field, decoded]);
            await eventSource.emit('WORLDINFO_UPDATED', 'Example', data);
        } },
    } },
};
async function until(predicate) {
    for (let index = 0; index < 800; index++) {
        if (predicate()) return;
        await sleep(5);
    }
    assert.fail('Timed out waiting for override UI. ' + warnings.join(', '));
}
const draftButton = () => find('Draft with selected settings');
const activationSelector = () => body.tree.find(element =>
    element.attributes['aria-label'] === 'Activation template for Lena');
const rawCheckbox = () => body.tree.find(element => element.rawTarget?.blockId === '1:0');
async function selectCombinedOverrides() {
    await until(() => find('NPC summaries'));
    find('NPC summaries').onclick();
    await until(() => activationSelector() && rawCheckbox());
    assert.equal(find('Create summary').disabled, true);

    rawCheckbox().checked = true;
    rawCheckbox().onchange();
    assert.equal(draftButton().disabled, true, 'Raw-only selection must not bypass the activation conflict');
    activationSelector().value = '2';
    activationSelector().onchange();
    assert.equal(draftButton().disabled, false);

}

test('combined overrides repair format with approval and scope the post-apply scan', async () => {
    registerHooks({ resolve(specifier, context, next) {
        if (specifier === '../../../../script.js')
            return { shortCircuit: true, url: 'data:text/javascript,export const isGenerating=()=>false' };
        if (specifier === '../../shared.js')
            return { shortCircuit: true, url: 'data:text/javascript,export const ConnectionManagerRequestService=globalThis.__overrideService;' };
        return next(specifier, context);
    } });
    globalThis.__overrideService = {
        getSupportedProfiles: () => [{ id: 'p1', name: 'Synthetic profile', api: 'openai', mode: 'cc' }],
        sendRequest: async (profileId, messages) => {
            assert.equal(profileId, 'p1');
            requests.push(messages);
            if (messages[0].content.startsWith('Create a semantically lossless')) {
                const { state } = JSON.parse(messages[1].content);
                observedStates.push(state);
                assert.equal(state.approvedRawOverrides.length, 1);
                assert.equal(state.approvedRawOverrides[0].blockId, '1:0');
                const flagged = state.updates.find(update => update.uid === 1);
                assert.equal(flagged.content, malformedBlock());
                assert.equal(flagged.unparsed, true);
                assert.ok(flagged.issues.some(issue => issue.code === 'malformed-relationship'
                    && issue.rawOverride?.kind === 'malformed-raw' && issue.originalCategory === 'structure'));
                const value = { content: cleanBlock(2), warnings: [],
                    coverage: state.coverageIds.map(id => ({ id, disposition: 'preserved', reason: 'Synthetic evidence' })) };
                if (repairNextGeneration) {
                    repairNextGeneration = false;
                    value.content = value.content.replace('trust=high', 'trust=');
                }
                return { content: JSON.stringify(value), usage: { input_tokens: 10, output_tokens: 5 } };
            }
            if (messages[0].content.startsWith('Repair the proposed NPC summary')) {
                const { state, invalidProposal, error } = JSON.parse(messages[1].content);
                assert.match(error, /Malformed property/);
                assert.match(invalidProposal, /trust=/);
                return { content: JSON.stringify({ content: cleanBlock(2), warnings: [],
                    coverage: state.coverageIds.map(id => ({ id, disposition: 'preserved', reason: 'Synthetic evidence' })) }),
                usage: { input_tokens: 10, output_tokens: 5 } };
            }
            assert.ok(messages[0].content.startsWith('Independently validate'));
            return { content: JSON.stringify({ valid: true, issues: [] }),
                usage: { input_tokens: 10, output_tokens: 2 } };
        },
    };
    Object.assign(globalThis, { document, Option: class extends Element {
        constructor(name, value) { super('option'); this.textContent = name; this.value = value; }
    }, SillyTavern: { getContext: () => c }, confirm: message => { confirmations.push(message); return true; },
    toastr: { info() {}, warning: message => warnings.push(message) },
    localStorage: { ...c.accountStorage, getItem: key => storage.get(key) ?? null },
    fetch: async url => {
        assert.equal(url, '/api/worldinfo/get');
        return { ok: true, json: async () => snapshot() };
    } });
    Object.defineProperty(navigator, 'locks', { value: { request: (_, __, fn) => fn({}) }, configurable: true });
    await import('../index.js');
    await eventSource.emit('APP_READY');
    await until(() => find('Summary connection · Configured'));

    data.entries[3] = entry(3, malformedBlock().replace('name="Lena"', 'name="Other"'), 3);
    data.entries[4] = entry(4, cleanBlock(2).replace('name="Lena"', 'name="Other"'), 4);
    const unrelatedContent = data.entries[3].content;
    const run = find('Scan now').onclick();
    await selectCombinedOverrides();
    repairNextGeneration = true;
    draftButton().onclick();
    await until(() => find('Apply summary'));
    assert.equal(requests.length, 3);
    assert.ok(confirmations.some(message => message.includes('2 additional paid requests')
        && message.includes('Malformed property') && message.includes('format repair')));
    assert.equal(writes.length, 0);
    assert.equal(data.entries[1].disable, false);
    assert.equal(data.entries[2].disable, false);
    assert.equal(data.entries[1].order, 1);
    assert.equal(data.entries[2].order, 2);
    assert.ok(confirmations.some(message => message.includes('Overwrite the activation template')
        && message.includes('UID 2')));
    assert.ok(confirmations.some(message => message.includes('malformed relationship blocker')
        && message.includes('UID 1 block 1:0') && message.includes('Source text')));
    assert.ok(modal().tree.some(element => element.textContent.startsWith('Raw-evidence overrides:')));
    assert.ok(modal().tree.some(element => element.textContent.startsWith('Activation override:')));
    const originalContent = [data.entries[1].content, data.entries[2].content];
    find('Apply summary').onclick();
    await until(() => find('Update summary') && modal());
    const uid = Number(writes.find(write => write[0] === 'create')[1]);
    assert.equal(data.entries[uid].comment, summaryComment('Lena'));
    assert.equal(data.entries[uid].disable, false);
    assert.equal(data.entries[uid].order, 2);
    assert.deepEqual(data.entries[uid].key, ['Lena']);
    assert.equal(data.entries[1].disable, true);
    assert.equal(data.entries[2].disable, true);
    assert.equal(data.entries[1].order, 1);
    assert.equal(data.entries[2].order, 2);
    assert.deepEqual([data.entries[1].content, data.entries[2].content], originalContent);
    assert.equal(data.entries[3].content, unrelatedContent);
    assert.equal(data.entries[3].disable, false);
    assert.ok(confirmations.some(message => message.includes('Activation override for the new summary only')
        && message.includes('Raw-evidence overrides used for generation only')));
    const journalKey = [...storage.keys()].find(key => key.startsWith('npc-reconcile-journal:'));
    const journal = JSON.parse(storage.get(journalKey)), batch = journal.at(-1);
    assert.equal(batch.status, 'complete');
    assert.deepEqual(batch.activationOverride, { kind: 'activation-template', uid: 2, confirmed: true });
    assert.deepEqual(batch.rawOverrides, [{ kind: 'malformed-raw', uid: 1, blockId: '1:0', confirmed: true }]);
    assert.doesNotMatch(JSON.stringify(batch), /broken row|Keep this qualification/);
    assert.equal(requests.length, 3);
    assert.deepEqual(warnings, []);
    assert.ok(input.disabled && form.inert && modal());
    find('Close / cancel').onclick();
    await run;
    assert.ok(!input.disabled && !form.inert && !modal());

    data = fixture();
    shareData = true;
    storage.clear();
    warnings.length = confirmations.length = requests.length = writes.length = observedStates.length = 0;
    const staleRun = find('Scan now').onclick();
    await selectCombinedOverrides();
    draftButton().onclick();
    await until(() => find('Apply summary'));
    assert.equal(requests.length, 2);
    data.entries[1].content = cleanBlock(1, 'low');
    find('Apply summary').onclick();
    await staleRun;
    assert.equal(writes.length, 0);
    assert.equal(requests.length, 2);
    assert.equal(data.entries[1].disable, false);
    assert.equal(data.entries[2].disable, false);
    assert.ok(warnings.some(message => message.includes('Invalid raw summary override')), warnings.join(', '));
    assert.ok(!modal() && !input.disabled && !form.inert);
    delete globalThis.__overrideService;
});
