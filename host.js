import { canonical, hash, resolveBook } from './analysis.js';
import { delay, ensure } from './workflow.js';

export function target(c, manual) {
    return { ...resolveBook(c.extensionSettings.characterSaver, c.chatMetadata, c.characters, c.characterId, manual),
        chat: c.getCurrentChatId(), card: c.characters[c.characterId]?.avatar, group: c.groupId };
}

export async function fresh(c, book) {
    ensure(book && c.getWorldInfoNames().includes(book), 'Select an existing lorebook.');
    const response = await fetch('/api/worldinfo/get', {
        method: 'POST', headers: c.getRequestHeaders(), body: JSON.stringify({ name: book }),
        cache: 'no-store', signal: AbortSignal.timeout(10000),
    });
    ensure(response.ok, 'Cannot read the selected lorebook.');
    const data = await response.json();
    ensure(data?.entries && typeof data.entries === 'object', 'Unsupported lorebook.');
    return data;
}

export function observe(c, gate, changed, invalidate) {
    const source = c.eventSource, e = c.eventTypes;
    const coordinated = Boolean(source.makeFirst && source.makeLast && e.MESSAGE_RECEIVED
        && e.GENERATION_STARTED && e.GENERATION_ENDED && e.WORLDINFO_UPDATED);
    if (coordinated) {
        // charSaver awaits both import paths inside MESSAGE_RECEIVED on the supported host.
        source.makeFirst(e.MESSAGE_RECEIVED, () => { gate.imports++; invalidate(); });
        source.makeLast(e.MESSAGE_RECEIVED, () => { gate.imports--; changed(); });
        source.on(e.GENERATION_STARTED, (_, __, dry) => {
            if (!dry) { gate.generating = true; invalidate(); }
        });
        source.on(e.GENERATION_ENDED, () => { gate.generating = false; changed(); });
        if (e.GENERATION_STOPPED) source.on(e.GENERATION_STOPPED, () => { gate.generating = false; changed(); });
        source.on(e.WORLDINFO_UPDATED, (name, data) => { invalidate(name, data); changed(); });
    }
    source.on(e.CHAT_CHANGED, () => { invalidate(); changed(); });
    return coordinated;
}

export function hostIO({ context, scope, guard, persist, progress, read = fresh, expect = () => {},
    wait = delay, created = () => {}, verifyTimeout = 12 }) {
    const book = scope.book;
    const command = name => context().SlashCommandParser?.commands?.[name];
    const check = async (expected, name = 'setentryfield') => {
        guard();
        ensure(canonical(await read(context(), book)) === canonical(expected));
        const cached = await context().loadWorldInfo(book);
        ensure(canonical(cached) === canonical(expected), 'World Info cache differs from disk. Reload before continuing.');
        ensure(typeof command(name)?.callback === 'function', 'Review only. Required field command unavailable.');
        guard();
    };
    const set = async (uid, field, value, expected) => {
        progress(uid);
        expect(expected);
        // Invoke the registered command with literal arguments. No slash parsing or macro interpolation.
        await command('setentryfield').callback({ file: book, uid: String(uid), field }, String(value));
    };
    const metadata = data => Object.fromEntries(Object.entries(data).filter(([key]) => key !== 'entries'));
    const verifyCreate = async (before, uid) => {
        const deadline = Date.now() + verifyTimeout * 1000;
        do {
            await wait(200);
            const stored = await read(context(), book);
            const ids = Object.keys(stored.entries || {});
            const changed = canonical(metadata(stored)) !== canonical(metadata(before))
                || Object.keys(before.entries).some(id => canonical(stored.entries?.[id]) !== canonical(before.entries[id]))
                || ids.some(id => !Object.hasOwn(before.entries, id) && id !== String(uid));
            ensure(!changed, 'World Info changed during summary creation. Inspect before retrying.');
            if (stored.entries?.[uid] && ids.length === Object.keys(before.entries).length + 1) {
                const cached = await context().loadWorldInfo(book);
                if (canonical(cached) === canonical(stored)) {
                    created(stored);
                    return { uid, data: stored };
                }
            }
        } while (Date.now() < deadline);
        throw Error('Summary entry creation could not be verified. Inspect history before retrying.');
    };
    return {
        check, guard, persist,
        set,
        async field(uid, disable, expected) { await set(uid, 'disable', String(disable), expected); },
        async create(before, allocated) {
            progress('new');
            ensure(typeof command('createentry')?.callback === 'function', 'Review only. Create command unavailable.');
            const snapshot = structuredClone(before);
            const raw = await command('createentry').callback({ file: book }, '');
            const uid = Number(raw);
            ensure(Number.isSafeInteger(uid) && String(uid) === String(raw).trim() && !Object.hasOwn(snapshot.entries, uid),
                'Summary entry creation failed');
            await allocated?.(uid);
            return verifyCreate(snapshot, uid);
        },
        async verify(expected) {
            // The host debounces persistence. Never dispatch the next UID on cache acknowledgement.
            const deadline = Date.now()+verifyTimeout*1000;
            do {
                await wait(200);
                const stored = await read(context(), book);
                if (canonical(stored) === canonical(expected)) {
                    const cached = await context().loadWorldInfo(book);
                    ensure(canonical(cached) === canonical(expected),
                        'World Info cache differs from disk. Reload before continuing.');
                    return;
                }
            } while (Date.now() < deadline);
            throw Error('Save could not be verified. Inspect history before retrying.');
        },
    };
}

// Synchronous journal for interruption recovery, partitioned by a random account-local namespace.
export function journal(c) {
    const key = 'npc-reconcile-journal';
    const namespace = c.accountStorage.getItem(key) || crypto.randomUUID();
    if (!c.accountStorage.getItem(key)) c.accountStorage.setItem(key, namespace);
    const storageKey = key + ':' + namespace;
    let last = localStorage.getItem(storageKey);
    const history = JSON.parse(last || '[]');
    return { history, persist() {
        ensure(localStorage.getItem(storageKey) === last, 'History changed in another tab. Reload.');
        const value = JSON.stringify(history);
        localStorage.setItem(storageKey, value);
        last = value;
    } };
}

export function exportHistory(log, book) {
    return JSON.stringify({ exported: new Date().toISOString(), book: book || null,
        batches: log.history.filter(batch => !book || batch.book === book) }, null, 2);
}

// An observed edit permanently revokes ownership unless a newer verified summary batch owns the disable.
export async function invalidateEdited(log, book, data) {
    let dirty = false;
    for (const [batchIndex, batch] of log.history.entries()) {
        if (batch.book !== book) continue;
        for (const item of batch.items) {
            if (item.status !== 'verified') continue;
            const entry = data.entries[item.uid], fingerprint = entry ? await hash(entry) : null;
            if (item.operation === 'create') {
                if (entry?.disable === false && item.activated && fingerprint === item.activated) continue;
                const superseded = entry?.disable === true && log.history.slice(batchIndex + 1).some(other =>
                    other.book === book && other.kind === 'summary' && other.items.some(candidate =>
                        candidate.uid === item.uid && candidate.operation === 'disable'
                        && candidate.status === 'verified' && candidate.disabled === fingerprint));
                if (superseded) { item.status = 'superseded'; dirty = true; continue; }
            } else if (entry?.disable === true && fingerprint === item.disabled) continue;
            item.status = 'changed externally';
            dirty = true;
        }
    }
    if (dirty) log.persist();
}

// Resolve the active chat tokenizer, never the character estimate or padded chat count.
export function exactTokenizer(api) {
    const unavailable = 'Optimize requires a SillyTavern tokenizer with verifiable token IDs and exact decoding.';
    function identity() {
        const { tokenizerId: id, tokenizerKey: key, tokenizerName: name } = api.getFriendlyTokenizerName();
        ensure(Number.isSafeInteger(id) && key && name && api.tokenizers[key.toUpperCase()] === id
            && (api.ENCODE_TOKENIZERS.includes(id) || id === api.tokenizers.OPENAI || id === api.tokenizers.GPT2),
        unavailable);
        return { id, key, name };
    }
    const selected = identity();
    const check = () => ensure(canonical(identity()) === canonical(selected), 'Tokenizer changed. Run Optimize again.');
    return {
        name: selected.name, check,
        count(text) {
            check();
            const ids = api.getTextTokens(selected.id, text);
            ensure(Array.isArray(ids) && ids.length > 0
                && Array.from(ids).every(id => Number.isSafeInteger(id) && id >= 0)
                && api.decodeTextTokens(selected.id, ids)?.text === text, unavailable);
            check();
            return ids.length;
        },
    };
}
