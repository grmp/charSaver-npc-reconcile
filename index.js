import { isGenerating } from '../../../../script.js';
import { analyze, canonical, hash } from './analysis.js';
import { connection, assess } from './decision.js';
import { exportHistory, fresh, hostIO, invalidateEdited, journal, observe, target } from './host.js';
import { apply, carryDecisions, createBatch, eligible, emptyAssessment, ensure, evaluate, Gate, lockChat, chatScanDecision, parseAssessment, pruneAssessment, recordAssessment, restorable, selectionRequestLimit, selectionSets, serializeAssessment, settleSelection } from './workflow.js';

import { button, el, renderReview } from './review.js';

const context = () => SillyTavern.getContext();
const gate = new Gate();
const notify = message => toastr.info(message, 'NPC Reconcile', { escapeHtml: true });
const fail = error => toastr.warning(error.name === 'AbortError' ? 'Task stopped.' :
    error.constructor === Error ? error.message : 'Operation failed. Check connection and history.',
'NPC Reconcile', { escapeHtml: true });
const scopeLabel = s => (s.book || 'No lorebook selected') + ' · ' + s.scope
    + ' — Changes may affect every chat sharing this lorebook.';
const usage = d => d.ms == null ? '' : ' · ' + d.ms + ' ms · ' + (d.usage ?
    'Provider tokens (in/out) ' + d.usage.join('/') : 'Usage unavailable');

function start() {
    const c = context();
    const settings = c.extensionSettings.npcReconcile ??= {};
    const defaults = { auto: false, paid: false, interval: 10, recent: 2, verifyTimeout: 12,
        endpoint: 'http://127.0.0.1:8787/v1/systemone', model: 'jev-latest', timeout: 15 };
    for (const [k,v] of Object.entries(defaults)) settings[k] ??= v;
    let key = settings.savedKey || '', timer, active, cached, lastNotice = '', revision = 0;
    let assessed = parseAssessment(settings.assessedCache);
    const save = () => context().saveSettingsDebounced();
    const persistAssessment = () => { settings.assessedCache = serializeAssessment(assessed); save(); };
    const clearAssessment = () => { assessed = null; persistAssessment(); };
    const recorder = book => async group => {
        assessed ??= emptyAssessment(book);
        await recordAssessment(assessed, book, group);
        persistAssessment();
    };
    // The interval switched from lorebook blocks to chat messages; reset inherited values once.
    if (settings.scheduling !== 2) {
        settings.scheduling = 2;
        settings.interval = defaults.interval;
        settings.chatScanCounts = {};
        save();
    }
    const idle = () => !isGenerating() && !gate.imports && !gate.generating;
    const config = () => connection({ ...settings, key });
    const panel = el(document.querySelector('#extensions_settings2') || document.querySelector('#extensions_settings'), 'div', '', 'inline-drawer');
    panel.id = 'npc-reconcile-panel';
    const heading = el(panel, 'div', '', 'inline-drawer-toggle inline-drawer-header');
    el(heading, 'b', 'NPC Reconcile');
    el(heading, 'div', '', 'inline-drawer-icon fa-solid fa-circle-chevron-down down');
    const body = el(panel, 'div', '', 'inline-drawer-content');
    const overview = el(body, 'div', '', 'nr-overview');
    el(overview,'small','Review lorebook');
    const scopeInfo = el(overview, 'strong');
    const scopeHelp = el(overview, 'div', '', 'nr-help');
    const selector = el(overview, 'select', '', 'text_pole');
    selector.setAttribute('aria-label', 'Manual review lorebook');
    function refresh() {
        const previous = selector.value;
        selector.replaceChildren(new Option('Follow charSaver', ''));
        for (const name of context().getWorldInfoNames()) selector.add(new Option(name, name));
        if (previous) selector.value = previous;
        const scope = target(context(), selector.value);
        scopeInfo.textContent = scope.book || 'Choose a lorebook below';
        scopeHelp.textContent = scope.book ? scope.scope + ' · Changes affect all chats sharing this book.' : 'No book is assigned to this chat.';
        scanButton.disabled = historyButton.disabled = !scope.book;
    }
    selector.onchange = refresh;
    heading.addEventListener('click', refresh);
    el(overview, 'p', 'Scan locally, check candidates with the assessment model, then choose what to deactivate. Chat stays locked during review.', 'nr-help');
    const launch = el(overview, 'div', '', 'nr-actions');
    const scanButton = button(launch, 'Scan now', () => manual(false), 'nr-primary');
    const historyButton = button(launch, 'Reconciliation history', () => manual(true));
    refresh();
    const status = el(body, 'div', '', 'nr-help');
    status.setAttribute('role','status');
    const manager = el(body,'details');
    const setup = el(manager,'summary');
    el(manager,'p','A key is required only for assessment checks. Leave it unsaved to use it in this tab only.', 'nr-help');
    const rules = el(body,'details');
    el(rules,'summary','Scan settings & automation');
    el(rules,'p','Automatic scans follow charSaver after every N chat messages. They never deactivate entries.', 'nr-help');
    function configured() {
        try { config(); return true; } catch { return false; }
    }
    function updateSetup() {
        setup.textContent = 'Assessment connection · ' + (configured() ? 'Configured' : 'Setup needed');
    }
    function field(parent, name, label, type, min = 1, max = Infinity) {
        const wrap = el(parent, 'label', '', 'nr-field');
        el(wrap, 'span', label);
        const input = el(wrap, 'input');
        input.type = type;
        if (type === 'checkbox') input.checked = settings[name];
        else {
            input.className = 'text_pole';
            input.value = settings[name] ?? '';
            input.autocomplete = 'off';
            if (type === 'number') input.min = String(min);
        }
        input.onchange = () => {
            if (type === 'number' && (!Number.isSafeInteger(input.valueAsNumber) || input.valueAsNumber < min
                || input.valueAsNumber > max)) {
                input.value = settings[name]; return;
            }
            if (name === 'paid' && input.checked && !confirm('Send NPC evidence to the configured provider automatically? This may incur charges.'))
                input.checked = false;
            if (name === 'endpoint') clearKey();
            settings[name] = type === 'checkbox' ? input.checked : type === 'number' ? input.valueAsNumber : input.value.trim();
            if (name === 'endpoint' || name === 'model') { clearAssessment(); lastNotice = ''; }
            revision++; cached = null;
            updateSetup(); save(); defer();
        };
        return input;
    }
    field(rules, 'auto', 'Automatic local scans (charSaver selection)', 'checkbox');
    field(rules, 'interval', 'Chat messages between scans', 'number');
    field(rules, 'recent', 'Protect newest blocks', 'number', 0);
    field(rules, 'paid', 'Allow automatic paid assessments', 'checkbox');
    field(manager, 'endpoint', 'Endpoint', 'url');
    field(manager, 'model', 'Model', 'text');
    field(manager, 'timeout', 'Timeout (seconds)', 'number', 1, 600);
    field(manager, 'verifyTimeout', 'Save verification timeout (seconds)', 'number', 1, 60);
    const password = field(manager, 'password', 'API key', 'password');
    password.placeholder = key ? 'Saved for this account' : 'Session only';
    password.onchange = null;
    password.oninput = () => { key = password.value; updateSetup(); revision++; cached = null; lastNotice = ''; };
    function clearKey() {
        key = password.value = '';
        password.placeholder = 'Session only';
        delete settings.savedKey; updateSetup();
        revision++; cached = null; lastNotice = ''; save();
    }
    const connectionActions = el(manager,'div','','nr-actions');
    button(connectionActions, 'Save key', () => {
        try {
            config();
            if (!confirm('Store this key in account settings? It is readable by other extensions and may appear in backups.')) return;
            settings.savedKey = key.trim(); save(); password.value = ''; password.placeholder = 'Saved for this account';
        } catch (e) { fail(e); }
    });
    button(connectionActions, 'Clear key', clearKey);
    button(connectionActions, 'Test connection', async () => {
        if (!confirm('Send one potentially paid synthetic request?')) return;
        try {
            const d = await assess(config(), { test: 'Synthetic connectivity check. No real NPC.' });
            notify((Object.keys(d.scores).length === 6 ? 'Connected' : d.reason) + usage(d));
        } catch (e) { fail(e); }
    });
    updateSetup();
    function defer() {
        clearTimeout(timer);
        timer = setTimeout(background, 1000);
    }
    let audit = Promise.resolve();
    const coordinated = observe(c, gate, defer, (name, data) => {
        const ownSave = active?.writing && name === active.scope.book && data?.entries
            && canonical(data) === active.expected;
        if (!ownSave && name && data?.entries && context().accountStorage?.getItem('npc-reconcile-journal')) {
            const log = journal(context());
            // Skip cloning and hashing while no verified history exists for this book.
            if (log.history.some(batch => batch.book === name && batch.items.some(item => item.status === 'verified'))) {
                const snapshot = structuredClone(data);
                audit = audit.then(() => invalidateEdited(log, name, snapshot)).catch(() => {
                    status.textContent = 'History check failed. Review changes manually.';
                });
            }
        }
        if (!name || name === active?.scope.book) {
            if (!ownSave) active?.controller.abort();
        }
        if (!name || cached?.book === name) cached = null;
        if (!name) refresh();
    });
    if (!coordinated) status.textContent = 'Review only. Cannot monitor importer activity.';
    defer();

    function session(scope) {
        const controller = new AbortController();
        const version = revision;
        const task = { scope, controller, writing: false };
        task.guard = () => {
            controller.signal.throwIfAborted();
            ensure(idle() && version === revision && canonical(target(context(), scope.scope === 'Manual' ? scope.book : '')) === canonical(scope));
        };
        task.check = async () => {
            task.guard();
            ensure(canonical(await fresh(context(), scope.book)) === canonical(task.data));
            task.guard();
        };
        return task;
    }

    async function background() {
        if (!settings.auto) return;
        if (gate.busy || !idle()) return defer();
        const scope = target(context());
        const chat = context().chat;
        if (!scope.book || !scope.chat || !Array.isArray(chat)) return;
        const id = await hash([scope.chat, scope.card, scope.group, scope.book]);
        if (canonical(scope) !== canonical(target(context())) || chat !== context().chat || !settings.auto) return;
        const counts = settings.chatScanCounts ??= {};
        const { count, due, reset } = chatScanDecision(chat, counts[id], settings.interval);
        if (reset) {
            counts[id] = count;
            save();
            return;
        }
        if (!due) return;
        // Record the attempt so repeated host events do not retry an expensive scan immediately.
        counts[id] = count;
        save();
        try {
            await gate.run(async () => {
                const task = active = session(scope);
                task.data = await fresh(context(), scope.book);
                task.guard();
                const fingerprint = await hash(task.data);
                const scan = analyze(task.data, settings.recent);
                // Reuse earlier assessment results for NPCs whose entries and candidate set did not change.
                await carryDecisions(assessed?.book === scope.book ? assessed : null, scan);
                const pending = scan.groups.filter(group => group.candidates.some(row => !row.decision));
                if (pending.length && settings.paid && key) {
                    const record = recorder(scope.book);
                    for (const group of pending) await evaluate(group, group.candidates, config(), task.controller.signal,
                        () => task.guard(), () => { status.textContent = 'Assessing pending candidates…'; }, undefined, { record });
                    // One full verification per pass; host events abort the task on any book change.
                    await task.check();
                    pruneAssessment(assessed, scope.book, scan);
                    persistAssessment();
                }
                if (settings.paid && key) cached = { book: scope.book, fingerprint, scan, scope };
                task.guard();
                const candidates = scan.groups.reduce((n, group) => n + group.candidates.length, 0);
                if (candidates && fingerprint + ':' + candidates !== lastNotice) {
                    lastNotice = fingerprint + ':' + candidates;
                    notify(candidates + ' structural candidates. Open Scan now to review.');
                }
                status.textContent = scan.invalid.length ? 'Unresolved entries (UID '
                    + scan.invalid.map(row => row.entry.uid).join(', ') + ') protect this book. Open Scan now to review.'
                    : candidates ? candidates + ' pending structural candidates' : '';
            });
        } catch (error) { if (error.name !== 'AbortError') status.textContent = 'Scan unavailable. Check selection and connection.'; }
        finally { active = null; }
    }

    async function manual(historyMode) {
        try {
            await gate.run(async () => {
                const scope = target(context(), selector.value);
                ensure(scope.book, 'Select an existing lorebook.');
                const wait = new AbortController();
                status.textContent = 'Waiting for generation and importer…';
                const cancel = button(body, 'Cancel wait', () => wait.abort());
                try { await gate.wait(idle, wait.signal); }
                finally { cancel.remove(); status.textContent = ''; }
                const task = active = session(scope);
                const release = lockChat(document);
                const dialog = el(document.body, 'dialog');
                dialog.id = 'npc-reconcile-task';
                try {
                    for (const event of ['keydown', 'keyup', 'keypress'])
                        dialog.addEventListener(event, e => e.stopPropagation());
                    const header = el(dialog, 'header');
                    const cancelTask = () => {
                        if (task.writing) {
                            task.stopAfterCurrent = true;
                            label.textContent = 'Stopping after verification…';
                        } else task.controller.abort();
                    };
                    button(header, 'Close / cancel', cancelTask);
                    el(header, 'small', 'NPC Reconcile · Chat locked');
                    dialog.setAttribute('aria-label','NPC Reconcile');
                    el(header, 'div', scopeLabel(scope), 'nr-scope');
                    const steps = el(header, 'div', '', 'nr-steps');
                    const label = el(header, 'div', 'Reading lorebook…', 'nr-guide');
                    label.setAttribute('role','status');
                    const progress = el(header, 'progress');
                    const main = el(dialog, 'main'), footer = el(dialog, 'footer');
                    dialog.oncancel = event => { event.preventDefault(); cancelTask(); };
                    dialog.showModal();
                    task.data = await fresh(context(), scope.book);
                    task.guard();
                    const scan = cached && canonical(cached.scope) === canonical(scope) && cached.fingerprint === await hash(task.data)
                        ? structuredClone(cached.scan) : analyze(task.data, settings.recent);
                    cached = null;
                    await audit;
                    let log;
                    try {
                        log = journal(context());
                        await invalidateEdited(log, scope.book, task.data);
                    } catch { log = null; }
                    const writable = coordinated && log && navigator.locks && context().SlashCommandParser?.commands?.setentryfield?.callback
                        && document.querySelector('#send_textarea');
                    await review({ task, scan, log, writable, historyMode, main, footer, steps, label, progress });
                } finally {
                    task.controller.abort();
                    dialog.remove(); release(); active = null;
                }
            });
        } catch (error) {
            if (error.name === 'AbortError') notify('Task stopped. Check history for any changes already dispatched.');
            else fail(error);
        }
    }

    async function review({ task, scan, log, writable, historyMode, main, footer, steps, label, progress }) {
        const { scope, controller, data } = task;
        const signal = controller.signal;
        let notice = '';
        function step(current) {
            steps.replaceChildren();
            if (historyMode) return;
            if (current === 3) {
                el(steps,'span','✓ Local scan complete · No eligible entries','nr-done');
                return;
            }
            ['Local scan','Assessment','Select & confirm'].forEach((name,i) => {
                const node = el(steps,'span',(i < current ? '✓' : i+1) + '  ' + name,
                    i < current ? 'nr-done' : i === current ? 'nr-active' : '');
                if (i === current) node.setAttribute('aria-current','step');
            });
        }
        const pending = () => scan.groups.filter(g=>g.profiles.length === 1).map(g=>[g,g.candidates.filter(r=>!r.decision)]);
        const selected = new Set();
        const writeNotice = writable ? '' : ' · Review only. Import monitoring, storage, lock or field command unavailable.';
        const action = () => new Promise(resolve => {
            const stop = () => resolve('close');
            const choose = value => {
                signal.removeEventListener('abort', stop);
                resolve(value);
            };
            signal.addEventListener('abort', stop, { once: true });
            main.replaceChildren(); footer.replaceChildren();
            progress.value = 0;
            progress.hidden = true;
            step(scan.groups.some(g=>g.candidates.some(eligible)) ? 2 : pending().some(([,rows])=>rows.length) ? 1 : 3);
            label.textContent = 'Reconciliation history · Restore unchanged entries from a previous batch.' + writeNotice;
            if (historyMode) {
                if (!log) el(main, 'p', 'History storage unavailable.');
                const batches = log?.history.filter(b => b.book === scope.book).reverse() || [];
                if (!batches.length) el(main, 'p', 'No operations recorded for this lorebook in this browser.');
                const last = batches.find(b => b.items.some(i => i.status === 'verified'));
                if (last) button(footer, 'Undo last reconciliation', () => choose(last)).disabled = !writable;
                for (const batch of batches) {
                    el(main, 'h3', batch.time + ' · ' + batch.status);
                    el(main, 'small', batch.id);
                    for (const item of batch.items) el(main, 'div', 'UID ' + item.uid + ' · ' + item.status + ' · ' + item.reason);
                    if (batch.status === 'interrupted')
                        el(main, 'p', 'Interrupted batch. Inspect every UID in World Info before retrying; verified entries can be restored below.');
                    if (batch.items.some(i => ['writing','restoring'].includes(i.status)))
                        el(main, 'p', 'Unconfirmed change. Inspect this UID in World Info. Automatic restoration is blocked.');
                    button(main, 'Restore verified entries', () => choose(batch)).disabled = !writable || !batch.items.some(i => i.status === 'verified');
                }
                if (log && batches.length) button(footer, 'Export history', () => {
                    const url = URL.createObjectURL(new Blob([exportHistory(log, scope.book)], { type: 'application/json' }));
                    const anchor = document.createElement('a');
                    anchor.href = url;
                    anchor.download = 'npc-reconcile-history.json';
                    anchor.click();
                    URL.revokeObjectURL(url);
                });
                button(footer, 'Review', () => choose('review'));
                return;
            }
            renderReview({ scan, main, footer, label, selected, writable, choose, configured: configured(), usage, notice });
            notice = '';
        });
        async function assessGroups(groups, force = false) {
            const count = groups.reduce((n,[g,rows]) => n + (g.profiles.length === 1 ? rows.length : 0), 0);
            if (!count) { notify('Complete profile evidence is unavailable.'); return false; }
            const profile = config();
            if (!confirm('Assess the proposed removal set with up to ' + count + ' paid requests? Only the affected NPC evidence will be sent.')) return false;
            step(1);
            progress.hidden = false;
            progress.max = count;
            let index = 0;
            const record = recorder(scope.book);
            for (const [g,rows] of groups) await evaluate(g, rows, profile, signal, task.check, row => {
                label.textContent = 'Assessment check ' + (index+1) + ' of ' + count + ' · ' + row.name + ' · UID ' + row.entry.uid;
                progress.value = ++index;
            }, undefined, { force, record });
            pruneAssessment(assessed, scope.book, scan);
            persistAssessment();
            return true;
        }
        async function assessSelection(sets) {
            const limit = selectionRequestLimit(sets);
            const first = sets.reduce((n, [, rows]) => n + rows.length, 0);
            const profile = config();
            if (!confirm('Start automatic assessment checks for this selection? The first round sends up to ' + first
                + ' paid requests. The maximum across all rounds is ' + limit
                + '. Entries that fail a check are removed from the selection. Deactivation requires separate confirmation.')) return;
            step(1);
            progress.hidden = false;
            let requests = 0, completed = 0, total = 0, startedInRound = 0;
            const record = recorder(scope.book);
            const rounds = await settleSelection(scan.groups, selected, (group, rows, round) =>
                evaluate(group, rows, profile, signal, task.check, row => {
                    if (startedInRound) progress.value = ++completed;
                    startedInRound++;
                    requests++;
                    label.textContent = 'Automatic assessment check · Round ' + round + ' · '
                        + (completed + 1) + ' of ' + total + ' · ' + requests + ' requests started'
                        + ' · ' + row.name + ' · UID ' + row.entry.uid;
                }, undefined, { record }), (round, count) => {
                    completed = 0;
                    startedInRound = 0;
                    total = count;
                    progress.max = count;
                    progress.value = 0;
                });
            pruneAssessment(assessed, scope.book, scan);
            persistAssessment();
            progress.value = total;
            notice = 'Automatic assessment checks finished · ' + rounds + ' rounds · ' + selected.size
                + ' entries ready for confirmation.';
            if (!selected.size) notice = 'Automatic assessment checks finished. No selected entries passed.';
        }
        while (!signal.aborted) {
            task.guard();
            const choice = await action();
            if (choice === 'close') return;
            footer.replaceChildren(); main.inert = true;
            try {
                if (choice === 'history' || choice === 'review') { historyMode = choice === 'history'; continue; }
                if (choice === 'setup') {
                    manager.open = true;
                    requestAnimationFrame(() => { manager.scrollIntoView({block:'nearest'}); password.focus(); });
                    return;
                }
                if (choice === 'assess') {
                    const missing = pending();
                    const reassess = !missing.some(([,rows])=>rows.length);
                    const groups = reassess ? scan.groups.map(g => [g,g.candidates]) : missing;
                    if (await assessGroups(groups, reassess)) selected.clear();
                    continue;
                }
                const undo = choice !== 'apply';
                const rows = [...selected];
                if (!undo) {
                    if (!rows.length) { notify('Select eligible entries first.'); continue; }
                    const sets = selectionSets(scan.groups, selected);
                    if (sets.length) {
                        await assessSelection(sets);
                        continue;
                    }
                }
                const batch = undo ? choice : await createBatch(scope, rows);
                const items = undo ? await restorable(batch, data, log.history) : batch.items;
                if (!items.length) { notify('No unchanged, verified entries remain for this batch.'); continue; }
                const summary = undo ? 'Restore ' + items.length + ' verified entries?'
                    : 'Deactivate ' + rows.length + ' entries for ' + new Set(rows.map(r => r.name)).size
                    + ' NPCs? Estimated input reduction ~' + rows.reduce((n,r) => n+r.tokens,0) + ' tokens. Entries remain recoverable.';
                if (!confirm(scopeLabel(scope) + '\n' + summary + '\nUIDs ' + items.map(i => i.uid).join(', ')
                    + '\nConfirm no other session or editor is writing this book.')) continue;
                progress.hidden = false;
                progress.max = items.length;
                await navigator.locks.request('npc-reconcile:' + scope.book, { ifAvailable: true }, async lock => {
                    ensure(lock, 'Another tab is reconciling this book.');
                    await task.check();
                    task.writing = true;
                    const io = hostIO({ context, scope, guard: task.guard, persist: log.persist, verifyTimeout: settings.verifyTimeout,
                        expect: expected => { task.expected = canonical(expected); }, progress: uid => {
                        label.textContent = 'Verifying UID ' + uid;
                        progress.value++;
                    } });
                    io.beforeDispatch = () => ensure(!task.stopAfterCurrent, 'Stopped. Check history for verified changes.');
                    if (!undo) log.history.push(batch);
                    await apply({ batch, items, rows, undo, data, recent: settings.recent, io });
                });
                notify(items.length + (undo ? ' entries restored.' : ' entries deactivated.'));
                return;
            } finally { main.inert = false; }
        }
    }
}

context().eventSource.on(context().eventTypes.APP_READY, start);
