import { isGenerating } from '../../../../script.js';
import { analyze, canonical, estimate, hash, invalidScopes } from './analysis.js';
import { connection, assess } from './decision.js';
import { exactTokenizer, exportHistory, fresh, hostIO, invalidateEdited, journal, observe, target } from './host.js';
import { requestProfile, summaryTestTokens, supportedProfiles } from './profile-connection.js';
import { describePlacement, migrateUpdateEntries, migrationPlan, normalizePlacement, positionNames, roleNames } from './placement.js';
import { generateSummary, retrySummary, summaryEvidence, summaryRequestLimit, winnerText } from './summary.js';
import { activationConflictFields, activationTemplate, activationValues, applySummary, createSummaryBatch, inspectSummaryBatch, replacementPlan, resumeSummary, summaryContinuation, restorableSummary, resolveSummaryBatch, summaryGroup, summaryScanProblem, undoSummary, unresolvedSummaryBatches } from './summary-workflow.js';
import { apply, assessmentMark, carryDecisions, createBatch, delay, eligible, emptyAssessment, ensure, evaluate, Gate, lockChat, chatScanDecision, needsAutomaticAssessment, parseAssessment, pruneAssessment, recordAssessment, restorable, selectionRequestLimit, selectionSets, serializeAssessment, settleSelection } from './workflow.js';

import { applyOptimizations, assessOptimizations, manuallyReviewed, optimizationRows } from './optimize.js';
import { button, el, renderOptimizations, renderSummaryRecovery, renderReview, renderSummaryRetry, renderSummaryProposal } from './review.js';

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
const placementNumber = (value, fallback, maximum = Infinity) =>
    Number.isSafeInteger(value) && value >= 0 && value <= maximum ? value : fallback;

// Keep only approved output in the tab, separate from the durable operation journal.
const pendingTexts = new Map();
function checkpoint(batch, content) {
    const key = 'npc-reconcile-save:' + context().accountStorage.getItem('npc-reconcile-journal') + ':' + batch.id;
    if (content === null) {
        pendingTexts.delete(key);
        try { sessionStorage.removeItem(key); } catch { /* Tab storage unavailable. */ }
    } else if (content !== undefined) {
        pendingTexts.set(key, content);
        try { sessionStorage.setItem(key, content); }
        catch { notify('Recovery is available in memory only. Keep this page open until the save finishes.'); }
    } else {
        if (pendingTexts.has(key)) return pendingTexts.get(key);
        try { return sessionStorage.getItem(key); } catch { return null; }
    }
}

function start() {
    const c = context();
    const settings = c.extensionSettings.npcReconcile ??= {};
    const defaults = { auto: false, paid: false, interval: 10, recent: 2, verifyTimeout: 12,
        endpoint: 'http://127.0.0.1:8787/v1/systemone', model: 'jev-latest', timeout: 15,
        summaryProfile: '', summaryTokens: 4096, summaryTimeout: 120, summaryInputLimit: 120000,
        entryOrder: placementNumber(c.extensionSettings.characterSaver?.updateEntryOrder, 100),
        entryDepth: placementNumber(c.extensionSettings.characterSaver?.updateEntryDepth, 4),
        entryPosition: placementNumber(c.extensionSettings.characterSaver?.updateEntryPosition, 0, 7),
        entryRole: placementNumber(c.extensionSettings.characterSaver?.updateEntryRole, 0, 2),
        entryOutletName: String(c.extensionSettings.characterSaver?.updateEntryOutletName ?? '') };
    for (const [k,v] of Object.entries(defaults)) settings[k] ??= v;
    settings.entryOrder = placementNumber(settings.entryOrder, 100);
    settings.entryDepth = placementNumber(settings.entryDepth, 4);
    settings.entryPosition = placementNumber(settings.entryPosition, 0, 7);
    settings.entryRole = placementNumber(settings.entryRole, 0, 2);
    settings.entryOutletName = String(settings.entryOutletName ?? '');
    let key = settings.savedKey || '', timer, active, cached, lastNotice = '', revision = 0;
    let assessed = parseAssessment(settings.assessedCache);
    let profileService, availableProfiles = [];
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
    const placement = () => normalizePlacement({ order: settings.entryOrder, depth: settings.entryDepth,
        position: settings.entryPosition, role: settings.entryRole, outletName: settings.entryOutletName });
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
            updateSetup(); updateSummarySetup(); save(); defer();
        };
        return input;
    }
    function choiceField(parent, label, name, options) {
        const wrap = el(parent, 'label', '', 'nr-field');
        el(wrap, 'span', label);
        const select = el(wrap, 'select', '', 'text_pole');
        for (const [value, text] of Object.entries(options)) select.add(new Option(text, value));
        select.value = String(settings[name]);
        select.onchange = () => {
            settings[name] = Number(select.value);
            revision++; cached = null;
            save(); defer();
        };
        return select;
    }
    field(rules, 'auto', 'Automatic local scans (charSaver selection)', 'checkbox');
    field(rules, 'interval', 'Chat messages between scans', 'number');
    field(rules, 'recent', 'Protect newest blocks', 'number', 0);
    field(rules, 'paid', 'Allow automatic paid assessments', 'checkbox');
    const placementManager = el(body, 'details');
    el(placementManager, 'summary', 'New entry placement & update migration');
    field(placementManager, 'entryOrder', 'Lorebook order', 'number', 0);
    field(placementManager, 'entryDepth', 'In-chat depth', 'number', 0);
    choiceField(placementManager, 'Prompt position', 'entryPosition', positionNames);
    choiceField(placementManager, 'At Depth role', 'entryRole', roleNames);
    field(placementManager, 'entryOutletName', 'Outlet name', 'text');
    el(placementManager, 'p', 'New summaries use this complete placement. Role applies only to At Depth; Outlet name applies only to Outlet. To migrate existing update entries, open Scan now and choose Migrate all update entries. Migration requires confirmation and changes only applicable placement fields.', 'nr-help');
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
    const summaryManager = el(body, 'details');
    const summarySetup = el(summaryManager, 'summary');
    el(summaryManager, 'p', 'Summary generation uses a SillyTavern Connection Profile. Only its profile ID is stored here; credentials remain in Connection Manager.', 'nr-help');
    const profileSelector = el(summaryManager, 'select', '', 'text_pole');
    profileSelector.setAttribute('aria-label', 'Summary connection profile');
    field(summaryManager, 'summaryTokens', 'Summary max output tokens', 'number', 1, 128000);
    field(summaryManager, 'summaryTimeout', 'Summary timeout (seconds)', 'number', 1, 600);
    field(summaryManager, 'summaryInputLimit', 'Maximum evidence characters', 'number', 1000, 2000000);
    const summaryActions = el(summaryManager, 'div', '', 'nr-actions');
    async function getProfileService() {
        if (!profileService) {
            const module = await import('../../shared.js');
            ensure(module.ConnectionManagerRequestService, 'Connection Profile service unavailable');
            profileService = module.ConnectionManagerRequestService;
        }
        return profileService;
    }
    function summaryConfigured() {
        return Boolean(profileService && availableProfiles.some(profile => profile.id === settings.summaryProfile));
    }
    const testSummary = button(summaryActions, 'Test summary connection', async () => {
        if (!confirm('Send one potentially paid synthetic summary request?')) return;
        try {
            const service = await getProfileService();
            const result = await requestProfile({ service, profileId: settings.summaryProfile,
                maxTokens: summaryTestTokens(settings.summaryTokens), timeout: settings.summaryTimeout,
                extractData: false },
            [{ role: 'user', content: 'Synthetic connectivity check. No real NPC.' }]);
            notify('Connected' + usage(result));
        } catch (error) { fail(error); }
    });
    function updateSummarySetup() {
        summarySetup.textContent = 'Summary connection · ' + (summaryConfigured() ? 'Configured' : 'Setup needed');
        testSummary.disabled = !summaryConfigured();
    }
    async function refreshSummaryProfiles() {
        const previous = settings.summaryProfile;
        let loaded = false;
        try {
            availableProfiles = supportedProfiles(context(), await getProfileService());
            loaded = true;
        } catch { availableProfiles = []; }
        profileSelector.replaceChildren(new Option('Select connection profile', ''));
        for (const profile of availableProfiles)
            profileSelector.add(new Option(profile.name + (profile.api ? ' · ' + profile.api : ''), profile.id));
        const exists = availableProfiles.some(profile => profile.id === previous);
        profileSelector.value = exists ? previous : '';
        if (loaded && !exists && profileSelector.value !== previous) {
            settings.summaryProfile = profileSelector.value;
            save();
        }
        updateSummarySetup();
    }
    profileSelector.onchange = () => {
        settings.summaryProfile = profileSelector.value;
        revision++; cached = null;
        updateSummarySetup(); save(); defer();
    };
    for (const name of ['CONNECTION_PROFILE_CREATED', 'CONNECTION_PROFILE_UPDATED',
        'CONNECTION_PROFILE_DELETED', 'CONNECTION_PROFILE_LOADED']) {
        if (!c.eventTypes[name]) continue;
        c.eventSource.on(c.eventTypes[name], () => {
            revision++; cached = null;
            refreshSummaryProfiles();
        });
    }
    refreshSummaryProfiles();
    function defer() {
        clearTimeout(timer);
        timer = setTimeout(background, 1000);
    }
    let audit = Promise.resolve();
    const coordinated = observe(c, gate, defer, (name, data) => {
        const ownSave = active?.writing && name === active.scope.book && data?.entries
            && (active.creating || canonical(data) === active.expected);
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
        const task = { scope, controller, writing: false, revision: version };
        task.guard = () => {
            task.controller.signal.throwIfAborted();
            ensure(idle() && version === revision && canonical(target(context(), scope.scope === 'Manual' ? scope.book : '')) === canonical(scope));
        };
        task.check = async () => {
            task.guard();
            ensure(canonical(await fresh(context(), scope.book)) === canonical(task.data));
            task.guard();
        };
        return task;
    }

    function recoveryPending(book, data) {
        const host = context();
        return Boolean(host.accountStorage.getItem('npc-reconcile-journal'))
            && unresolvedSummaryBatches(journal(host).history, book, data).length > 0;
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
                if (recoveryPending(scope.book, task.data)) {
                    cached = null;
                    status.textContent = 'Assessment paused. Open Reconciliation history to review the previous summary save.';
                    return;
                }
                const fingerprint = await hash(task.data);
                const scan = analyze(task.data, settings.recent);
                // Reuse earlier assessment results for NPCs whose entries and candidate set did not change.
                await carryDecisions(assessed?.book === scope.book ? assessed : null, scan);
                const pending = scan.groups.filter(needsAutomaticAssessment);
                if (pending.length && settings.paid && key) {
                    const record = recorder(scope.book);
                    for (const group of pending) await evaluate(group, group.candidates, config(), task.controller.signal,
                        () => task.guard(), () => { status.textContent = 'Assessing pending candidates…'; }, undefined, { record });
                    // One full verification per pass; host events abort the task on any book change.
                    await task.check();
                    pruneAssessment(assessed, scope.book, scan);
                    persistAssessment();
                }
                const marks = new Map();
                for (const group of scan.groups) marks.set(group.name, await assessmentMark(group));
                const noticeFingerprint = await hash([...marks].map(([name, mark]) => [name, mark.mark, mark.candidates]));
                task.guard();
                if (settings.paid && key) cached = { book: scope.book, bookFingerprint: fingerprint,
                    scan, scope, revision: task.revision };
                const candidates = scan.groups.reduce((n, group) => n + group.candidates.length, 0);
                if (candidates && noticeFingerprint + ':' + candidates !== lastNotice) {
                    lastNotice = noticeFingerprint + ':' + candidates;
                    notify(candidates + ' structural candidates. Open Scan now to review.');
                }
                const invalid = invalidScopes(scan);
                const invalidNotice = [
                    invalid.book.length ? 'Unresolved entries (UID ' + invalid.book.map(row => row.entry.uid).join(', ')
                        + ') protect every NPC in this book' : '',
                    invalid.group.length ? 'Unresolved entries (UID ' + invalid.group.map(row => row.entry.uid).join(', ')
                        + ') protect only their identified NPC groups' : '',
                ].filter(Boolean).join(' · ');
                status.textContent = invalidNotice ? invalidNotice + '. Open Scan now to review.'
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
                    const activity = el(header, 'div', '', 'nr-activity');
                    activity.hidden = true;
                    const activityStatus = el(activity, 'div', '', 'nr-help');
                    const reasoningDetails = el(activity, 'details', '', 'nr-reasoning');
                    reasoningDetails.hidden = true;
                    el(reasoningDetails, 'summary', 'Model thinking');
                    const reasoningText = el(reasoningDetails, 'pre');
                    const main = el(dialog, 'main'), footer = el(dialog, 'footer');
                    dialog.oncancel = event => { event.preventDefault(); cancelTask(); };
                    dialog.showModal();
                    task.data = await fresh(context(), scope.book);
                    task.guard();
                    const cache = cached;
                    const useCached = cache && cache.revision === revision && canonical(cache.scope) === canonical(scope)
                        && cache.bookFingerprint === await hash(task.data);
                    task.guard();
                    const scan = useCached ? structuredClone(cache.scan) : analyze(task.data, settings.recent);
                    if (!useCached) await carryDecisions(assessed?.book === scope.book ? assessed : null, scan);
                    cached = null;
                    await audit;
                    let log;
                    try {
                        log = journal(context());
                        await invalidateEdited(log, scope.book, task.data);
                    } catch { log = null; }
                    const capable = Boolean(coordinated && log && navigator.locks
                        && context().SlashCommandParser?.commands?.setentryfield?.callback && document.querySelector('#send_textarea'));
                    const unresolved = unresolvedSummaryBatches(log?.history || [], scope.book, task.data);
                    const blockedReason = unresolved.length ? 'Unresolved summary batch ' + unresolved.at(-1).id
                        + '. Review the previous save in History before assessment.' : '';
                    const writable = capable && !unresolved.length;
                    const summaryWritable = Boolean(writable && context().SlashCommandParser?.commands?.createentry?.callback);
                    let current = { task, scan, log, writable, summaryWritable, historyWritable: capable,
                        blockedReason, historyMode, main, footer, steps, label, progress,
                        activity, activityStatus, reasoningDetails, reasoningText }, outcome,
                        resolutionRequired = Boolean(unresolved.length), reason = blockedReason, refreshOnly = false;
                    while (true) {
                        let latestLog = current.log, resolutionScan = current.scan, reviewResult;
                        const skipReview = refreshOnly;
                        refreshOnly = false;
                        try {
                            if (!skipReview) {
                                try { reviewResult = await review(current); }
                                catch (error) { outcome ??= error; }
                            }
                            if (['summary-resolved', 'summary-applied'].includes(reviewResult?.type)) outcome = null;
                            latestLog = journal(context());
                            resolutionRequired ||= unresolvedSummaryBatches(latestLog.history, scope.book).length > 0;
                            task.data = await fresh(context(), scope.book);
                            const latestUnresolved = unresolvedSummaryBatches(latestLog.history, scope.book, task.data);
                            task.guard();
                            resolutionScan = analyze(task.data, settings.recent);
                            await carryDecisions(assessed?.book === scope.book ? assessed : null, resolutionScan);
                            task.guard();
                            const applied = reviewResult?.type === 'summary-applied' ? reviewResult : null;
                            const evidenceProblem = summaryScanProblem(resolutionScan, applied?.name ?? null);
                            if (!latestUnresolved.length && !evidenceProblem) {
                                if (!applied || task.stopAfterCurrent) break;
                                task.controller = new AbortController();
                                task.writing = false;
                                task.creating = false;
                                task.stopAfterCurrent = false;
                                current = { task, scan: resolutionScan, log: latestLog, writable: capable,
                                    summaryWritable: Boolean(capable
                                        && context().SlashCommandParser?.commands?.createentry?.callback),
                                    historyWritable: capable, blockedReason: '', historyMode: false,
                                    main, footer, steps, label, progress,
                                    activity, activityStatus, reasoningDetails, reasoningText,
                                    initialNotice: 'Summary compaction complete · UID ' + applied.uid };
                                continue;
                            }
                            resolutionRequired = true;
                            reason = [latestUnresolved.length ? 'Summary needs review' : '', evidenceProblem]
                                .filter(Boolean).join(' · ') + '. Chat remains locked until recovery or page reload.';
                        } catch (error) {
                            outcome ??= error;
                            if (!resolutionRequired) throw error;
                            reason = 'Resolution refresh failed. Chat remains locked until manual resolution or page reload.';
                            refreshOnly = error.name === 'AbortError';
                            await delay(100);
                        }
                        task.controller = new AbortController();
                        task.writing = false;
                        task.creating = false;
                        task.stopAfterCurrent = false;
                        current = { task, scan: resolutionScan, log: latestLog, writable: false, summaryWritable: false,
                            historyWritable: capable, blockedReason: reason, historyMode: true,
                            main, footer, steps, label, progress,
                            activity, activityStatus, reasoningDetails, reasoningText };
                        notify(reason);
                    }
                    if (outcome) throw outcome;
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

    async function review({ task, scan, log, writable, summaryWritable, historyWritable, blockedReason,
        historyMode, main, footer, steps, label, progress, activity, activityStatus,
        reasoningDetails, reasoningText, initialNotice = '' }) {
        const { scope, controller, data } = task;
        const signal = controller.signal;
        let summaryMode = Boolean(initialNotice), optimization = null;
        let notice = initialNotice, proposal = null, pendingDraft = null, reasoningLogs = [];
        const stageNames = { generate: 'Generate', validate: 'Validate', repair: 'Repair', revise: 'Revise' };
        const resetActivity = () => {
            activity.hidden = true;
            activityStatus.textContent = reasoningText.textContent = '';
            reasoningDetails.hidden = true;
            reasoningDetails.open = false;
            reasoningLogs = [];
        };
        let lastThinking = '';
        const displayThinking = (base, reasoning, live) => {
            // Answer tokens often repeat the same cumulative reasoning snapshot.
            if (!reasoning || reasoning === lastThinking || !reasoning.trim()) return;
            lastThinking = reasoning;
            const text = [...reasoningLogs, base + '\n' + reasoning].join('\n\n');
            const follow = reasoningText.scrollHeight - reasoningText.clientHeight - reasoningText.scrollTop < 24;
            if (reasoningDetails.hidden) reasoningDetails.open = live;
            reasoningDetails.hidden = false;
            reasoningText.textContent = text;
            if (follow && reasoningDetails.open) reasoningText.scrollTop = reasoningText.scrollHeight;
        };
        const showSummaryProgress = (event, npc) => {
            const base = (stageNames[event.stage] || event.stage)
                + ' · request ' + event.request + '/' + event.maxRequests;
            activity.hidden = false;
            if (event.status === 'streaming') {
                activityStatus.textContent = event.characters
                    ? 'Receiving response · ' + event.characters + ' characters'
                    : event.reasoning ? 'Thinking…' : 'Waiting for model output…';
                displayThinking(base, event.reasoning, true);
                return;
            }
            if (event.status === 'running') {
                lastThinking = '';
                progress.hidden = false;
                progress.max = event.maxRequests;
                progress.removeAttribute('value');
                activityStatus.textContent = base + ' · in progress';
                label.textContent = base + ' · ' + npc;
                return;
            }
            if (event.status === 'cancelled' || event.status === 'declined') {
                progress.hidden = true;
                activityStatus.textContent = base + ' · ' + event.status;
                label.textContent = activityStatus.textContent + ' · ' + npc;
                return;
            }
            progress.hidden = false;
            progress.max = event.maxRequests;
            progress.value = event.request;
            const meta = [Number.isFinite(event.ms) ? event.ms + ' ms' : '',
                event.usage ? 'tokens ' + event.usage.join('/') : ''].filter(Boolean).join(' · ');
            activityStatus.textContent = base + ' · complete' + (meta ? ' · ' + meta : '');
            label.textContent = activityStatus.textContent + ' · ' + npc;
            if (event.reasoning?.trim()) {
                displayThinking(base, event.reasoning, false);
                reasoningLogs.push(base + '\n' + event.reasoning);
            }
        };
        function step(current) {
            steps.replaceChildren();
            if (historyMode) return;
            if (summaryMode) current = proposal || optimization ? 2 : 1;
            if (current === 3) {
                el(steps,'span','✓ Local scan complete · No eligible entries','nr-done');
                return;
            }
            const stages = summaryMode ? ['Scan', 'Draft & validate', 'Review & apply'] : ['Scan','Assess updates','Select & confirm'];
            stages.forEach((name,i) => {
                const node = el(steps,'span',(i < current ? '✓' : i+1) + '  ' + name,
                    i < current ? 'nr-done' : i === current ? 'nr-active' : '');
                if (i === current) node.setAttribute('aria-current','step');
            });
        }
        const pending = () => scan.groups.map(g=>[g,g.candidates.filter(r=>!r.decision)]);
        const selected = new Set();
        const writeNotice = blockedReason ? ' · ' + blockedReason
            : writable ? '' : ' · Review only. Import monitoring, storage, lock or field command unavailable.';
        async function savedStateMatches() {
            try {
                await task.check();
                const cachedBook = await context().loadWorldInfo(scope.book);
                task.guard();
                return canonical(cachedBook) === canonical(data);
            } catch { return false; }
        }
        const reports = new Map();
        const action = () => new Promise(resolve => {
            if (signal.aborted) return resolve('close');
            const stop = () => resolve('close');
            const choose = value => {
                signal.removeEventListener('abort', stop);
                resolve(value);
            };
            signal.addEventListener('abort', stop, { once: true });
            main.replaceChildren(); footer.replaceChildren();
            main.scrollTop = 0;
            progress.value = 0;
            progress.hidden = true;
            step(scan.groups.some(g=>g.candidates.some(eligible)) ? 2 : pending().some(([,rows])=>rows.length) ? 1 : 3);
            label.textContent = 'Reconciliation history · Restore unchanged entries from a previous batch.' + writeNotice;
            if (historyMode) {
                if (!log) el(main, 'p', 'History storage unavailable.');
                const batches = log?.history.filter(b => b.book === scope.book).reverse() || [];
                const unresolved = unresolvedSummaryBatches(log?.history || [], scope.book, task.data);
                if (!batches.length) el(main, 'p', 'No operations recorded for this lorebook in this browser.');
                if (unresolved.length) {
                    label.textContent = 'Summary recovery · Writes paused until you confirm the result.';
                    activity.hidden = true;
                    for (const batch of [...unresolved].reverse())
                        renderSummaryRecovery(main, batch, reports.get(batch), choose, data);
                    button(footer, 'Check saved state again', () => choose('refreshHistory'), 'nr-primary');
                    return;
                }
                const canUndo = b => b.kind === 'summary'
                    ? b.status === 'complete' && b.items.length && b.items.every(i => i.status === 'verified')
                    : b.items.some(i => i.status === 'verified');
                const last = batches.find(b => b.items.some(i => i.status === 'verified' || i.status === 'changed externally'));
                if (last) button(footer, 'Undo last reconciliation', () => choose(last)).disabled
                    = !historyWritable || Boolean(blockedReason) || !canUndo(last);
                for (const batch of batches) {
                    el(main, 'h3', batch.time + ' · ' + batch.status);
                    el(main, 'small', batch.id);
                    for (const item of batch.items) el(main, 'div', 'UID ' + item.uid + ' · '
                        + (item.operation || 'disable') + ' · ' + item.status + ' · ' + item.reason);
                    if (batch.kind === 'summary' && batch.status === 'complete'
                        && batch.items.some(i => i.status === 'changed externally'))
                        el(main, 'p', 'Edited after completion. Your changes are preserved. Undo is unavailable.');
                    if (batch.status === 'interrupted')
                        el(main, 'p', 'Interrupted batch. Inspect every UID in World Info before retrying; verified entries can be restored below.');
                    if (batch.status !== 'resolved' && (unresolved.includes(batch) || batch.items.some(i => ['creating', 'writing', 'restoring'].includes(i.status))))
                        el(main, 'p', 'Unresolved or unconfirmed change. Inspect these UIDs in World Info. Automatic restoration is blocked.');
                    button(main, batch.kind === 'summary' ? 'Undo summary compaction' : 'Restore verified entries',
                        () => choose(batch)).disabled = !historyWritable || Boolean(blockedReason)
                            || !canUndo(batch);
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
            if (optimization) renderOptimizations({ main, footer, label, rows: optimization.rows,
                tokenizer: optimization.counter.name, selection: optimization.selection, writable: summaryWritable, choose });
            else if (proposal) renderSummaryProposal({ main, footer, label, group: proposal.group,
                state: proposal.state, result: proposal.result, template: proposal.template, choose });
            else if (pendingDraft) renderSummaryRetry({ main, footer, label, choose, ...pendingDraft });
            else renderReview({ scan, main, footer, label, selected, writable, choose, configured: configured(), usage, notice,
                summaryMode, summaryEnabled: true, summaryConfigured: summaryConfigured(), summaryWritable: Boolean(summaryWritable),
                summaryInputLimit: settings.summaryInputLimit, writeBlocked: blockedReason, placement: placement() });
            notice = '';
        });
        async function assessGroups(groups, force = false) {
            const count = groups.reduce((n,[g,rows]) => n + rows.length, 0);
            if (!count) { notify('No update evidence requires assessment.'); return false; }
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
        const winnerNotice = state => state.winners?.length ? '\nWinning updates for this summary only\n' + winnerText(state) : '';
        async function compact(group, activationOverride = null, rawOverrides = [], winners = []) {
            ensure(!unresolvedSummaryBatches(log?.history || [], scope.book, task.data).length,
                'Resolve the unresolved summary batch in History before generating another summary.');
            group = summaryGroup(analyze(task.data, settings.recent), group.name);
            const built = summaryEvidence(group, settings.summaryInputLimit, rawOverrides, winners);
            ensure(!built.reason, built.reason || 'Summary evidence unavailable');
            ensure(summaryConfigured(), 'Set up a summary connection profile first.');
            const template = activationTemplate(group, built.state, activationOverride, placement());
            if (activationOverride) {
                const fields = activationConflictFields(group, placement());
                if (!confirm('Overwrite the activation template for the new summary only with UID ' + template.uid
                    + '?\nConflicting fields: ' + (fields.join(', ') || 'none')
                    + '\nExisting source entries will not be rewritten. Other protections remain active.')) return;
            }
            const approvedRaw = built.rawOverrides ?? [];
            if (approvedRaw.length) {
                const targets = approvedRaw.map(override => 'UID ' + override.uid + ' block ' + override.blockId).join(', ');
                if (!confirm('Overwrite the malformed relationship blocker for summary generation only with unchanged raw evidence?'
                    + '\nSelected ' + targets
                    + '\nThe blocks will not be treated as parsed facts. Source text and normal assessment/deactivation protections remain unchanged. Other blockers remain active.')) return;
            }
            const coverageTokens = estimate(JSON.stringify(built.state.coverageIds.map(id =>
                ({ id, disposition: 'preserved', reason: '' }))));
            const budgetWarning = coverageTokens > settings.summaryTokens / 2
                ? '\nThe source list alone may take about ' + coverageTokens + ' of ' + settings.summaryTokens
                    + ' output tokens. Consider increasing Summary max output tokens before starting.'
                : '';
            if (!confirm('Generate and independently validate a summary for ' + group.name + ' with up to '
                + summaryRequestLimit([group]) + ' paid requests? Only this NPC evidence will be sent.' + winnerNotice(built.state) + budgetWarning)) return;
            await runDraft({ group, state: built.state, template, rawOverrides: approvedRaw, maxTokens: settings.summaryTokens });
        }
        async function runDraft(context) {
            const { group, state, retry, maxTokens } = context;
            step(1);
            resetActivity();
            activity.hidden = false;
            activityStatus.textContent = 'Preparing summary request · ' + group.name;
            progress.hidden = false;
            progress.removeAttribute('value');
            label.textContent = 'Preparing summary · ' + group.name;
            const config = { service: await getProfileService(), profileId: settings.summaryProfile,
                maxTokens, timeout: settings.summaryTimeout, extractData: false };
            const onProgress = event => showSummaryProgress(event, group.name);
            let result, declineNotice = '';
            try {
                result = retry ? await retrySummary(state, retry, config, signal, requestProfile, onProgress)
                    : await generateSummary(state, config, signal, requestProfile, async error => {
                        const approved = confirm('The model returned an invalid npc_update: ' + error.message
                            + '\nSend up to 2 additional paid requests for one format repair and independent validation?'
                            + '\nOnly this NPC evidence and the invalid proposal will be sent. Strict validation and all write protections remain active.');
                        if (!approved) declineNotice = error.message;
                        return approved;
                    }, onProgress);
            } catch (error) {
                if (error.name === 'AbortError') throw error;
                if (error.retry || retry) {
                    pendingDraft = { ...context, retry: error.retry ?? retry, failure: error.retry ? '' : error.message };
                    activity.hidden = true;
                    return;
                }
                error.summaryGeneration = true;
                throw error;
            }
            if (!result) {
                progress.hidden = true;
                notice = declineNotice ? 'Summary generation cancelled · ' + declineNotice
                    : 'Summary generation cancelled.';
                return;
            }
            progress.value = progress.max;
            reasoningDetails.open = false;
            await task.check();
            pendingDraft = null;
            proposal = { group, state, result, template: context.template, rawOverrides: context.rawOverrides };
            notice = 'Summary validated. Review the diff before applying.';
        }
        function summaryWriter(journalLog, creating, onWrite = null) {
            task.writing = true;
            task.creating = creating;
            const io = hostIO({ context, scope, guard: task.guard, persist: journalLog.persist,
                verifyTimeout: settings.verifyTimeout,
                expect: expected => { task.expected = canonical(expected); },
                created: stored => { task.creating = false; task.expected = canonical(stored); },
                progress: onWrite ?? (uid => { label.textContent = 'Verifying UID ' + uid; progress.value++; }) });
            io.beforeDispatch = () => ensure(!task.stopAfterCurrent, 'Stopped. Check history for verified changes.');
            return io;
        }
        async function runOptimize(selection) {
            ensure(summaryConfigured() && !blockedReason, 'Optimize unavailable. Check connection and History.');
            await task.check();
            const limit = settings.summaryInputLimit;
            const all = optimizationRows(analyze(task.data, settings.recent), limit);
            const rows = selection ? all.filter(row => row.uid === selection.uid) : all;
            ensure(!selection || rows.length === 1, 'Summary selection changed. Scan again.');
            const candidates = rows.filter(row => !row.reason);
            if (!candidates.length) {
                optimization = { rows, counter: { name: 'unavailable' } };
                return;
            }
            let counter;
            try { counter = exactTokenizer(await import('../../../tokenizers.js')); }
            catch {
                optimization = { counter: { name: 'unavailable' }, rows: rows.map(row => ({ ...row,
                    reason: row.reason || 'Select a SillyTavern tokenizer supporting exact encoding and decoding.' })) };
                return;
            }
            const profile = availableProfiles.find(p => p.id === settings.summaryProfile);
            const target = selection ? '\n' + rows[0].name + ' · UID ' + selection.uid : '';
            const edited = selection?.editedText !== undefined;
            if (edited) ensure(selection.editedText.trim() && selection.editedText.length <= limit, 'Check edited draft size.');
            if (edited ? !confirm(scopeLabel(scope) + target + '\nSend original and edited draft to ' + profile.name
                + ' for one paid validation request? No changes will be applied.')
                : !confirm(scopeLabel(scope) + target + '\nOptimize ' + candidates.length + ' of ' + all.length
                + ' active summaries with ' + profile.name + '? Up to ' + candidates.length * 2
                + ' paid model requests. Only each individual summary is sent. Tokenizer: ' + counter.name
                + '. No changes until you confirm the selection.')) return;
            const config = { service: await getProfileService(), profileId: profile.id,
                maxTokens: settings.summaryTokens, timeout: settings.summaryTimeout, extractData: false };
            progress.hidden = false;
            progress.max = candidates.length;
            progress.value = 0;
            const results = await assessOptimizations(rows, counter, config, signal, task.check, (row, stage) => {
                if (stage === 'Counting') progress.value++;
                label.textContent = 'Optimize ' + progress.value + '/' + progress.max + ' · ' + stage + ' · UID ' + row.uid;
            }, requestProfile, selection?.editedText);
            optimization = { rows: results, counter, limit };
        }
        async function saveOptimizations(selected) {
            ensure(summaryWritable && log && navigator.locks && selected.length
                && selected.every(row => optimization.rows.includes(row) && (row.validated || manuallyReviewed(row))), 'Invalid selection.');
            const manual = selected.filter(manuallyReviewed).map(row => row.uid);
            const manualStructure = selected.filter(row => manuallyReviewed(row) && row.structureChanges?.changed)
                .map(row => row.uid);
            if (!confirm(scopeLabel(scope) + '\nCreate and activate the selected replacements, then disable'
                + ' each corresponding original summary? Activation settings are copied unchanged.\nOriginal UIDs: '
                + selected.map(row => row.uid).join(', ')
                + (manual.length ? '\nManually reviewed without successful independent validation · UIDs: ' + manual.join(', ') : '')
                + (manualStructure.length ? '\nManual override includes structure changes · UIDs: ' + manualStructure.join(', ') : '')
                + '\nEach completed replacement has its own Undo.'
                + ' A failure stops subsequent writes. Confirm no other session is editing this book.')) return false;
            progress.hidden = false;
            progress.max = selected.length;
            progress.value = 0;
            await navigator.locks.request('npc-reconcile:' + scope.book, { ifAvailable: true }, async lock => {
                ensure(lock, 'Another tab is reconciling this book.');
                await task.check();
                const latest = journal(context());
                ensure(canonical(latest.history) === canonical(log.history), 'History changed. Review again.');
                let index = 0;
                await applyOptimizations({ selected, scope, data: task.data, log: latest, counter: optimization.counter,
                    limit: optimization.limit, guard: () => {
                        task.guard();
                        ensure(!task.stopAfterCurrent, 'Stopped. Check History for verified changes.');
                    }, writer: () => {
                        progress.value = index++;
                        return summaryWriter(latest, true, uid => {
                            label.textContent = 'Applying ' + index + '/' + selected.length + ' · Verifying UID ' + uid;
                        });
                    } });
            });
            notify('Optimization complete · ' + selected.length + ' summaries');
            return true;
        }
        async function continueSave(batch) {
            const plan = reports.get(batch)?.plan;
            ensure(historyWritable && plan && navigator.locks);
            const action = plan.replacement ? 'Leave UID ' + plan.uid + ' inactive and create and activate a new copy'
                : plan.allocate ? 'Create and activate the approved summary'
                : plan.active ? 'Keep the verified summary active' : 'Finish and activate the approved summary';
            if (!confirm(scopeLabel(scope) + '\n' + action + ' for ' + plan.name + (plan.allocate ? '?' : ' (UID ' + plan.uid + ')?')
                + (plan.remaining.length ? '\nDeactivate remaining source UIDs ' + plan.remaining.join(', ') : '\nNo sources left to deactivate.')
                + '\nNo model requests. Confirm no other session or editor is writing this book.')) return false;
            progress.hidden = false;
            progress.max = plan.remaining.length + 6;
            progress.value = 0;
            const saved = await navigator.locks.request('npc-reconcile:' + scope.book, { ifAvailable: true }, async lock => {
                ensure(lock, 'Another tab is reconciling this book.');
                const latest = journal(context());
                const unresolved = unresolvedSummaryBatches(latest.history, scope.book, task.data);
                ensure(unresolved.length === 1 && canonical(unresolved[0]) === canonical(batch)
                    && latest.history.filter(b => b.book === scope.book).at(-1)?.id === batch.id);
                await task.check();
                const io = summaryWriter(latest, Boolean(plan.allocate));
                if (plan.replacement) {
                    const prior = unresolved[0];
                    const freshPlan = await replacementPlan(prior, data, checkpoint(prior));
                    const next = await createSummaryBatch(scope, freshPlan.group, freshPlan.state,
                        freshPlan.content, freshPlan.template);
                    await io.check(data, 'createentry');
                    checkpoint(next, freshPlan.content);
                    // The first persist in applySummary commits both journal changes together.
                    prior.status = 'resolved';
                    latest.history.push(next);
                    const persist = io.persist;
                    io.persist = () => { persist(); checkpoint(prior, null); };
                    const result = await applySummary({ ...freshPlan, batch: next, data, io });
                    checkpoint(next, null);
                    return result;
                }
                const result = await resumeSummary({ batch: unresolved[0], data, draft: checkpoint(batch), io });
                checkpoint(batch, null);
                return result;
            });
            return { type: 'summary-applied', name: plan.name, uid: saved.uid };
        }
        async function applyProposal() {
            ensure(proposal && log && summaryWritable && navigator.locks, 'Summary writes unavailable');
            ensure(!unresolvedSummaryBatches(log.history, scope.book, task.data).length,
                'Resolve the unresolved summary batch in History before writing.');
            const { group, state, result, template, rawOverrides = [] } = proposal;
            const sourceUids = [...group.summaries, ...group.rows].map(row => row.entry.uid);
            const conflictFields = template.override ? activationConflictFields(group, template.placement ?? null) : [];
            const overrideText = template.override
                ? '\nActivation override for the new summary only: UID ' + template.uid
                    + '. Conflicting fields: ' + (conflictFields.join(', ') || 'none')
                    + '. Existing source activation values are not rewritten.' : '';
            const rawText = rawOverrides.length
                ? '\nRaw-evidence overrides used for generation only: '
                    + rawOverrides.map(override => 'UID ' + override.uid + ' block ' + override.blockId).join(', ')
                    + '. Source text and normal assessment protections are unchanged.' : '';
            const roleText = Object.hasOwn(template.placement || {}, 'role') ? 'role is set by entry placement'
                : 'role follows ' + (template.policy?.role === 'previous-summary' ? 'the previous summary' : 'the newest update');
            const activationText = template.policy
                ? 'Activation keys are merged across all sources; ' + roleText + '.'
                : 'Activation settings are copied from UID ' + template.uid + '.';
            const placementText = template.placement ? ' New summary placement: '
                + describePlacement(template.placement) + '.' : '';
            const text = 'Create and activate a validated summary, then deactivate the previous summary and all listed sources? '
                + activationText + placementText + ' Estimated new summary size ~'
                + Math.ceil(result.content.length / 4) + ' tokens.' + overrideText + rawText + winnerNotice(state);
            if (!confirm(scopeLabel(scope) + '\n' + text + '\nSource UIDs ' + sourceUids.join(', ')
                + '\nThe approved text will be kept in this tab for recovery until the save finishes or you close the attempt.'
                + '\nConfirm no other session or editor is writing this book.')) return false;
            progress.hidden = false;
            progress.max = sourceUids.length + 6;
            progress.value = 0;
            let newUid;
            await navigator.locks.request('npc-reconcile:' + scope.book, { ifAvailable: true }, async lock => {
                ensure(lock, 'Another tab is reconciling this book.');
                await task.check();
                const currentScan = analyze(task.data, settings.recent);
                const current = summaryGroup(currentScan, group.name);
                const rebuilt = summaryEvidence(current, settings.summaryInputLimit, rawOverrides, state.winners);
                ensure(!rebuilt.reason, rebuilt.reason || 'Summary evidence unavailable');
                ensure(canonical(rebuilt.rawOverrides ?? []) === canonical(rawOverrides),
                    'Summary raw override changed. Generate and approve again.');
                ensure(rebuilt.state && canonical(rebuilt.state) === canonical(state),
                    'Summary evidence changed. Generate and approve again.');
                const currentTemplate = activationTemplate(current, rebuilt.state, template.override ?? null, placement());
                ensure(currentTemplate.uid === template.uid
                    && canonical(activationValues(currentTemplate.entry)) === canonical(activationValues(template.entry))
                    && canonical(currentTemplate.policy ?? null) === canonical(template.policy ?? null)
                    && canonical(currentTemplate.placement ?? null) === canonical(template.placement ?? null)
                    && canonical(currentTemplate.override ?? null) === canonical(template.override ?? null),
                'Summary activation template changed. Generate and approve again.');
                const batch = await createSummaryBatch(scope, current, rebuilt.state, result.content, currentTemplate);
                log.history.push(batch);
                checkpoint(batch, result.content);
                const io = summaryWriter(log, true);
                const applied = await applySummary({ batch, name: current.name, state: rebuilt.state,
                    content: result.content, template: currentTemplate, data: task.data, io });
                checkpoint(batch, null);
                newUid = applied.uid;
            });
            notify('Summary compaction complete · UID ' + newUid);
            return { type: 'summary-applied', name: group.name, uid: newUid };
        }
        while (!signal.aborted) {
            task.guard();
            if (historyMode && !reports.size) {
                const batches = unresolvedSummaryBatches(log?.history || [], scope.book, task.data);
                if (batches.length && await savedStateMatches()) {
                    for (const batch of batches) {
                        const report = batch.awaitingCreate ? { unallocated: true } : await inspectSummaryBatch(batch, data);
                        if (report && historyWritable && batches.length === 1
                            && (!batch.awaitingCreate || context().SlashCommandParser?.commands?.createentry?.callback)
                            && log.history.filter(b => b.book === scope.book).at(-1) === batch) {
                            try { report.plan = await summaryContinuation(batch, data, checkpoint(batch)); }
                            catch {
                                if (report.canKeep && context().SlashCommandParser?.commands?.createentry?.callback) {
                                    try { report.plan = await replacementPlan(batch, data, checkpoint(batch)); }
                                    catch { /* Leave manual recovery available. */ }
                                }
                                report.problem = data.entries[batch.summaryUid]?.content || checkpoint(batch)
                                    ? 'The saved entry, sources or approval could not be matched. Resume is blocked.'
                                    : 'The approved text is missing. Try the original browser tab before closing this attempt.';
                            }
                        }
                        if (report?.canReview) report.canReview = historyWritable && batches.length === 1
                            && !summaryScanProblem(scan) && log.history.filter(b => b.book === scope.book).at(-1) === batch;
                        reports.set(batch, report);
                    }
                }
            }
            const choice = await action();
            if (choice === 'refreshHistory') return;
            if (choice === 'close') return;
            activity.hidden = true;
            footer.replaceChildren(); main.inert = true;
            try {
                if (choice?.type === 'optimizeOne') { await runOptimize(choice); continue; }
                if (choice === 'optimize') { await runOptimize(); continue; }
                if (choice === 'discardOptimizations') { optimization = null; continue; }
                if (choice?.type === 'applyOptimizations') {
                    if (await saveOptimizations(choice.selected)) return;
                    optimization.selection = choice.selected;
                    continue;
                }
                if (choice?.type === 'mode') { summaryMode = choice.summaryMode; continue; }
                if (choice?.type === 'resumeSummary') {
                    const result = await continueSave(choice.batch);
                    if (result) return result;
                    continue;
                }
                if (choice?.type === 'resolveSummary') {
                    const batch = choice.batch;
                    if (choice.reviewed) {
                        ensure(reports.get(batch)?.canReview);
                        if (!confirm('I reviewed the current entries and verified that the active originals cover the story. '
                            + 'Discard the outdated draft and close this attempt? UID ' + batch.summaryUid
                            + ' stays inactive. Only local history changes. A fresh assessment is required for a new summary.')) continue;
                    } else if (choice.keep) {
                        if (!confirm('Keep all originals active and leave UID ' + batch.summaryUid
                            + ' inactive? This closes the attempt and discards the saved draft in this tab. No lorebook changes or model requests.')) continue;
                    } else if (!confirm('Acknowledge manual resolution for summary batch ' + batch.id + '? This ends recovery and discards the saved draft in this tab. Only continue after inspecting and resolving every listed UID in World Info. This changes only the local journal, not the lorebook.\nUIDs '
                        + batch.items.map(item => item.uid).join(', '))) continue;
                    ensure(navigator.locks, 'Resolution lock unavailable');
                    const resolved = await navigator.locks.request('npc-reconcile:' + scope.book, { ifAvailable: true }, async lock => {
                        if (!lock) return false;
                        const latest = journal(context());
                        const current = latest.history.find(candidate => candidate.id === batch.id
                            && candidate.book === scope.book);
                        ensure(current?.status === batch.status && canonical(current.items) === canonical(batch.items),
                            'Summary batch changed. Review it again before resolution.');
                        if (choice.keep || choice.reviewed) {
                            const checked = await inspectSummaryBatch(current, data);
                            const eligible = choice.reviewed ? checked?.canReview
                                && canonical(latest.history) === canonical(log.history)
                                && !summaryScanProblem(analyze(data, settings.recent)) : checked?.canKeep;
                            if (!eligible || !await savedStateMatches())
                                return 'refresh';
                            task.guard();
                        }
                        resolveSummaryBatch(current, latest);
                        checkpoint(current, null);
                        return true;
                    });
                    if (resolved === 'refresh') { notify('Saved state changed. Check the entries again.'); return; }
                    if (!resolved) { notify('Another tab is writing this book. Resolution was not acknowledged.'); continue; }
                    notify('History updated. Run a fresh scan before writing.');
                    return { type: 'summary-resolved' };
                }
                if (choice === 'discardDraft' && pendingDraft) {
                    pendingDraft = null;
                    continue;
                }
                if (choice?.type === 'retrySummary' && pendingDraft) {
                    const { maxTokens } = choice;
                    ensure(Number.isSafeInteger(maxTokens) && maxTokens > 0 && maxTokens <= 128000,
                        'Invalid output limit');
                    const revise = pendingDraft.retry.action !== 'validate';
                    const question = pendingDraft.retry.action === 'clarify'
                        ? 'Send the draft, questions, highlighted references and all original NPC evidence for revision and independent validation? Up to 2 paid requests. Unresolved conflicts still block Apply.'
                        : revise
                        ? 'Send the draft, issues and original NPC evidence for revision and independent validation? Up to 2 paid requests.'
                        : 'Send the existing draft and original NPC evidence for validation only? 1 paid request.';
                    const rebuilt = summaryEvidence(pendingDraft.group, settings.summaryInputLimit,
                        pendingDraft.rawOverrides, choice.winners);
                    if (rebuilt.reason) {
                        pendingDraft.failure = rebuilt.reason;
                        continue;
                    }
                    if (!revise) ensure(canonical(rebuilt.state) === canonical(pendingDraft.state),
                        'Changed winners require a revised draft.');
                    pendingDraft.maxTokens = maxTokens;
                    if (!confirm(question + winnerNotice(rebuilt.state) + '\nOutput limit per request: ' + maxTokens + ' tokens. No changes will be applied.')) continue;
                    ensure(!unresolvedSummaryBatches(log.history, scope.book, task.data).length, 'Resolve the unresolved summary batch first.');
                    await task.check();
                    await runDraft({ ...pendingDraft, state: rebuilt.state, maxTokens });
                    continue;
                }
                if (choice?.type === 'summary') {
                    try {
                        await compact(choice.group, choice.activationOverride ?? null, choice.rawOverrides ?? [], choice.winners);
                    } catch (error) {
                        if (!error.summaryGeneration) throw error;
                        proposal = null;
                        progress.hidden = true;
                        activity.hidden = false;
                        activityStatus.textContent = 'Summary generation failed · ' + error.message;
                        notice = error.message;
                        label.textContent = notice;
                    }
                    continue;
                }
                if (choice === 'applySummary') {
                    const applied = await applyProposal();
                    if (applied) return applied;
                    continue;
                }
                if (proposal && choice === 'review') { proposal = null; continue; }
                if (choice === 'history' || choice === 'review') { historyMode = choice === 'history'; continue; }
                if (choice === 'setup') {
                    manager.open = true;
                    requestAnimationFrame(() => { manager.scrollIntoView({block:'nearest'}); password.focus(); });
                    return;
                }
                if (choice === 'summarySetup') {
                    summaryManager.open = true;
                    requestAnimationFrame(() => { summaryManager.scrollIntoView({ block: 'nearest' }); profileSelector.focus(); });
                    return;
                }
                if (choice === 'migrate') {
                    ensure(writable && navigator.locks, 'Migration writes unavailable');
                    const approvedPlacement = placement();
                    const plan = migrationPlan(data, approvedPlacement);
                    if (!plan.changes.length) {
                        notify('All ' + plan.entryCount + ' recognized update entries already use this placement.');
                        continue;
                    }
                    const uids = [...new Set(plan.changes.map(change => change.uid))];
                    if (!confirm(scopeLabel(scope) + '\nMigrate all ' + plan.entryCount
                        + ' recognized update entries to ' + describePlacement(approvedPlacement) + '? '
                        + plan.changes.length + ' fields on ' + uids.length + ' entries will change.\nUIDs ' + uids.join(', ')
                        + '\nContent, profiles, activation state and non-placement fields stay unchanged. No model requests are sent.'
                        + '\nConfirm no other session or editor is writing this book.')) continue;
                    progress.hidden = false;
                    progress.className = 'nr-migration-progress';
                    progress.max = plan.changes.length;
                    progress.value = 0;
                    progress.setAttribute('aria-label', 'Update entry migration progress');
                    progress.setAttribute('aria-valuetext', '0 of ' + plan.changes.length + ' fields verified');
                    label.textContent = 'Migration · 0/' + plan.changes.length + ' fields verified';
                    let result;
                    await navigator.locks.request('npc-reconcile:' + scope.book, { ifAvailable: true }, async lock => {
                        ensure(lock, 'Another tab is reconciling this book.');
                        await task.check();
                        task.writing = true;
                        const io = hostIO({ context, scope, guard: task.guard, persist: () => {},
                            verifyTimeout: settings.verifyTimeout,
                            expect: expected => { task.expected = canonical(expected); },
                            progress: uid => { label.textContent = 'Writing migration UID ' + uid
                                + ' · ' + progress.value + '/' + progress.max + ' verified'; } });
                        io.beforeDispatch = () => ensure(!task.stopAfterCurrent, 'Stopped. Inspect the last migration field before retrying.');
                        result = await migrateUpdateEntries({ data: task.data, placement: approvedPlacement, io,
                            onProgress: ({ uid, field, completed, total }) => {
                                progress.value = completed;
                                progress.setAttribute('aria-valuetext', completed + ' of ' + total + ' fields verified');
                                label.textContent = 'Migration verified ' + completed + '/' + total
                                    + ' · UID ' + uid + ' · ' + field;
                            } });
                        task.writing = false;
                    });
                    label.textContent = 'Migration complete · ' + result.changedFields + '/'
                        + plan.changes.length + ' fields verified';
                    notify('Migration complete · ' + result.changedEntries + ' entries · '
                        + result.changedFields + ' fields verified.');
                    return;
                }
                if ((choice === 'assess' || choice === 'apply') && recoveryPending(scope.book, task.data)) return;
                if (choice === 'assess') {
                    const missing = pending();
                    const reassess = !missing.some(([,rows])=>rows.length);
                    const groups = reassess ? scan.groups.map(g => [g,g.candidates]) : missing;
                    if (await assessGroups(groups, reassess)) selected.clear();
                    continue;
                }
                ensure(!unresolvedSummaryBatches(log?.history || [], scope.book, task.data).length,
                    'Resolve the unresolved summary batch in History before writing.');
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
                const summaryUndo = undo && choice.kind === 'summary';
                const items = undo ? summaryUndo ? await restorableSummary(batch, data, log.history)
                    : await restorable(batch, data, log.history) : batch.items;
                if (!items.length) { notify('No unchanged, verified entries remain for this batch.'); continue; }
                const summary = summaryUndo ? 'Undo this summary compaction with ordered recovery? Prior entries are restored before the created summary is deactivated.'
                    : undo ? 'Restore ' + items.length + ' verified entries?'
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
                    if (summaryUndo) await undoSummary({ batch, items, data, io });
                    else await apply({ batch, items, rows, undo, data, recent: settings.recent, io });
                });
                notify(summaryUndo ? 'Summary compaction undo complete.'
                    : items.length + (undo ? ' entries restored.' : ' entries deactivated.'));
                return;
            } finally { main.inert = false; }
        }
    }
}

context().eventSource.on(context().eventTypes.APP_READY, start);
