import { estimate, invalidScopes } from './analysis.js';
import { scoreFailures } from './decision.js';
import { OPTIMIZE_PROMPT_VERSION, conflictOptions, DEFAULT_SUMMARY_INPUT_LIMIT, malformedRawTargets, summaryEvidence, winnerText } from './summary.js';
import { activationConflictFields, activationSources, activationTemplate, summaryIdentityProblem } from './summary-workflow.js';
import { eligible, selectionRequestLimit, selectionSets } from './workflow.js';
import { confirmManualReview, manuallyReviewed } from './optimize.js';
import { describePlacement } from './placement.js';

export function el(parent, tag, text = '', cls = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    node.className = cls;
    parent.append(node);
    return node;
}
export function button(parent, label, action, cls = '') {
    const b = el(parent, 'button', label, 'menu_button ' + cls);
    b.type = 'button';
    b.onclick = action;
    return b;
}

export function renderSummaryRecovery(main, batch, report, choose, data) {
    const card = el(main, 'section', '', 'nr-recovery');
    el(card, 'h3', report?.plan || report?.stoppedEarly ? 'Summary save interrupted' : 'Check the summary and originals');
    const writing = batch.items.find(item => item.field);
    if (writing) el(card, 'div', 'Last unconfirmed field · UID ' + writing.uid + ' · ' + writing.field);
    let alternatives = card;
    if (report?.plan) {
        const { name, uid, content, remaining, active } = report.plan;
        el(card, 'p', name + ' · Validated summary available. No model requests needed.');
        const step = report.plan.replacement
            ? 'Leave UID ' + uid + ' inactive and save the approved text in a new entry'
            : report.plan.allocate ? 'Create and activate the summary'
            : (active ? 'Summary already active' : 'Finish saving and activate the summary') + ' · UID ' + uid;
        el(card, 'p', step + '. Originals left to deactivate: ' + remaining.length + '.');
        const preview = el(card, 'details');
        el(preview, 'summary', 'Review validated summary');
        el(preview, 'pre', content);
        button(card, report.plan.replacement ? 'Save validated copy' : 'Resume save', () => choose({ type: 'resumeSummary', batch }), 'nr-primary');
        alternatives = el(card, 'details');
        el(alternatives, 'summary', 'Other recovery options');
    } else if (report?.unallocated) {
        el(card, 'p', report.problem || 'The save stopped before creating an entry. Check the connection and try again.');
    } else if (report) {
        if (report.problem) el(card, 'p', report.problem);
        const { uid, state, count, changed } = report;
        el(card, 'p', 'New summary entry · UID ' + uid + ' · ' + state);
        if (!changed.length) el(card, 'p', 'All ' + count + ' originals are active and unchanged.');
        else {
            const { modified, inactive, missing, ambiguous } = report;
            el(card, 'p', (count - changed.length + modified.length) + ' of ' + count
                + ' originals are active. ' + (count - changed.length) + ' match the approved active entries.');
            if (report.comparison) {
                const { unchanged, identity, summaries, draftMatches, clean, activeUpdates } = report.comparison;
                el(card, 'p', unchanged + ' of ' + inactive.length + ' inactive originals match except for deactivation.');
                el(card, 'p', draftMatches ? 'Saved draft matches approved text.' : 'Approved draft not verified.');
                if (!identity) el(card, 'p', 'Original NPC identity could not be verified.');
                else {
                    el(card, 'p', 'Active updates for this NPC: ' + activeUpdates);
                    if (!summaries.length) el(card, 'p', 'No active summary found for this NPC.');
                    for (const summary of summaries)
                        el(card, 'p', 'Active summary UID ' + summary.uid
                            + (summary.exact ? ' matches approved text.' : ' differs from approved text.'));
                }
                if (!clean) el(card, 'p', 'The current scan also reports a summary conflict or incomplete evidence.');
                const details = el(card, 'details');
                el(details, 'summary', 'Compare current text before manual resolution');
                const ids = new Set([...summaries.map(s => s.uid), ...batch.items.map(i => i.uid)]);
                for (const id of ids) {
                    const source = data.entries[id];
                    if (!source) continue;
                    el(details, 'h4', 'UID ' + id + (source.disable ? ' · inactive' : ' · active'));
                    el(details, 'pre', source.content);
                }
            }
            for (const [label, ids] of [['Active but changed', modified], ['Inactive', inactive],
                ['Missing', missing], ['Cannot verify', ambiguous]])
                if (ids.length) el(card, 'p', label + ' · ' + ids.join(', '));
        }
    } else {
        el(card, 'p', 'The saved state could not be verified. Check again before proceeding.');
    }
    if (report?.canReview && !report.plan) {
        el(card, 'p', 'This earlier attempt stopped before deactivation. Closing the dialog leaves it pending. Review the current entries before discarding the outdated draft.');
        const preview = el(card, 'details');
        el(preview, 'summary', 'Review current entries');
        for (const item of batch.items) {
            const entry = data.entries[item.uid];
            el(preview, 'h4', 'UID ' + item.uid + (entry.disable ? ' · inactive' : ' · active'));
            el(preview, 'pre', JSON.stringify(entry, null, 2));
        }
        button(preview, 'Keep reviewed entries and discard draft',
            () => choose({ type: 'resolveSummary', batch, reviewed: true }));
    } else if (report?.canKeep) {
        el(alternatives, 'p', 'Leave the unfinished entry inactive. Confirm to close this attempt, then run a fresh scan. No model request or lorebook edit is needed.');
        button(alternatives, 'Keep originals and close attempt', () => choose({ type: 'resolveSummary', batch, keep: true }));
    } else {
        el(alternatives, 'p', 'Reload the page to leave this dialog. Open World Info and select “' + batch.book + '”.');
        el(alternatives, 'p', report?.stoppedEarly && !report.changed.length && report.state === 'active'
            ? 'Inspect UID ' + report.uid + '. If it is the unfinished entry from this attempt, disable only that entry. Leave the originals active.'
            : 'Inspect the listed entries. Make sure the full story is covered by active entries without duplication. If unsure, leave the attempt open.');
        el(alternatives, 'p', 'Return to NPC Reconcile → Reconciliation history. Acknowledge only after checking the result. This updates local history only.');
        button(alternatives, 'Acknowledge manual resolution', () => choose({ type: 'resolveSummary', batch }));
    }
    const details = el(card, 'details');
    el(details, 'summary', 'Operation details · ' + batch.time);
    el(details, 'small', batch.id);
    for (const item of batch.items) el(details, 'div', 'UID ' + item.uid + ' · ' + item.operation + ' · ' + item.status);
}

const states = { ready: 'Eligible', pending: 'To assess', protected: 'Protected', all: 'All' };
const reasons = {
    fullySuperseded: 'Assessment could not confirm full replacement',
    uniqueInformation: 'May contain unique lasting information',
    historicalSignificance: 'May document a turning point',
    relationshipDevelopment: 'May explain how the relationship developed',
    unresolvedConsequences: 'May contain an unresolved commitment or conflict',
    continuityRisk: 'Removing this could break continuity',
    'Current information': 'Still provides a current relationship value',
    'Unresolved update identity in this book': 'Unresolved entries elsewhere in this book protect every NPC',
    'Other attributes': 'Contains facts beyond relationship updates',
    'Recent update': 'Inside the protected recent window',
    'Summary coverage': 'At or before the active summary coverage boundary',
    'Conflicting active summaries': 'Multiple active summaries require manual resolution',
};
const scoreNames = {
    fullySuperseded: 'Fully replaced', uniqueInformation: 'Unique facts',
    historicalSignificance: 'Historical significance', relationshipDevelopment: 'Relationship development',
    unresolvedConsequences: 'Unresolved consequences', continuityRisk: 'Continuity risk',
};

const protectionScope = protection => protection.scope === 'dependency' ? ' · dependent evidence'
    : protection.scope === 'book' ? ' · book scope'
    : protection.scope === 'group' ? ' · NPC scope'
    : protection.scope === 'entry' ? ' · entry scope' : '';
const protectionBase = protection => protection.message === 'Unresolved update identity in this book'
    && protection.scope !== 'book' ? 'Unresolved update identity in this NPC'
    : reasons[protection.message] || protection.message;
const protectionText = protection => {
    const base = protectionBase(protection);
    if (protection.kind !== 'evidence') return base;
    const source = protection.sourceUid == null ? '' : ` · UID ${protection.sourceUid}`;
    const block = protection.sourceBlock ? ` · Block ${protection.sourceBlock}` : '';
    return `Unresolved evidence · ${base}${source}${block}${protectionScope(protection)}`;
};
const protectionGroupText = (protection, count) => {
    const base = protectionBase(protection);
    return protection.kind === 'evidence'
        ? `${count} × Unresolved evidence · ${base}${protectionScope(protection)}`
        : `${count} × ${base}`;
};

export function protectionReasons(group, row) {
    const lines = row.protections?.length ? row.protections.map(protectionText)
        : (row.reasons?.length ? row.reasons : [row.reason]).filter(Boolean)
            .map(reason => reasons[reason] || reason);
    const d = row.decision;
    if (!d) return lines;
    if (d.reason && !Object.hasOwn(scoreNames, d.reason) && d.reason !== 'Incomplete or invalid response') {
        lines.push(d.reason);
        if (!Object.keys(d.scores || {}).length) return lines;
    }
    for (const { name, p, invalid } of scoreFailures(d.scores)) {
        if (invalid) {
            lines.push(scoreNames[name] + ' · Missing or invalid score');
            continue;
        }
        const minimum = name === 'fullySuperseded';
        const rounded = Number((p * 100).toFixed(2));
        const value = rounded === (minimum ? 90 : 10) ? (minimum ? '<90' : '>10') : rounded;
        lines.push(reasons[name] + ' · ' + value + '% (required ' + (minimum ? '≥90%' : '≤10%') + ')');
    }
    return lines;
}

const protectionSummary = (row, lines) => {
    if (!row.protections?.length) return { lines, details: [] };
    const protectionLines = row.protections.map(protectionText), groups = new Map();
    row.protections.forEach((protection, index) => {
        const key = JSON.stringify([protection.kind, protection.message, protection.scope,
            protection.blocksAssessment, protection.category, protection.carryable,
            protection.summaryDisposition]);
        if (!groups.has(key)) groups.set(key, { protection, indices: [] });
        groups.get(key).indices.push(index);
    });
    if (![...groups.values()].some(group => group.indices.length > 1)) return { lines, details: [] };
    const summary = [];
    for (const { protection, indices } of groups.values())
        summary.push(indices.length === 1 ? protectionLines[indices[0]]
            : protectionGroupText(protection, indices.length));
    summary.push(...lines.slice(protectionLines.length));
    return { lines: summary, details: protectionLines };
};

export function classify(group, row) {
    if (row.reason || row.evidenceComplete === false) return 'protected';
    if (!row.decision) return 'pending';
    return eligible(row) ? 'ready' : 'protected';
}

function evidence(details, row, usage, protectionLines = []) {
    if (protectionLines.length) {
        el(details, 'small', 'Protection sources · full list');
        for (const line of protectionLines) el(details, 'div', '• ' + line, 'nr-reason nr-protection-detail');
    }
    const pair = el(details, 'div', '', 'nr-pair');
    const original = el(pair, 'div');
    el(original, 'small', 'Original update');
    el(original, 'pre', row.entry.content);
    const replacements = el(pair, 'div');
    el(replacements, 'small', 'What stays active');
    if (!row.replacements.length) el(replacements, 'p', 'No verified replacement.');
    for (const {from,to} of row.replacements) {
        const fact = el(replacements, 'div', '', 'nr-fact');
        el(fact, 'b', from.counterpart + ' · ' + from.property);
        el(fact, 'div', from.value + ' → ' + to.value);
        el(fact, 'span', 'UID ' + to.uid + ' · ' + to.timestamp);
    }
    const d = row.decision;
    if (!d) return;
    const scores = el(details, 'div', '', 'nr-scores');
    for (const [k,v] of Object.entries(d.scores || {})) {
        const pass = k === 'fullySuperseded' ? v >= .90 : v <= .10;
        const cell = el(scores, 'div', '', pass ? 'nr-ready' : 'nr-protected');
        el(cell, 'span', scoreNames[k]);
        el(cell, 'b', String(v) + (k === 'fullySuperseded' ? ' / ≥ 0.90' : ' / ≤ 0.10'));
    }
    el(details, 'div', 'Assessment result' + (row.reused ? ' · reused from an earlier pass' : '') + usage(d), 'nr-help');
}

export function renderReview({ scan, main, footer, label, selected, writable, choose, configured, usage, notice,
    summaryMode = false, summaryEnabled = false, summaryConfigured = false, summaryWritable = false,
    summaryInputLimit = DEFAULT_SUMMARY_INPUT_LIMIT, writeBlocked = '', placement = null }) {
    if (notice) {
        const panel = el(main, 'div', notice, 'nr-reason nr-persistent-notice');
        panel.setAttribute('role', 'status');
    }
    if (placement) {
        const migrate = button(footer, 'Migrate all update entries', () => choose('migrate'));
        migrate.disabled = !writable || Boolean(writeBlocked);
        migrate.setAttribute('title', 'Apply ' + describePlacement(placement)
            + ' to existing update entries after confirmation');
    }
    if (summaryEnabled) {
        const modes = el(main, 'div', '', 'nr-modes');
        for (const [mode, title] of [[false, 'Review updates'], [true, 'NPC summaries']]) {
            const tab = button(modes, title, () => {
                if (summaryMode !== mode) choose({ type: 'mode', summaryMode: mode });
            });
            tab.setAttribute('aria-pressed', String(mode === summaryMode));
        }
    }
    if (summaryEnabled && summaryMode) {
        label.textContent = writeBlocked || (!summaryWritable ? 'Review only. Summary writes are unavailable.'
            : !summaryConfigured ? 'Set up a summary connection to create drafts.'
            : 'Choose an NPC to draft a summary. Review it before applying any changes.');
        button(footer, 'History', () => choose('history'));
        const section = el(main, 'section', '', 'nr-summary-section');
        const count = scan.groups.reduce((n, g) => n + g.summaries.length, scan.invalid.filter(r => r.summary).length);
        if (count) {
            el(section, 'h3', 'Optimize active summaries');
            el(section, 'p', count + ' active · Validated drafts saving at least 15% are preselected. Updates stay unchanged.', 'nr-help');
            button(section, 'Optimize', () => choose('optimize')).disabled = !summaryConfigured || Boolean(writeBlocked);
            const individual = el(section, 'details');
            el(individual, 'summary', 'Optimize one NPC');
            for (const group of scan.groups) {
                if (group.summaries.length !== 1) continue;
                const uid = group.summaries[0].entry.uid;
                button(individual, 'Optimize ' + group.name + ' · UID ' + uid,
                    () => choose({ type: 'optimizeOne', uid })).disabled = !summaryConfigured || Boolean(writeBlocked);
                const edit = el(individual, 'details');
                el(edit, 'summary', 'Check edited draft · UID ' + uid);
                const input = el(edit, 'textarea', '', 'text_pole');
                input.rows = 8;
                input.spellcheck = false;
                input.placeholder = 'Paste the complete edited npc_update block';
                input.setAttribute('aria-label', 'Edited draft for UID ' + uid);
                const check = button(edit, 'Validate edited draft · UID ' + uid,
                    () => choose({ type: 'optimizeOne', uid, editedText: input.value }));
                check.disabled = true;
                input.oninput = () => { check.disabled = !input.value.trim() || !summaryConfigured || Boolean(writeBlocked); };
            }
        }
        el(section, 'h3', 'Combine updates by NPC');
        el(section, 'p', 'Applying a summary replaces all active updates for that NPC, including protected updates and any previous summary. The originals are deactivated, never deleted.', 'nr-help');
        el(section, 'p', 'Up to 2 paid requests per draft for generation and validation. Repairs require separate approval.', 'nr-cost');
        if (!summaryConfigured) button(section, 'Set up summary connection', () => choose('summarySetup'), 'nr-primary');
        if (!scan.groups.length) el(section, 'p', 'No NPCs found in this lorebook.');
        const inactive = scan.groups.filter(group => !group.rows.length);
        const archive = document.createElement('details');
        archive.hidden = !inactive.length;
        el(archive, 'summary', 'No new updates (' + inactive.length + ')');
        const identityProblem = summaryIdentityProblem(scan);
        if (identityProblem) el(section, 'div', identityProblem, 'nr-reason');
        for (const group of scan.groups) {
            const built = summaryEvidence(group, summaryInputLimit);
            let template, activationError = '';
            let sources = [], conflictFields = [];
            try {
                sources = activationSources(group);
                conflictFields = activationConflictFields(group, placement);
            } catch (error) {
                activationError = error.message;
                sources = []; conflictFields = [];
            }
            if (!identityProblem && !built.reason && !activationError) {
                try { template = activationTemplate(group, built.state, null, placement); }
                catch (error) { activationError = error.message; }
            }
            const row = el(group.rows.length ? section : archive, 'div', '', 'nr-summary-row');
            const info = el(row, 'div');
            el(info, 'strong', group.name);
            const previous = group.summaries[0];
            el(info, 'div', group.rows.length + (group.rows.length === 1 ? ' active update' : ' active updates')
                + (previous ? ' · Includes existing summary' : ''), 'nr-help');
            const rawTargets = malformedRawTargets(group);
            const action = button(row, previous ? 'Update summary' : 'Create summary',
                () => choose({ type: 'summary', group, activationOverride: selectedActivation(), rawOverrides: selectedRaw(), winners }), 'nr-primary');
            action.hidden = !group.rows.length || !summaryConfigured;
            const winners = [];
            showConflicts(row, built.state ?? group, winners, false, () => refreshOverrides());
            const overrideReason = el(row, 'div', '', 'nr-reason');
            const options = el(row, 'details', '', 'nr-options');
            options.hidden = !group.rows.length;
            el(options, 'summary', (activationError && conflictFields.length) || rawTargets.length
                ? 'Review settings and sources' : 'Sources and advanced settings');

            if (template) el(options, 'div', 'Activation template UID ' + template.uid
                + (template.policy ? ' · Keys merged · '
                    + (Object.hasOwn(template.placement || {}, 'role') ? 'Role from entry placement' : 'Role from '
                        + (template.policy.role === 'previous-summary' ? 'previous summary' : 'newest update')) : '')
                + (template.placement ? ' · ' + describePlacement(template.placement) : ''), 'nr-help');
            let activationSelector = null;
            const rawBoxes = [];
            const selectedActivation = () => {
                if (!activationSelector?.value) return null;
                const uid = Number(activationSelector.value);
                return Number.isSafeInteger(uid) ? { kind: 'activation-template', uid, confirmed: true } : null;
            };
            const selectedRaw = () => rawBoxes.filter(box => box.checked).map(box => ({
                kind: 'malformed-raw', uid: box.rawTarget.uid, blockId: box.rawTarget.blockId,
                confirmed: true, issues: structuredClone(box.rawTarget.issues),
            }));
            const refreshOverrides = () => {
                const activationOverride = selectedActivation(), rawOverrides = selectedRaw();
                const preview = summaryEvidence(group, summaryInputLimit, rawOverrides, winners);
                let previewReason = identityProblem || preview.reason || '';
                if (!previewReason) {
                    try { activationTemplate(group, preview.state, activationOverride, placement); }
                    catch (error) { previewReason = error.message; }
                }
                const unavailable = !summaryWritable || !summaryConfigured || Boolean(writeBlocked);
                action.disabled = unavailable || Boolean(previewReason || (activationError && !sources.length));
                const override = activationOverride || rawOverrides.length;
                action.textContent = override ? 'Draft with selected settings' : previous ? 'Update summary' : 'Create summary';
                overrideReason.textContent = previewReason === 'Conflicting activation settings across summary sources'
                    ? 'Updates use different activation settings. Choose a source below to use its settings.'
                    : previewReason || (sources.length ? '' : activationError);
                overrideReason.hidden = !group.rows.length || !overrideReason.textContent || Boolean(identityProblem);
            };
            if (conflictFields.length) {
                const override = el(options, 'div', '', 'nr-summary-override');
                el(override, 'div', 'Settings that differ: ' + conflictFields.join(', '), 'nr-help');
                activationSelector = el(override, 'select', '', 'text_pole');
                activationSelector.setAttribute('aria-label', 'Activation template for ' + group.name);
                const placeholder = el(activationSelector, 'option', 'Choose a source for activation settings');
                placeholder.value = '';
                for (const source of sources) {
                    const title = source.row === previous ? 'Current summary'
                        : source.row.blocks?.[0]?.timestamp?.replace('T', ' ') || 'Update';
                    const option = el(activationSelector, 'option', title + ' · UID ' + source.uid);
                    option.value = String(source.uid);
                }
                activationSelector.value = '';
                const settings = el(override, 'div', '', 'nr-help');
                activationSelector.onchange = () => {
                    const source = sources.find(item => String(item.uid) === activationSelector.value);
                    settings.textContent = source ? conflictFields.map(field =>
                        field + ' = ' + (JSON.stringify(source.values[field]) ?? 'default')).join(' · ') : '';
                    refreshOverrides();
                };
                el(override, 'p', 'Only the new summary will use these settings. Source settings stay unchanged.', 'nr-help');
            }
            if (rawTargets.length) {
                const override = el(options, 'div', '', 'nr-summary-override');
                el(override, 'div', 'Malformed relationship blocks:', 'nr-reason');
                for (const target of rawTargets) {
                    const label = el(override, 'label', '', 'nr-help');
                    const box = el(label, 'input');
                    box.type = 'checkbox';
                    box.value = target.blockId;
                    box.rawTarget = target;
                    box.onchange = refreshOverrides;
                    rawBoxes.push(box);
                    el(label, 'span', ' UID ' + target.uid + ' · Block ' + target.blockId
                        + ' · ' + target.issues.length + ' malformed issue(s)');
                }
                el(override, 'p', 'Include checked blocks as original text only. These choices combine with your activation settings. Regular update protections stay in place.', 'nr-help');
            }
            const sourcesPanel = el(options, 'details');
            el(sourcesPanel, 'summary', 'Source IDs');
            el(sourcesPanel, 'div', group.rows.map(item => item.entry.uid).join(', '), 'nr-help');
            refreshOverrides();
            if (previous) {
                const details = el(row, 'details');
                el(details, 'summary', 'Current summary');
                el(details, 'pre', previous.entry.content);
            }
        }
        section.append(archive);
        return;
    }
    const invalid = invalidScopes(scan);
    const displayInvalid = (row, scope) => ({ ...row,
        protections: row.protections.map(protection => ({ ...protection, scope })) });
    const scoped = new Map();
    for (const row of invalid.group) {
        if (!scoped.has(row.identityName)) scoped.set(row.identityName,
            { name: row.identityName + ' · unresolved entries', rows: [], blocks: [] });
        scoped.get(row.identityName).rows.push(displayInvalid(row, 'group'));
    }
    const groups = [...scan.groups, ...scoped.values()];
    if (invalid.book.length) groups.push({ name: 'Unresolved entries · book-wide',
        rows: invalid.book.map(row => displayInvalid(row, 'book')), blocks: [] });
    const entries = groups.flatMap(group => group.rows.map(row => ({group, row, state:classify(group,row)})));
    const ready = entries.filter(e => e.state === 'ready');
    const pending = entries.filter(e => e.state === 'pending');
    const canAssess = groups.some(g => g.candidates?.length);
    const checks = [];
    let filter;
    const guidance = writeBlocked || (!writable ? 'Review only. Changes are unavailable.'
        : !entries.length ? 'No active NPC updates found. Check the selected lorebook.'
        : ready.length ? 'Choose which updates to deactivate. You’ll confirm the selection before anything changes.'
        : pending.length && !configured ? 'Set up assessment to check whether newer updates fully replace these entries.'
        : pending.length ? 'The model checks whether newer updates cover the same facts. You decide what to deactivate afterwards.'
        : 'No updates to deactivate. Protected entries stay active.');
    const filters = el(main, 'div', '', 'nr-metrics');
    if (invalid.book.length) el(main, 'p', 'Unresolved entries (UID '
        + invalid.book.map(row => row.entry.uid).join(', ')
        + ') protect every NPC in this book. Repair or disable them in World Info, then scan again.', 'nr-help');
    if (invalid.group.length) el(main, 'p', 'Unresolved entries (UID '
        + invalid.group.map(row => row.entry.uid).join(', ')
        + ') protect only their identified NPC groups. Repair or disable them in World Info, then scan again.', 'nr-help');
    const list = el(main, 'div');
    const tabs = new Map();
    function show(key) {
        filter = key;
        for (const [k,tab] of tabs) tab.setAttribute('aria-pressed', String(k === filter));
        list.replaceChildren();
        checks.length = 0;
        for (const group of groups) {
            const visible = entries.filter(e => e.group === group && (filter === 'all' || filter === e.state));
            if (!visible.length) continue;
            const head = el(list, 'div', '', 'nr-group');
            el(head, 'strong', group.name);
            el(head, 'span', visible.length + (visible.length === 1 ? ' update' : ' updates'));
            for (const {row,state} of visible) {
                const wrap = el(list, 'div', '', 'nr-row nr-' + state);
                if (state === 'ready') {
                    const box = el(wrap, 'input');
                    box.type = 'checkbox';
                    box.checked = selected.has(row);
                    box.setAttribute('aria-label', 'Select ' + group.name + ' UID ' + row.entry.uid);
                    box.onchange = () => {
                        if (box.checked) selected.add(row);
                        else selected.delete(row);
                        update();
                    };
                    checks.push({box,row,wrap});
                }
                const details = el(wrap, 'details'), summary = el(details, 'summary');
                if (filter === 'all') el(summary, 'span', states[state], 'nr-badge');
                else summary.className = 'nr-filtered';
                const info = el(summary, 'div');
                const stamp = row.blocks.map(b=>b.timestamp).filter(Boolean).join(', ');
                const first = row.replacements[0];
                const more = row.replacements.length - 1;
                el(info, 'b', first ? first.from.counterpart + ' · ' + first.from.property
                    + (more ? ' +' + more : '') : 'Update');
                const reasonView = state === 'protected'
                    ? protectionSummary(row, protectionReasons(group, row)) : { lines: [], details: [] };
                if (state === 'protected') {
                    const reason = reasonView.lines[0] || 'Incomplete assessment';
                    el(info, 'div', reason.split(' · ')[0].replace(/^.*Unresolved evidence$/, 'Conflicting or incomplete information'), 'nr-preview');
                    for (const line of reasonView.lines) el(details, 'div', '• ' + line, 'nr-reason');
                } else {
                    if (first) el(info, 'div', first.from.value + ' → ' + first.to.value, 'nr-preview');
                    el(details, 'div', state === 'ready' ? 'Passed assessment checks'
                        : 'Assessment pending' + (group.parseComplete === false || group.currentComplete === false
                            ? ' · incomplete evidence' : ''), 'nr-reason');
                }
                el(summary, 'span', stamp.split(', ')[0].replace('T',' ') || 'View details', 'nr-tokens');
                el(details, 'div', 'UID ' + row.entry.uid + ' · ~' + row.tokens + ' tokens · ' + stamp, 'nr-help');
                evidence(details, row, usage, reasonView.details);
            }
        }
        update();
    }
    for (const [key,name] of Object.entries(states)) {
        const count = key === 'all' ? entries.length : entries.filter(e => e.state === key).length;
        const tab = button(filters, '', () => show(key), 'nr-' + key);
        tab.disabled = !count;
        el(tab,'small',name);
        el(tab,'strong',String(count));
        tabs.set(key,tab);
    }
    const summary = el(footer, 'div', '', 'nr-selection');
    summary.setAttribute('aria-live','polite');
    const actions = el(footer, 'div', '', 'nr-actions');
    button(actions, 'History', () => choose('history'), writeBlocked ? 'nr-primary' : '');
    let assess;
    if (canAssess && !writeBlocked) {
        if (!configured) button(actions, 'Set up assessment', () => choose('setup'), 'nr-primary');
        else assess = button(actions, pending.length ? 'Assess candidates' : 'Reassess candidates',
            () => choose('assess'), pending.length && !ready.length ? 'nr-primary' : '');
    }
    const select = button(actions, 'Select eligible', () => {
        if (selected.size === ready.length) selected.clear();
        else for (const {row} of ready) selected.add(row);
        if (filter !== 'all' && filter !== 'ready') show('ready');
        else update();
    });
    select.hidden = !ready.length || !writable;
    const apply = button(actions,'Deactivate selected',()=>choose('apply'),'nr-primary');
    apply.hidden = select.hidden;
    function update() {
        for (const {box,row,wrap} of checks) {
            box.checked = selected.has(row);
            wrap.setAttribute('data-selected', String(box.checked));
        }
        if (assess) assess.hidden = selected.size > 0;
        select.textContent = selected.size && selected.size === ready.length ? 'Clear selection' : 'Select eligible';
        apply.disabled = !writable || !selected.size;
        const count = selectionRequestLimit(selectionSets(scan.groups, selected));
        apply.textContent = count ? 'Auto-check selection' : 'Deactivate selected';
        label.textContent = writeBlocked || (selected.size
            ? count ? 'Your selection changed. Check it again before confirming deactivation.'
                : 'Review your selection. Only checked entries will be deactivated after confirmation.'
            : filter === 'protected' && writable ? 'These updates stay active. Expand an update to see why.'
            : guidance);
        const tokens = [...selected].reduce((n,r)=>n+r.tokens,0);
        summary.textContent = writeBlocked || (!writable ? 'Review only · Writes unavailable'
            : selected.size ? selected.size + ' selected · ~' + tokens + ' input tokens potentially saved' +
                (count ? ' · Up to ' + count + ' paid checks across automatic rounds' : ' · Confirmation required')
            : pending.length && configured ? 'Up to ' + pending.length + (pending.length === 1 ? ' paid request' : ' paid requests') + ' · No changes yet'
            : ready.length ? '0 selected · Only eligible entries can be deactivated'
            : 'No changes made');
    }
    show(ready.length ? 'ready' : pending.length ? 'pending' : 'all');
}

let conflictSequence = 0;
function showConflicts(parent, state, winners, expanded, changed = () => {}) {
    const ties = state.tieGroups?.filter(tie => tie.conflicts.length) || [];
    if (!ties.length) return;
    const details = el(parent, 'details', '', 'nr-conflicts');
    details.open = expanded;
    const title = el(details, 'summary');
    const total = ties.reduce((count, tie) => count + tie.conflicts.length, 0);
    const refresh = () => {
        title.textContent = 'Choose winning updates · ' + winners.length + ' of ' + total + ' selected';
    };
    refresh();
    el(details, 'p', 'Each choice applies only to this field at this time. Other facts and later updates still count.', 'nr-help');
    for (const tie of ties) {
        for (const conflict of tie.conflicts) {
            const { counterpart, property } = conflict;
            const matches = item => item.tieId === tie.id && item.counterpart === counterpart && item.property === property;
            const options = conflictOptions(conflict);
            const field = el(details, 'fieldset');
            el(field, 'legend', counterpart + ' · ' + property + ' · ' + tie.members[0].timestamp.replace('T', ' '));
            if (options.length < 2) {
                el(field, 'p', 'The same ID contains conflicting values. Review the original sources before continuing.', 'nr-help');
                continue;
            }
            const name = 'nr-winner-' + ++conflictSequence;
            for (const option of [...options, null]) {
                const label = el(field, 'label');
                const radio = el(label, 'input');
                radio.type = 'radio';
                radio.name = name;
                radio.value = option ? String(option.uid) : '';
                radio.checked = winners.find(matches)?.uid === option?.uid;
                el(label, 'span', option ? 'Update ' + option.uid + ' — ' + option.value : 'No manual choice');
                radio.onchange = () => {
                    if (!radio.checked) return;
                    const index = winners.findIndex(matches);
                    if (index >= 0) winners.splice(index, 1);
                    if (option) winners.push({ tieId: tie.id, counterpart, property, uid: option.uid });
                    refresh();
                    changed();
                };
            }
        }
    }
}

function reviewSources(parent, state, retry) {
    const panel = el(parent, 'details');
    el(panel, 'summary', 'Find and highlight a source');
    el(panel, 'p', 'Highlight an entry if it clarifies a question. The model still checks all sources. Highlighting cannot override a conflict.', 'nr-help');
    const search = el(panel, 'input', '', 'text_pole');
    search.type = 'search';
    search.placeholder = 'Search by word, date or entry number';
    search.setAttribute('aria-label', search.placeholder);
    const sources = new Map();
    if (state.previousSummary) sources.set('summary:' + state.previousSummary.uid, [state.previousSummary]);
    for (const update of state.updates) {
        const id = 'update:' + update.uid;
        if (!sources.has(id)) sources.set(id, []);
        sources.get(id).push(update);
    }
    const selected = new Set(retry.reviewQuestions.highlighted);
    const count = el(panel, 'p', '', 'nr-help');
    const list = el(panel, 'div', '', 'nr-source-list');
    const rows = [];
    for (const [id, blocks] of sources) {
        const row = el(list, 'div', '', 'nr-source');
        const title = id.replace('update:', 'Update ').replace('summary:', 'Summary ');
        const box = el(row, 'input');
        box.type = 'checkbox';
        box.setAttribute('aria-label', 'Highlight ' + title);
        box.checked = selected.has(id);
        const details = el(row, 'details');
        const content = blocks.map(block => block.content).join('\n\n');
        el(details, 'summary', title + ' · ' + blocks[0].timestamp.replace('T', ' '));
        el(details, 'pre', content);
        rows.push({ row, text: (title + ' ' + content).toLowerCase() });
        box.onchange = () => {
            if (box.checked) selected.add(id);
            else selected.delete(id);
            retry.reviewQuestions.highlighted = [...selected];
            refresh();
        };
    }
    function refresh() {
        const query = search.value.toLowerCase().trim();
        let visible = 0;
        for (const { row, text } of rows) {
            row.hidden = !text.includes(query);
            if (!row.hidden) visible++;
        }
        count.textContent = visible + ' matching · ' + selected.size + ' highlighted';
    }
    search.oninput = refresh;
    refresh();
}

export function renderSummaryRetry({ main, footer, label, group, state, retry, maxTokens, failure, choose }) {
    const clarify = retry.action === 'clarify';
    const revise = retry.action !== 'validate';
    label.textContent = 'Nothing has changed. This draft is available only while you keep this review open.';
    el(main, 'h3', group.name + (clarify ? ' · Check the sources' : revise ? ' · Draft needs revision' : ' · Validation interrupted'));
    if (failure) el(main, 'p', failure, 'nr-persistent-notice');
    if (retry.stillUnclear) el(main, 'p', 'The revision still has open questions. Skip this NPC to avoid another charge unless you can resolve the conflict.', 'nr-persistent-notice');
    el(main, 'p', clarify
        ? 'If the story leaves a question open, the model can preserve both perspectives. For conflicting values at the same time, choose the winning update below or look for a clarifying source.'
        : revise
        ? 'The draft did not pass review. The model can use these findings and the original updates to revise it, then check it again.'
        : 'The draft passed local checks. Retry the model check without generating another draft.', 'nr-help');
    const findings = el(main, 'ul', '', 'nr-findings');
    for (const issue of retry.issues) el(findings, 'li', issue);
    const winners = [...(state.winners || [])];
    const conflicts = (state.tieGroups || []).reduce((total, tie) => total + tie.conflicts.length, 0);
    if (revise) showConflicts(main, state, winners, winners.length < conflicts);
    if (clarify) {
        reviewSources(main, state, retry);
        if (!retry.stillUnclear) el(main, 'p', 'If the sources cannot settle a conflict, skip this NPC. All entries stay active. Scan again when a later update clarifies it.', 'nr-help');
    }
    const details = el(main, 'details');
    el(details, 'summary', 'Inspect draft');
    let preview;
    try { preview = JSON.parse(retry.draft)?.content; } catch { /* Show the incomplete response as plain text. */ }
    el(details, 'pre', typeof preview === 'string' ? preview : retry.draft);
    const field = el(main, 'label', 'Output token limit for this attempt ', 'nr-limit');
    field.hidden = clarify;
    const limit = el(field, 'input', '', 'text_pole');
    limit.type = 'number';
    limit.min = '1';
    limit.max = '128000';
    limit.value = String(maxTokens);
    if (!clarify && retry.issues.some(issue => /JSON|token limit|token estimate|coverage is incomplete/i.test(issue)))
        el(main, 'p', 'If the response was cut off, try a higher limit supported by your model. This may increase cost.', 'nr-help');
    el(footer, 'div', revise ? 'Up to 2 paid requests' : '1 paid request', 'nr-selection');
    const actions = el(footer, 'div', '', 'nr-actions');
    button(actions, clarify ? 'Skip this NPC' : 'Discard draft', () => choose('discardDraft'), retry.stillUnclear ? 'nr-primary' : '');
    const retryButton = button(actions, clarify ? 'Recheck and revise' : revise ? 'Revise and validate' : 'Retry validation',
        () => choose({ type: 'retrySummary', maxTokens: Number(limit.value), winners }), retry.stillUnclear ? '' : 'nr-primary');
    limit.oninput = () => {
        const value = Number(limit.value);
        retryButton.disabled = !Number.isSafeInteger(value) || value < 1 || value > 128000;
    };
}

export function renderSummaryProposal({ main, footer, label, group, state, result, template, choose }) {
    main.replaceChildren();
    footer.replaceChildren();
    el(main, 'h3', group.name + ' · Validated summary');
    if (state.winners?.length) el(main, 'div', 'Winning updates\n' + winnerText(state), 'nr-persistent-notice');
    if (result.openThreads?.length) {
        const panel = el(main, 'details');
        el(panel, 'summary', 'Open story threads preserved (' + result.openThreads.length + ')');
        el(panel, 'p', 'The model checked these passages. No story decision is needed.', 'nr-help');
        for (const { question, quote } of result.openThreads) {
            el(panel, 'div', question, 'nr-help');
            el(panel, 'blockquote', quote);
        }
    }
    const pair = el(main, 'div', '', 'nr-pair nr-summary-diff');
    const previous = el(pair, 'div');
    el(previous, 'small', 'Previous summary');
    el(previous, 'pre', state.previousSummary?.content || 'No existing summary.');
    const next = el(pair, 'div');
    el(next, 'small', 'Proposed summary');
    el(next, 'pre', result.content);
    const before = (state.previousSummary?.content.length || 0)
        + state.updates.reduce((total, update) => total + update.content.length, 0);
    el(main, 'p', 'Estimated input text: ~' + Math.ceil(before / 4) + ' → ~'
        + estimate(result.content) + ' tokens · Activation template UID ' + template.uid, 'nr-help');
    if (template.policy)
        el(main, 'p', 'Activation policy: keys merged across all sources; role from '
            + (template.policy.role === 'previous-summary' ? 'the previous summary' : 'the newest update')
            + '. Existing source activation values are not rewritten.', 'nr-help');
    if (template.override)
        el(main, 'p', 'Activation override: only the new summary uses UID ' + template.uid
            + '. Existing source activation values are not rewritten.', 'nr-reason');
    if (state.approvedRawOverrides?.length)
        el(main, 'p', 'Raw-evidence overrides: '
            + state.approvedRawOverrides.map(override => 'UID ' + override.uid + ' block ' + override.blockId).join(', ')
            + '. Used only during summary generation as unchanged raw evidence, not parsed facts. Source text and normal assessment protections are unchanged.', 'nr-reason');
    const coverage = el(main, 'details');
    el(coverage, 'summary', 'Coverage (' + result.coverage.length + ')');
    const list = el(coverage, 'div', '', 'nr-coverage');
    for (const item of result.coverage)
        el(list, 'div', item.id + ' · ' + item.disposition + (item.reason ? ' · ' + item.reason : ''), 'nr-help');
    label.textContent = 'The draft passed validation. Review the summary before applying it. No entries have changed.';
    button(footer, 'Back', () => choose('review'));
    button(footer, 'Apply summary', () => choose('applySummary'), 'nr-primary');
}

export function renderOptimizations({ main, footer, label, rows, tokenizer, writable, choose, selection }) {
    const picked = new Set(selection ?? rows.filter(row => row.validated && row.preselected));
    el(main, 'h3', 'Optimize · ' + rows.length + ' active summaries');
    el(main, 'p', 'Optimize prompt v' + OPTIMIZE_PROMPT_VERSION + ' · Full entry token counts using ' + tokenizer
        + '. Savings of 15% or more are preselected. Validated drafts and confirmed manual overrides can be selected, even if they use more tokens. Review each comparison for missing character meaning or development, weakened conditions or false attribution, retained episode material, and invented motives, unsupported generalizations, additions or new contradictions. Validation can miss errors.', 'nr-help');
    const apply = button(footer, 'Apply selected', () => choose({ type: 'applyOptimizations', selected: [...picked] }), 'nr-primary');
    button(footer, 'Back to summaries', () => choose('discardOptimizations'));
    function refresh() {
        const saved = [...picked].reduce((n, row) => n + row.before - row.after, 0);
        label.textContent = (writable ? '' : 'Review only · ') + picked.size + ' selected · '
            + (saved < 0 ? -saved + ' extra tokens' : saved + ' tokens saved');
        apply.disabled = !writable || !picked.size;
    }
    for (const row of rows) {
        const card = el(main, 'section', '', 'nr-optimize');
        const line = el(card, 'label');
        const box = el(line, 'input');
        box.type = 'checkbox';
        box.checked = picked.has(row);
        box.disabled = !writable || !(row.validated || manuallyReviewed(row));
        box.onchange = () => {
            if (box.checked && (row.validated || manuallyReviewed(row))) picked.add(row);
            else picked.delete(row);
            refresh();
        };
        el(line, 'strong', row.name + ' · UID ' + row.uid);
        const percent = row.after ? ' · ' + (Math.floor(10000 * (row.before - row.after) / row.before) / 100) + '%' : '';
        el(line, 'span', (row.before ?? '—') + ' → ' + (row.after ?? '—') + ' tokens' + percent);
        if (row.edited) el(card, 'div', 'Edited draft · checked against the active summary', 'nr-help');
        el(card, 'div', row.reason || 'Validated', row.validated ? 'nr-help' : 'nr-reason');
        if (row.content) {
            const panel = el(card, 'details');
            el(panel, 'summary', row.reviewRequired ? 'Compare versions for manual review' : 'Compare versions');
            const pair = el(panel, 'div', '', 'nr-pair nr-summary-diff');
            for (const [heading, text] of [['Original', row.original], ['Proposed', row.content]]) {
                const column = el(pair, 'div');
                el(column, 'small', heading);
                el(column, 'pre', text);
            }
            if (row.reviewRequired && writable) {
                const approved = () => {
                    review.hidden = true;
                    box.disabled = false;
                    el(panel, 'p', 'Manually reviewed' + (row.structureChanges?.changed
                        ? ' with explicit structure-change override' : '') + '. Independent validation did not pass.', 'nr-help');
                };
                const review = button(panel, 'Confirm manual review and select', () => {
                    if (!confirmManualReview(row, message => confirm(message))) return;
                    approved();
                    box.checked = true;
                    box.onchange();
                });
                if (manuallyReviewed(row)) approved();
            }
        }
    }
    refresh();
}
