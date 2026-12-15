import { isGenerating } from '../../../../script.js';
import { analyze, canonical, hash } from './analysis.js';
import { connection, assess } from './decision.js';
import { fresh, hostIO, invalidateEdited, journal, observe, target } from './host.js';
import { apply, createBatch, eligible, ensure, evaluate, Gate, lockChat, needsAssessment, restorable, schedule } from './workflow.js';

const context = () => SillyTavern.getContext();
const gate = new Gate();
const el = (parent, tag, text = '', cls = '') => {
    const node = document.createElement(tag);
    node.textContent = text;
    node.className = cls;
    parent.append(node);
    return node;
};
function button(parent, label, action) {
    const b = el(parent, 'button', label, 'menu_button');
    b.type = 'button';
    b.onclick = action;
    return b;
}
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
    const defaults = { auto: false, paid: false, threshold: 10, interval: 10, recent: 2,
        endpoint: 'http://127.0.0.1:8787/v1/systemone', model: 'jev-latest', timeout: 15, reviewed: {} };
    for (const [k,v] of Object.entries(defaults)) settings[k] ??= v;
    let key = settings.savedKey || '', timer, active, cached, revision = 0;
    const save = () => context().saveSettingsDebounced();
    const idle = () => !isGenerating() && !gate.imports && !gate.generating;
    const config = () => connection({ ...settings, key });
    const panel = el(document.querySelector('#extensions_settings2') || document.querySelector('#extensions_settings'), 'div', '', 'inline-drawer');
    panel.id = 'npc-reconcile-panel';
    const heading = el(panel, 'div', '', 'inline-drawer-toggle inline-drawer-header');
    el(heading, 'b', 'NPC Reconcile');
    el(heading, 'div', '', 'inline-drawer-icon fa-solid fa-circle-chevron-down down');
    const body = el(panel, 'div', '', 'inline-drawer-content');
    const scopeInfo = el(body, 'div', '', 'nr-scope');
    const selector = el(body, 'select', '', 'text_pole');
    selector.setAttribute('aria-label', 'Manual review lorebook');
    function refresh() {
        const previous = selector.value;
        selector.replaceChildren(new Option('Follow charSaver', ''));
        for (const name of context().getWorldInfoNames()) selector.add(new Option(name, name));
        if (previous) selector.value = previous;
        scopeInfo.textContent = scopeLabel(target(context(), selector.value));
    }
    selector.onchange = refresh;
    heading.addEventListener('click', refresh);
    refresh();
    function field(name, label, type, min = 1) {
        const wrap = el(body, 'label', '', 'nr-field');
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
                || (name === 'timeout' && input.valueAsNumber > 600))) {
                input.value = settings[name]; return;
            }
            if (name === 'paid' && input.checked && !confirm('Send NPC evidence to the configured provider automatically? This may incur charges.'))
                input.checked = false;
            if (name === 'endpoint') clearKey();
            settings[name] = type === 'checkbox' ? input.checked : type === 'number' ? input.valueAsNumber : input.value.trim();
            if (['recent','threshold','interval'].includes(name)) settings.reviewed = {};
            revision++; cached = null;
            save(); defer();
        };
        return input;
    }
    field('auto', 'Automatic local scans (charSaver selection)', 'checkbox');
    field('threshold', 'Scan above active blocks', 'number', 0);
    field('interval', 'Additional blocks', 'number');
    field('recent', 'Protect newest blocks', 'number', 0);
    field('paid', 'Allow automatic paid assessments', 'checkbox');
    button(body, 'Scan now', () => manual(false));
    button(body, 'Reconciliation history', () => manual(true));
    el(body, 'h4', 'Jev · required for deactivation');
    field('endpoint', 'Endpoint', 'url');
    field('model', 'Model', 'text');
    field('timeout', 'Timeout (seconds)', 'number');
    const password = field('password', 'API key', 'password');
    password.placeholder = key ? 'Saved for this account' : 'Session only';
    password.onchange = null;
    password.oninput = () => { key = password.value; revision++; cached = null; };
    function clearKey() {
        key = password.value = '';
        password.placeholder = 'Session only';
        delete settings.savedKey;
        revision++; cached = null; save();
    }
    button(body, 'Save key', () => {
        try {
            config();
            if (!confirm('Store this key in account settings? It is readable by other extensions and may appear in backups.')) return;
            settings.savedKey = key.trim(); save(); password.value = ''; password.placeholder = 'Saved for this account';
        } catch (e) { fail(e); }
    });
    button(body, 'Clear key', clearKey);
    button(body, 'Test connection', async () => {
        if (!confirm('Send one potentially paid synthetic request?')) return;
        try {
            const d = await assess(config(), { test: 'Synthetic connectivity check. No real NPC.' });
            notify((Object.keys(d.scores).length === 6 ? 'Connected' : d.reason) + usage(d));
        } catch (e) { fail(e); }
    });
    const status = el(body, 'p');
    function defer() {
        clearTimeout(timer);
        timer = setTimeout(background, 1000);
    }
    let audit = Promise.resolve();
    const coordinated = observe(c, gate, defer, (name, data) => {
        const ownSave = active?.writing && name === active.scope.book && data?.entries
            && canonical(data) === active.expected;
        if (!ownSave && name && data?.entries && context().accountStorage?.getItem('npc-reconcile-journal')) {
            const snapshot = structuredClone(data);
            audit = audit.then(() => invalidateEdited(journal(context()), name, snapshot)).catch(() => {
                status.textContent = 'History check failed. Review changes manually.';
            });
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
        if (!scope.book) return;
        try {
            await gate.run(async () => {
                const task = active = session(scope);
                task.data = await fresh(context(), scope.book);
                task.guard();
                const scan = analyze(task.data, settings.recent);
                const due = [], next = {}, bookId = await hash(scope.book);
                const previous = settings.reviewed[bookId] || {};
                for (const group of scan.groups) {
                    const id = await hash(group.name);
                    const { due: run, snapshot } = await schedule(group, previous[id], settings);
                    if (run) { due.push(group); next[id] = snapshot; }
                    else if (previous[id]) next[id] = previous[id];
                }
                const count = due.reduce((n,g) => n + g.candidates.length, 0);
                if (count && settings.paid && key) {
                    for (const g of due) await evaluate(g, g.candidates, config(), task.controller.signal,
                        task.check, () => { status.textContent = 'Assessing pending candidates…'; });
                    cached = { book: scope.book, fingerprint: await hash(task.data), scan, scope };
                }
                task.guard();
                if (canonical(previous) !== canonical(next)) { settings.reviewed[bookId] = next; save(); }
                if (count) notify(count + ' structural candidates. Open Scan now to review.');
                status.textContent = count ? count + ' pending structural candidates' : '';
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
                    el(header, 'b', 'NPC Reconcile · Chat locked');
                    el(header, 'div', scopeLabel(scope), 'nr-scope');
                    const label = el(header, 'div', 'Reading lorebook…');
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
                    await review({ task, scan, log, writable, historyMode, main, footer, label, progress });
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

    async function review({ task, scan, log, writable, historyMode, main, footer, label, progress }) {
        const { scope, controller, data } = task;
        const signal = controller.signal;
        const all = scan.groups.flatMap(g => g.candidates);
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
            label.textContent = (historyMode ? 'Reconciliation history' : all.length + ' structural candidates') + writeNotice;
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
                    if (batch.items.some(i => ['writing','restoring'].includes(i.status)))
                        el(main, 'p', 'Unconfirmed change. Inspect this UID in World Info. Automatic restoration is blocked.');
                    button(main, 'Restore verified entries', () => choose(batch)).disabled = !writable || !batch.items.some(i => i.status === 'verified');
                }
                button(footer, 'Review', () => choose('review'));
                return;
            }
            const checks = [];
            for (const g of scan.groups) {
                el(main, 'h3', g.name + ' · ' + g.blocks.length + ' active blocks · ' + g.candidates.length + ' candidates');
                for (const row of g.rows) {
                    const d = row.decision;
                    const reason = row.reason || d?.reason || (g.profiles.length !== 1 ? 'Missing or ambiguous profile' : '');
                    const details = el(main, 'details'), summary = el(details, 'summary');
                    const box = el(summary, 'input');
                    box.type = 'checkbox'; box.disabled = !eligible(row);
                    box.checked = !box.disabled && selected.has(row);
                    box.setAttribute('aria-label', 'Select UID ' + row.entry.uid);
                    box.onchange = () => box.checked ? selected.add(row) : selected.delete(row);
                    checks.push(box);
                    el(summary, 'span', ' UID ' + row.entry.uid + ' · ' + row.blocks.map(b => b.timestamp).join(', ')
                        + ' · ' + (reason ? 'Protected · ' + reason : d ? 'Eligible' : 'Needs Jev')
                        + ' · ~' + row.tokens + ' input tokens');
                    const pair = el(details, 'div', '', 'nr-pair');
                    el(pair, 'pre', row.entry.content);
                    const replacements = el(pair, 'div');
                    for (const {from,to} of row.replacements)
                        el(replacements, 'p', from.counterpart + ' · ' + from.property + ' · ' + from.value
                            + ' → ' + to.value + ' (UID ' + to.uid + ' · ' + to.timestamp + ')');
                    if (d) el(details, 'p', Object.entries(d.scores || {}).map(([k,v]) => k + ' ' + v).join(' · ') + usage(d));
                }
            }
            for (const r of scan.invalid) el(main, 'p', 'UID ' + r.entry.uid + ' · Protected · ' + r.reason);
            button(footer, 'Assess with Jev', () => choose('assess')).disabled = !all.length;
            button(footer, 'Select eligible', () => {
                for (const box of checks) if (!box.disabled) { box.checked = true; box.onchange(); }
            });
            button(footer, 'Deactivate selected', () => choose('apply')).disabled = !writable || !all.some(eligible);
            button(footer, 'History', () => choose('history'));
        });
        async function assessGroups(groups) {
            const count = groups.reduce((n,[g,rows]) => n + (g.profiles.length === 1 ? rows.length : 0), 0);
            if (!count) { notify('Complete profile evidence is unavailable.'); return false; }
            const profile = config();
            if (!confirm('Assess the proposed removal set with up to ' + count + ' paid requests? Only the affected NPC evidence will be sent.')) return false;
            progress.max = count;
            let index = 0;
            for (const [g,rows] of groups) await evaluate(g, rows, profile, signal, task.check, row => {
                label.textContent = 'Assessing UID ' + row.entry.uid;
                progress.value = ++index;
            });
            return true;
        }
        while (!signal.aborted) {
            task.guard();
            const choice = await action();
            if (choice === 'close') return;
            footer.replaceChildren(); main.inert = true;
            try {
                if (choice === 'history' || choice === 'review') { historyMode = choice === 'history'; continue; }
                if (choice === 'assess') {
                    selected.clear();
                    await assessGroups(scan.groups.map(g => [g,g.candidates]));
                    continue;
                }
                const undo = choice !== 'apply';
                const rows = [...selected];
                if (!undo) {
                    if (!rows.length) { notify('Select eligible entries first.'); continue; }
                    const sets = scan.groups.map(g => [g,g.candidates.filter(r => selected.has(r))])
                        .filter(([,rs]) => needsAssessment(rs));
                    if (sets.length) {
                        if (!await assessGroups(sets)) continue;
                        selected.clear();
                        notify('Exact selection reassessed. Review the results and select again.');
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
                progress.max = items.length;
                await navigator.locks.request('npc-reconcile:' + scope.book, { ifAvailable: true }, async lock => {
                    ensure(lock, 'Another tab is reconciling this book.');
                    await task.check();
                    task.writing = true;
                    const io = hostIO({ context, scope, guard: task.guard, persist: log.persist,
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
