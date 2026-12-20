import { estimate, invalidScopes } from './analysis.js';
import { scoreFailures } from './decision.js';
import { DEFAULT_SUMMARY_INPUT_LIMIT, malformedRawTargets, summaryEvidence } from './summary.js';
import { activationConflictFields, activationSources, activationTemplate, summaryIdentityProblem } from './summary-workflow.js';
import { eligible, selectionRequestLimit, selectionSets } from './workflow.js';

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

const states = { ready: 'Eligible', pending: 'Needs assessment', protected: 'Protected', all: 'All entries' };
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
    el(replacements, 'small', 'Surviving evidence');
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
    summaryEnabled = false, summaryConfigured = false, summaryWritable = false,
    summaryInputLimit = DEFAULT_SUMMARY_INPUT_LIMIT, writeBlocked = '' }) {
    if (notice) {
        const panel = el(main, 'div', notice, 'nr-reason nr-persistent-notice');
        panel.setAttribute('role', 'status');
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
    let filter = 'all';
    const guidance = writeBlocked || (!writable ? 'Review only. Import monitoring, storage, lock or field command unavailable.'
        : notice || (!entries.length ? 'No active NPC updates found. Check the selected lorebook.'
        : pending.length && !configured ? 'Set up assessment to check candidates. You can inspect the local scan now.'
        : ready.length ? 'Select eligible updates. Expand a row to compare the original with its replacement.'
        : pending.length ? 'Scan complete. Check the highlighted updates with the assessment model before selecting them.'
        : 'No entries are eligible. Each protected update shows why it was kept.'));
    if (summaryEnabled) {
        const section = el(main, 'section', '', 'nr-summary-section');
        el(section, 'h3', 'Summary compaction');
        el(section, 'p', 'Merge any active summary and every active regular update. Generation and validation require two paid requests per NPC; writes need separate confirmation.', 'nr-help');
        const identityProblem = summaryIdentityProblem(scan);
        if (identityProblem) el(section, 'div', identityProblem, 'nr-reason');
        for (const group of scan.groups) {
            const built = summaryEvidence(group, summaryInputLimit);
            let template, reason = identityProblem || built.reason, activationError = '';
            let sources = [], conflictFields = [];
            try {
                sources = activationSources(group);
                conflictFields = activationConflictFields(group);
            } catch (error) {
                activationError = error.message;
                sources = []; conflictFields = [];
            }
            if (!reason && !activationError) {
                try { template = activationTemplate(group, built.state); }
                catch (error) { activationError = reason = error.message; }
            }
            const row = el(section, 'div', '', 'nr-summary-row');
            const info = el(row, 'div');
            el(info, 'strong', group.name);
            const previous = group.summaries[0];
            el(info, 'div', group.rows.length + ' active update entries · '
                + (previous ? 'Summary UID ' + previous.entry.uid : 'No active summary'), 'nr-help');
            el(info, 'div', 'Source UIDs ' + group.rows.map(item => item.entry.uid).join(', '), 'nr-help');
            if (template) el(info, 'div', 'Activation template UID ' + template.uid
                + (template.policy ? ' · Keys merged · Role from '
                    + (template.policy.role === 'previous-summary' ? 'previous summary' : 'newest update') : ''), 'nr-help');
            if (reason) el(info, 'div', reason, 'nr-reason');
            if (activationError && activationError !== reason)
                el(info, 'div', activationError, 'nr-reason');
            const action = button(row, previous ? 'Update summary' : 'Create summary',
                () => choose({ type: 'summary', group }), 'nr-primary');
            action.disabled = !summaryWritable || !summaryConfigured
                || Boolean(reason || activationError) || Boolean(writeBlocked);
            let activationSelector = null, activationOverwrite = null, rawOverwrite = null;
            const rawBoxes = [], overrideReason = el(row, 'div', '', 'nr-reason');
            overrideReason.hidden = true;
            const selectedActivation = () => {
                if (!activationSelector?.value) return null;
                const uid = Number(activationSelector.value);
                return Number.isSafeInteger(uid) ? { kind: 'activation-template', uid, confirmed: true } : null;
            };
            const selectedRaw = () => rawBoxes.filter(box => box.checked).map(box => ({
                kind: 'malformed-raw', uid: box.rawTarget.uid, blockId: box.rawTarget.blockId,
                confirmed: true, issues: structuredClone(box.rawTarget.issues),
            }));
            const chooseOverrides = () => {
                const activationOverride = selectedActivation(), rawOverrides = selectedRaw();
                if (!activationOverride && !rawOverrides.length) return;
                choose({ type: 'summary', group, activationOverride, rawOverrides });
            };
            const refreshOverrides = () => {
                const activationOverride = selectedActivation(), rawOverrides = selectedRaw();
                const preview = summaryEvidence(group, summaryInputLimit, rawOverrides);
                let previewReason = identityProblem || preview.reason || '';
                if (!previewReason) {
                    try { activationTemplate(group, preview.state, activationOverride); }
                    catch (error) { previewReason = error.message; }
                }
                const unavailable = !summaryWritable || !summaryConfigured || Boolean(writeBlocked);
                if (activationOverwrite)
                    activationOverwrite.disabled = unavailable || !activationOverride || Boolean(previewReason);
                if (rawOverwrite)
                    rawOverwrite.disabled = unavailable || !rawOverrides.length || Boolean(previewReason);
                overrideReason.textContent = (activationOverride || rawOverrides.length) && previewReason
                    ? previewReason : '';
                overrideReason.hidden = !overrideReason.textContent;
            };
            if (conflictFields.length) {
                const override = el(row, 'div', '', 'nr-summary-override');
                el(override, 'div', 'Activation differences · automatic key union/'
                    + (previous ? 'previous-summary role' : 'latest role') + ' · optional override: '
                    + conflictFields.join(', '), 'nr-help');
                activationSelector = el(override, 'select', '', 'text_pole');
                activationSelector.setAttribute('aria-label', 'Activation template for ' + group.name);
                const placeholder = el(activationSelector, 'option', 'Select template UID');
                placeholder.value = '';
                for (const source of sources) {
                    const option = el(activationSelector, 'option', 'UID ' + source.uid);
                    option.value = String(source.uid);
                }
                activationSelector.value = '';
                activationOverwrite = button(override, 'Overwrite with selected template', chooseOverrides, 'nr-primary');
                activationSelector.onchange = refreshOverrides;
                el(override, 'small', 'Only the new summary uses this template. Existing source entries are not rewritten. Selections on both override panels are combined; other blockers remain active.', 'nr-help');
            }
            const rawTargets = malformedRawTargets(group);
            if (rawTargets.length) {
                const override = el(row, 'div', '', 'nr-summary-override');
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
                rawOverwrite = button(override, 'Overwrite with selected raw blocks', chooseOverrides, 'nr-primary');
                el(override, 'small', 'Summary generation only: selected blocks remain unchanged raw evidence, not parsed facts. Source text and normal assessment protections are unchanged. Selections on both override panels are combined; other blockers remain active.', 'nr-help');
            }
            refreshOverrides();
            if (previous) {
                const details = el(row, 'details');
                el(details, 'summary', 'Current summary');
                el(details, 'pre', previous.entry.content);
            }
        }
        if (!summaryConfigured) button(section, 'Set up summary connection', () => choose('summarySetup'));
    }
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
            el(head, 'span', visible.length + ' of ' + group.rows.length + ' entries · ' + group.blocks.length + ' active blocks');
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
                } else el(wrap, 'span', state === 'pending' ? '…' : '–', 'nr-mark');
                const details = el(wrap, 'details'), summary = el(details, 'summary');
                const badge = el(summary, 'span', states[state], 'nr-badge');
                badge.setAttribute('aria-label', states[state]);
                const info = el(summary, 'div');
                const stamp = row.blocks.map(b=>b.timestamp).filter(Boolean).join(', ');
                el(info, 'b', 'UID ' + row.entry.uid + (stamp ? ' · ' + stamp.replaceAll('T',' ') : ''));
                const reasonView = state === 'protected'
                    ? protectionSummary(row, protectionReasons(group, row)) : { lines: [], details: [] };
                if (state === 'protected') {
                    const lines = reasonView.lines.length ? reasonView.lines : ['Incomplete assessment'];
                    for (const line of lines) el(info, 'div', '• ' + line, 'nr-reason');
                } else el(info, 'div', state === 'ready' ? 'All facts replaced · Passed assessment checks'
                    : 'Later updates replace relationship values · Assessment pending'
                        + (group.parseComplete === false || group.currentComplete === false
                            ? ' · incomplete evidence' : ''), 'nr-reason');
                el(summary, 'span', '~' + row.tokens + ' tokens', 'nr-tokens');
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
    button(actions, 'History', () => choose('history'));
    let assess;
    if (canAssess) {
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
        label.textContent = writeBlocked || notice || (selected.size
            ? count ? 'The selection differs from the assessed set. Auto-check the remaining selection before confirming.'
                : 'Review your selection. Only checked entries will be deactivated after confirmation.'
            : guidance);
        const tokens = [...selected].reduce((n,r)=>n+r.tokens,0);
        summary.textContent = writeBlocked || (!writable ? 'Review only · Writes unavailable'
            : selected.size ? selected.size + ' selected · ~' + tokens + ' input tokens potentially saved' +
                (count ? ' · Up to ' + count + ' paid checks across automatic rounds' : ' · Confirmation required')
            : ready.length ? '0 selected · Only eligible entries can be deactivated'
            : pending.length && configured ? 'Up to ' + pending.length + ' paid requests · No changes yet'
            : 'No changes made');
    }
    show('all');
}

export function renderSummaryProposal({ main, footer, label, group, state, result, template, choose }) {
    main.replaceChildren();
    footer.replaceChildren();
    el(main, 'h3', group.name + ' · Validated summary');
    const pair = el(main, 'div', '', 'nr-pair nr-summary-diff');
    const previous = el(pair, 'div');
    el(previous, 'small', 'Previous summary');
    el(previous, 'pre', state.previousSummary?.content || 'No existing summary.');
    const next = el(pair, 'div');
    el(next, 'small', 'Proposed npc_update');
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
    el(main, 'h4', 'Coverage');
    const list = el(main, 'div', '', 'nr-coverage');
    for (const item of result.coverage)
        el(list, 'div', item.id + ' · ' + item.disposition + (item.reason ? ' · ' + item.reason : ''), 'nr-help');
    label.textContent = 'Generation and independent validation passed. Review the diff; no entries have changed.';
    button(footer, 'Back', () => choose('review'));
    button(footer, 'Apply summary', () => choose('applySummary'), 'nr-primary');
}
