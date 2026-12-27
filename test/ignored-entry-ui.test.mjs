import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { questions } from '../decision.js';

class Element {
    constructor(tag) {
        this.tag = tag;
        this.children = [];
        this.value = this.textContent = '';
        this.inert = this.disabled = false;
    }
    append(child) { this.children.push(child); child.parent = this; }
    add(child) { this.append(child); }
    replaceChildren(...children) {
        this.children = [];
        for (const child of children) this.append(child);
    }
    remove() { this.parent.children = this.parent.children.filter(child => child !== this); }
    addEventListener() {}
    setAttribute() {}
    showModal() { this.open = true; }
    get tree() { return [this, ...this.children.flatMap(child => child.tree)]; }
}

const body = new Element('body'), form = new Element('form'), input = new Element('textarea');
body.append(form); form.append(input);
const find = text => body.tree.find(element => element.textContent === text);
const ui = { body, createElement: tag => new Element(tag),
    querySelector: selector => selector === '#send_textarea' ? input : body,
    querySelectorAll: () => [form, input], addEventListener() {}, removeEventListener() {} };
const events = {};
const eventSource = {
    on(key, handler) { (events[key] ??= []).push(handler); },
    makeFirst(key, handler) { (events[key] ??= []).unshift(handler); },
    makeLast(key, handler) { this.on(key, handler); },
    async emit(key, ...args) { for (const handler of events[key] || []) await handler(...args); },
};
const entry = (uid, content, extra = {}) => ({ uid, content, disable: false,
    key: ['Lena'], comment: 'Entry ' + uid, ...extra });
const update = minute => '<npc_update name="Lena" timestamp="2025-01-01T10:0' + minute + '">\n'
    + '- Relationships=\n  - Marcus= trust=' + minute + '\n</npc_update>';
const data = { entries: { 0: entry(0, '<npc name="Lena">Original Cast</npc>', { comment: 'Cast' }) } };
for (let uid = 1; uid <= 3; uid++) data.entries[uid] = entry(uid, update(uid));
const storage = new Map(), notices = [], warnings = [];
let assessments = 0;
const c = {
    extensionSettings: { npcReconcile: { auto: true, paid: true, interval: 1, recent: 2,
        scheduling: 2, savedKey: 'dummy' } },
    chatMetadata: { characterSaverWorld: 'Example' }, characters: [],
    chat: [{ is_system: false }], eventSource, eventTypes: new Proxy({}, { get: (_, key) => key }),
    getCurrentChatId: () => 'Chat', getWorldInfoNames: () => ['Example'],
    getRequestHeaders: () => ({}), loadWorldInfo: async () => structuredClone(data), saveSettingsDebounced() {},
    accountStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    SlashCommandParser: { commands: { setentryfield: { callback: async () => {
        throw Error('Unexpected write');
    } } } },
};
async function until(predicate) {
    for (let index = 0; index < 300; index++) {
        if (predicate()) return;
        await sleep(10);
    }
    assert.fail('Timed out waiting for UI. ' + warnings.join(', '));
}
const candidateNotices = () => notices.filter(text => text.includes('structural candidates'));

test('ignored-entry edits preserve reuse and model changes invalidate in-flight caches', async () => {
    registerHooks({ resolve(specifier, context, next) {
        if (specifier === '../../../../script.js')
            return { shortCircuit: true, url: 'data:text/javascript,export const isGenerating=()=>false' };
        return next(specifier, context);
    } });
    Object.assign(globalThis, {
        document: ui,
        Option: class extends Element {
            constructor(name, value) { super('option'); this.textContent = name; this.value = value; }
        },
        SillyTavern: { getContext: () => c }, confirm: () => true,
        toastr: { info: text => notices.push(text), warning: text => warnings.push(text) },
        localStorage: { ...c.accountStorage, getItem: key => storage.get(key) ?? null },
        fetch: async (url, params) => {
            if (url === '/api/worldinfo/get') return { ok: true, json: async () => structuredClone(data) };
            assessments++;
            return { ok: true, json: async () => ({ answers: Object.fromEntries(Object.keys(questions).map(key =>
                [key, { type: 'noul', noul: key === 'fullySuperseded' ? 1 : 0 }])) }) };
        },
    });
    Object.defineProperty(navigator, 'locks', { value: { request: (_, __, fn) => fn({}) }, configurable: true });
    await import('../index.js');
    await eventSource.emit('APP_READY');
    await sleep(1200);
    c.chat.push({ is_system: false });
    await eventSource.emit('CHAT_CHANGED');
    await until(() => assessments === 1 && candidateNotices().length === 1);

    data.entries[0].content = '<npc name="Lena">Changed Cast</npc>';
    await eventSource.emit('WORLDINFO_UPDATED', 'Example', data);
    c.chat.push({ is_system: false });
    await eventSource.emit('CHAT_CHANGED');
    await sleep(1400);
    assert.equal(assessments, 1);
    assert.equal(candidateNotices().length, 1);

    data.entries[0].comment = 'Changed Cast comment';
    await eventSource.emit('WORLDINFO_UPDATED', 'Example', data);
    const run = find('Review memories').onclick();
    await until(() => find('Review updates'));
    find('Review updates').onclick();
    await until(() => find('Clear selection')?.hidden === false);
    assert.equal(find('Deactivate selected').disabled, false);
    assert.equal(assessments, 1);
    find('Close').onclick();
    await run;

    const historyKey = 'npc-reconcile-journal:' + storage.get('npc-reconcile-journal');
    storage.set(historyKey, JSON.stringify([{ book: 'Example', kind: 'summary', status: 'interrupted', items: [] }]));
    data.entries[1].key = ['Changed update'];
    c.chat.push({ is_system: false });
    await eventSource.emit('CHAT_CHANGED');
    await until(() => body.tree.some(element => element.textContent.startsWith('Assessment paused.')));
    assert.equal(assessments, 1);
    storage.delete(historyKey);
    await eventSource.emit('WORLDINFO_UPDATED', 'Example', data);
    c.chat.push({ is_system: false });
    await eventSource.emit('CHAT_CHANGED');
    await until(() => assessments === 2);
    await until(() => candidateNotices().length === 2);

    const originalDigest = crypto.subtle.digest.bind(crypto.subtle);
    let releaseDigest, pauseDigest = true;
    crypto.subtle.digest = async (algorithm, bytes) => {
        let value;
        try { value = JSON.parse(new TextDecoder().decode(bytes)); } catch {}
        if (pauseDigest && Array.isArray(value) && value[0] === '6.4' && value[1] === 4 && Array.isArray(value[2])) {
            pauseDigest = false;
            await new Promise(resolve => { releaseDigest = resolve; });
        }
        return originalDigest(algorithm, bytes);
    };
    try {
        c.chat.push({ is_system: false });
        await eventSource.emit('CHAT_CHANGED');
        await until(() => typeof releaseDigest === 'function');
        const model = body.tree.find(element => element.type === 'text');
        model.value = 'other-model';
        model.onchange();
        c.extensionSettings.npcReconcile.auto = false;
        releaseDigest();
        await until(() => body.tree.some(element => element.textContent === 'Scan unavailable. Check selection and connection.'));
        const manual = find('Review memories').onclick();
        await until(() => find('Review updates'));
        find('Review updates').onclick();
        await until(() => find('Check for redundant memories') || find('Recheck memories')
            || find('Select eligible')?.hidden === false);
        assert.equal(find('Select eligible')?.hidden === false, false);
        assert.equal(find('Clear selection')?.hidden === false, false);
        find('Close').onclick();
        await manual;
    } finally {
        releaseDigest?.();
        crypto.subtle.digest = originalDigest;
        c.extensionSettings.npcReconcile.auto = false;
    }
    assert.deepEqual(warnings, []);
});
