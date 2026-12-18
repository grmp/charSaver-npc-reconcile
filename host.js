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

export function hostIO({ context, scope, guard, persist, progress, read = fresh, expect = () => {}, verifyTimeout = 12 }) {
    const book = scope.book;
    const command = () => context().SlashCommandParser?.commands?.setentryfield;
    const check = async expected => {
        guard();
        ensure(canonical(await read(context(), book)) === canonical(expected));
        const cached = await context().loadWorldInfo(book);
        ensure(canonical(cached) === canonical(expected), 'World Info cache differs from disk. Reload before continuing.');
        ensure(typeof command()?.callback === 'function', 'Review only. Single-field command unavailable.');
        guard();
    };
    return {
        check, guard, persist,
        async field(uid, disable, expected) {
            progress(uid);
            expect(expected);
            // Invoke the registered command with literal arguments. No slash parsing or macro interpolation.
            await command().callback({ file: book, uid: String(uid), field: 'disable' }, String(disable));
        },
        async verify(expected) {
            // The host debounces persistence. Never dispatch the next UID on cache acknowledgement.
            const deadline = Date.now()+verifyTimeout*1000;
            do {
                await delay(200);
                const stored = await read(context(), book);
                if (canonical(stored) === canonical(expected)) return;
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

// A later edit invalidates ownership even if the user subsequently reverses that edit.
export async function invalidateEdited(log, book, data) {
    let dirty = false;
    for (const batch of log.history) {
        if (batch.book !== book) continue;
        for (const item of batch.items) {
            if (item.status !== 'verified') continue;
            const entry = data.entries[item.uid];
            if (entry?.disable === true && await hash(entry) === item.disabled) continue;
            item.status = 'changed externally';
            dirty = true;
        }
    }
    if (dirty) log.persist();
}
