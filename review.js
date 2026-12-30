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
    const comparison = report?.comparison;
    const name = report?.name || report?.plan?.name || comparison?.name || (batch.summaryUid != null ? 'Entry ' + batch.summaryUid : 'Summary');
    const status = report?.matchingOptimization ? 'Optimized copy matches'
        : report?.plan || report?.stoppedEarly ? 'Save interrupted'
        : comparison?.summaries.some(s => !s.exact) ? 'Active memory differs from the approved draft'
        : comparison?.draftMatches ? 'Text matches · Check the saved entries' : 'Needs review';
    el(card, 'h3', name + ' · ' + status, report?.matchingOptimization ? 'nr-good' : 'nr-attention');
    const details = el(card, 'details');
    el(details, 'summary', 'Technical details');
    el(details, 'p', (batch.optimize ? 'Optimize' : 'Summary') + ' · Journal status: ' + batch.status);
    const writing = batch.items.find(item => item.field);
    if (writing) el(details, 'div', 'Last unconfirmed field · UID ' + writing.uid + ' · ' + writing.field);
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
        if (!report.matchingOptimization) {
            const issue = report.missing.length || report.ambiguous.length ? 'Some original entries are missing or unclear.'
                : report.modified.length ? 'Original memories changed after the draft was approved.'
                : comparison?.summaries.length > 1 ? 'More than one summary is active.'
                : state === 'inactive' ? 'The new summary is inactive.'
                : state !== 'active' ? 'The saved summary could not be located.'
                : !changed.length ? 'The originals and the new summary are both active.'
                : 'Check that the active memory covers the story without duplication.';
            el(card, 'p', issue);
        }
        el(details, 'p', 'New summary entry · UID ' + uid + ' · ' + state);
        if (!changed.length) el(details, 'p', 'All ' + count + ' originals are active and unchanged.');
        else {
            const { modified, inactive, missing, ambiguous } = report;
            el(details, 'p', (count - changed.length + modified.length) + ' of ' + count
                + ' originals are active. ' + (count - changed.length) + ' match the approved active entries.');
            if (report.comparison) {
                const { unchanged, identity, summaries, draftMatches, clean, activeUpdates } = report.comparison;
                el(details, 'p', unchanged + ' of ' + inactive.length + ' inactive originals match except for deactivation.');
                el(details, 'p', draftMatches ? 'Saved draft matches approved text.' : 'Approved draft not verified.');
                if (!identity) el(details, 'p', 'Original NPC identity could not be verified.');
                else {
                    el(details, 'p', 'Active updates for this NPC: ' + activeUpdates);
                    if (!summaries.length) el(details, 'p', 'No active summary found for this NPC.');
                    for (const summary of summaries)
                        el(details, 'p', 'Active summary UID ' + summary.uid
                            + (summary.exact ? ' matches approved text.' : ' differs from approved text.'));
                }
                if (!clean) el(details, 'p', 'The current scan also reports a summary conflict or incomplete evidence.');
                const compare = el(card, 'details');
                el(compare, 'summary', 'Compare memories');
                const ids = new Set([...summaries.map(s => s.uid), ...batch.items.map(i => i.uid)]);
                for (const id of ids) {
                    const source = data.entries[id];
                    if (!source) continue;
                    el(compare, 'h4', 'UID ' + id + (source.disable ? ' · inactive' : ' · active'));
                    el(compare, 'pre', source.content);
                }
            }
            for (const [label, ids] of [['Active but changed', modified], ['Inactive', inactive],
                ['Missing', missing], ['Cannot verify', ambiguous]])
                if (ids.length) el(details, 'p', label + ' · ' + ids.join(', '));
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
    } else if (report?.matchingOptimization) {
        el(card, 'p', 'Approved text and settings match. The original is safely inactive.');
    } else if (report?.canKeep) {
        el(alternatives, 'p', 'Leave the unfinished entry inactive. Confirm to close this attempt, then run a fresh scan. No model request or lorebook edit is needed.');
        button(alternatives, 'Keep originals and close attempt', () => choose({ type: 'resolveSummary', batch, keep: true }));
    } else {
        if (report?.stoppedEarly && !report.changed.length && report.state === 'active')
            el(alternatives, 'p', 'Inspect UID ' + report.uid + '. If it is the unfinished entry from this attempt, disable only that entry. Leave the originals active.');
        button(alternatives, 'Mark as resolved', () => choose({ type: 'resolveSummary', batch }));
    }
    el(details, 'p', batch.time);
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
    const diagnostics = el(details, 'details');
    el(diagnostics, 'summary', 'Assessment details');
    const scores = el(diagnostics, 'div', '', 'nr-scores');
    for (const [k,v] of Object.entries(d.scores || {})) {
        const pass = k === 'fullySuperseded' ? v >= .90 : v <= .10;
        const cell = el(scores, 'div', '', pass ? 'nr-ready' : 'nr-protected');
        el(cell, 'span', scoreNames[k]);
        el(cell, 'b', String(v) + (k === 'fullySuperseded' ? ' / ≥ 0.90' : ' / ≤ 0.10'));
    }
    el(diagnostics, 'div', 'Assessment result' + (row.reused ? ' · reused from an earlier pass' : '') + usage(d), 'nr-help');
}

export function renderReview({ scan, main, footer, label, selected, writable, choose, configured, usage, notice,
    summaryMode = false, characters = {}, summaryEnabled = false, summaryConfigured = false, summaryWritable = false,
    summaryInputLimit = DEFAULT_SUMMARY_INPUT_LIMIT, writeBlocked = '', placement = null }) {
    if (notice) {
        const panel = el(main, 'div', notice, 'nr-reason nr-persistent-notice');
        panel.setAttribute('role', 'status');
    }
    const modes = el(main, 'nav', '', 'nr-modes');
    if (summaryEnabled) {
        for (const [mode, title] of [[true, 'Characters'], [false, 'Review updates']]) {
            const tab = button(modes, title, () => {
                if (summaryMode !== mode) choose({ type: 'mode', summaryMode: mode });
            });
            tab.setAttribute('aria-pressed', String(mode === summaryMode));
        }
    }
    button(modes, 'History', () => choose('history'), writeBlocked ? 'nr-primary' : '');
    if (placement) {
        const advanced = el(modes, 'details');
        el(advanced, 'summary', 'Advanced settings');
        el(advanced, 'p', describePlacement(placement), 'nr-help');
        const migrate = button(advanced, 'Migrate all update entries', () => choose('migrate'));
        migrate.disabled = !writable || Boolean(writeBlocked);
    }
    if (summaryEnabled && summaryMode) {
        label.textContent = writeBlocked || (!summaryWritable ? 'Review only. Saving is unavailable.'
            : !summaryConfigured ? 'Set up a summary connection to create drafts.'
            : 'Combine new updates or shorten existing summaries. Review drafts before saving.');
        const section = el(main, 'section', '', 'nr-summary-section');
        const groups = scan.groups;
        const count = groups.reduce((n, g) => n + g.summaries.length, scan.invalid.filter(r => r.summary).length);
        const tokens = group => [...group.rows, ...group.summaries].reduce((n, r) => n + r.tokens, 0);
        const total = groups.reduce((n, group) => n + tokens(group), 0);
        el(section, 'h3', groups.length + ' characters · ' + groups.reduce((n,g) => n + g.rows.length, 0)
            + ' active updates · ~' + total.toLocaleString() + ' tokens');
        if (!summaryConfigured) button(section, 'Set up summary connection', () => choose('summarySetup'), 'nr-primary');
        if (!groups.length) el(section, 'p', 'No NPCs found in this lorebook.');
        const controls = el(section, 'div', '', 'nr-actions nr-search');
        const search = el(controls, 'input', '', 'text_pole');
        search.type = 'search';
        search.placeholder = 'Search characters';
        search.setAttribute('aria-label', search.placeholder);
        const menu = (name, choices) => {
            const select = el(controls, 'select', '', 'text_pole');
            select.setAttribute('aria-label', name);
            for (const [value, text] of choices) el(select, 'option', text).value = value;
            select.value = choices[0][0];
            return select;
        };
        const filter = menu('Filter characters', [['all','All characters'], ['new','With updates'],
            ['summary','With summaries'], ['blocked','Needs review'], ['current','Up to date']]);
        const sort = menu('Sort characters', [['updates','Most updates'], ['tokens','Most tokens'], ['name','Name']]);
        search.value = characters.query || '';
        filter.value = characters.filter || 'all';
        sort.value = characters.sort || 'updates';
        const cards = [];
        const list = el(section, 'div');
        const empty = el(section, 'p', 'No matching characters.', 'nr-help');
        const select = button(controls, 'Select visible', () => {
            const shown = cards.filter(c => !c.row.hidden && !c.box.disabled);
            const checked = shown.some(c => !c.box.checked);
            for (const card of shown) card.box.checked = checked;
            refreshSelection();
        });
        const tools = el(footer, 'div', '', 'nr-actions');
        const selection = el(tools, 'span', '', 'nr-selection');
        selection.setAttribute('aria-live', 'polite');
        const combine = button(tools, 'Combine selected', () => choose({ type: 'combine',
            names: picked().filter(canCombine).map(c => c.group.name) }), 'nr-primary');
        const optimize = button(tools, 'Optimize selected', () => choose({ type: 'optimizeMany',
            uids: picked().filter(c => c.canOptimize).map(c => c.group.summaries[0].entry.uid) }));
        const all = button(tools, 'Optimize all summaries', () => choose('optimize'));
        all.disabled = !summaryConfigured || !!writeBlocked || !!scan.invalid.length;
        const picked = () => cards.filter(c => c.box.checked && !c.box.disabled && !c.row.hidden);
        const canCombine = c => c.group.rows.length && !c.action.disabled && !c.custom();
        function refreshSelection() {
            const chosen = picked();
            characters.selected = new Set(chosen.map(c => c.group.name));
            const updates = chosen.filter(canCombine).length;
            const summaries = chosen.filter(c => c.canOptimize).length;
            selection.textContent = chosen.length ? chosen.length + ' selected · ' + updates + ' to combine · '
                + summaries + ' to optimize' : summaryConfigured ? 'Up to 2 paid requests per draft' : 'Local review';
            combine.disabled = !updates;
            optimize.disabled = !summaries;
            combine.hidden = optimize.hidden = !chosen.length;
            all.hidden = !!chosen.length || !count || !!search.value || filter.value !== 'all';
            const visible = cards.filter(c => !c.row.hidden && !c.box.disabled);
            select.disabled = !visible.length;
            select.textContent = visible.length && visible.every(c => c.box.checked) ? 'Clear selection' : 'Select visible';
        }
        function showCards() {
            characters.query = search.value;
            characters.filter = filter.value;
            characters.sort = sort.value;
            const query = search.value.trim().toLowerCase();
            const ordered = cards.sort((a,b) => (sort.value === 'tokens' ? b.tokens - a.tokens
                : sort.value === 'updates' ? b.group.rows.length - a.group.rows.length : 0)
                || a.group.name.localeCompare(b.group.name));
            for (const { group, row, box, blocked } of ordered) {
                const matches = { all: true, new: group.rows.length, current: !group.rows.length && !blocked,
                    summary: group.summaries.length, blocked };
                row.hidden = !matches[filter.value] || !group.name.toLowerCase().includes(query);
                if (row.hidden) box.checked = false;
            }
            list.replaceChildren();
            for (const card of ordered) list.append(card.row);
            empty.hidden = !groups.length || ordered.some(c => !c.row.hidden);
            refreshSelection();
        }
        search.oninput = filter.onchange = sort.onchange = showCards;
        const identityProblem = summaryIdentityProblem(scan);
        if (identityProblem) {
            el(section, 'div', identityProblem, 'nr-reason');
            button(section, 'Review unidentified memories', () => choose({ type: 'mode', summaryMode: false }));
        }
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
            const row = el(list, 'article', '', 'nr-summary-row');
            const box = el(row, 'input');
            box.type = 'checkbox';
            box.checked = characters.selected?.has(group.name) ?? false;
            box.setAttribute('aria-label', 'Select ' + group.name);
            box.onchange = refreshSelection;
            const info = el(row, 'div');
            el(info, 'strong', group.name);
            const previous = group.summaries[0];
            const last = [...group.rows, ...group.summaries].flatMap(r => r.blocks.map(b => b.timestamp)).sort().at(-1);
            el(info, 'div', (group.rows.length ? group.rows.length + (group.rows.length === 1 ? ' active update' : ' active updates')
                : 'No new updates') + (previous ? ' · Summary available' : '') + ' · ~' + tokens(group).toLocaleString() + ' tokens'
                + (last ? ' · ' + last.slice(0, 10) : ''), 'nr-help');
            const attention = el(info, 'span', 'Needs review', 'nr-attention');
            const actions = el(row, 'div', '', 'nr-actions');
            const canOptimize = group.summaries.length === 1 && summaryConfigured && !writeBlocked && !identityProblem;
            const memories = el(row, 'details', '', 'nr-memories');
            el(memories, 'summary', 'View memories');
            for (const item of [...group.summaries, ...group.rows]) {
                el(memories, 'small', (item.summary ? 'Current summary' : 'Update') + ' · UID ' + item.entry.uid);
                el(memories, 'pre', item.entry.content);
            }
            if (group.summaries.length === 1) {
                const uid = previous.entry.uid;
                const shorten = button(actions, 'Optimize', () => choose({ type: 'optimizeOne', uid }));
                shorten.setAttribute('aria-label', 'Optimize ' + group.name);
                shorten.disabled = !canOptimize;
                const edit = el(memories, 'details');
                el(edit, 'summary', 'Check an edited copy');
                const input = el(edit, 'textarea', '', 'text_pole');
                input.rows = 8;
                input.spellcheck = false;
                input.placeholder = 'Paste the complete edited npc_update block';
                input.setAttribute('aria-label', 'Edited draft for UID ' + uid);
                const check = button(edit, 'Validate edited draft', () => choose({ type: 'optimizeOne', uid, editedText: input.value }));
                check.disabled = true;
                input.oninput = () => { check.disabled = !input.value.trim() || !canOptimize; };
            }
            const rawTargets = malformedRawTargets(group);
            const action = button(actions, previous ? 'Update summary' : 'Create summary',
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
            const card = { group, row, box, action, canOptimize, tokens: tokens(group),
                custom: () => selectedActivation() || selectedRaw().length || winners.length || group.tieGroups.some(t => t.conflicts.length) };
            cards.push(card);
            const refreshOverrides = (initial = false) => {
                const activationOverride = selectedActivation(), rawOverrides = selectedRaw();
                const preview = initial === true ? built : summaryEvidence(group, summaryInputLimit, rawOverrides, winners);
                let previewReason = identityProblem || preview.reason || '';
                if (!previewReason) {
                    try { activationTemplate(group, preview.state, activationOverride, placement); }
                    catch (error) { previewReason = error.message; }
                }
                const unavailable = !summaryWritable || !summaryConfigured || Boolean(writeBlocked);
                action.disabled = unavailable || Boolean(previewReason || (activationError && !sources.length));
                card.blocked = Boolean(identityProblem || group.summaries.length > 1 || (group.rows.length && previewReason));
                attention.hidden = !card.blocked;
                row.className = card.blocked ? 'nr-summary-row nr-needs-review' : 'nr-summary-row';
                box.disabled = !canOptimize && !canCombine(card);
                if (box.disabled) box.checked = false;
                if (initial !== true) refreshSelection();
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
            refreshOverrides(true);
            if (group.summaries.length > 1) el(row, 'p', 'Multiple active summaries need review.', 'nr-reason');
        }
        showCards();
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
    let assess;
    if (canAssess && !writeBlocked) {
        if (!configured) button(actions, 'Set up assessment', () => choose('setup'), 'nr-primary');
        else assess = button(actions, pending.length ? 'Check for redundant memories' : 'Recheck memories',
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
        if (assess) assess.hidden = selected.size > 0 && !pending.length;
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
    const advanced = el(main, 'details');
    el(advanced, 'summary', 'Advanced settings');
    advanced.hidden = clarify;
    const field = el(advanced, 'label', 'Output token limit for this attempt ', 'nr-limit');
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

// Compare whole memory lines, preserving whitespace and duplicate occurrences.
// This is a text comparison, not a claim that the meaning was verified.
function compareText(parent, original, proposed, headings = ['Original', 'Proposed']) {
    el(parent, 'p', 'Highlighted lines differ. Check the original (coral) against the proposal (mint).', 'nr-help');
    const pair = el(parent, 'div', '', 'nr-pair nr-summary-diff');
    const sources = [];
    const lines = [original, proposed].map(text => text.split(/(?<=\n)/));
    for (const [index, side] of lines.entries()) {
        const column = el(pair, 'div');
        el(column, 'small', headings[index]);
        const pre = el(column, 'pre');
        const counts = new Map();
        for (const line of lines[1-index]) counts.set(line, (counts.get(line) || 0) + 1);
        for (const line of side) {
            const remaining = counts.get(line) || 0;
            if (remaining) counts.set(line, remaining - 1);
            const text = el(pre, remaining ? 'span' : index ? 'ins' : 'del', line);
            if (!index) sources.push({ line, text });
        }
    }
    return sources;
}

function fieldTitle(field) {
    return field.label || field.counterpart + ' · ' + field.property;
}

function sourceLine(lines, field) {
    if (field.label) return lines.filter(item => item.line.startsWith('- ' + field.label + '='))
        [field.occurrence - 1]?.text;
    const matches = lines.filter(item => item.line.trimStart().startsWith('- ' + field.counterpart + '=')
        && item.line.includes(field.property + '='));
    return matches.length === 1 ? matches[0].text : null;
}

function draftEditor(parent, content, changed, submit) {
    const editor = el(parent, 'details', '', 'nr-editor');
    el(editor, 'summary', 'Edit draft');
    const input = el(editor, 'textarea', '', 'text_pole');
    input.rows = 10;
    input.value = content;
    input.setAttribute('aria-label', 'Edit proposed memory');
    const status = el(editor, 'p', 'Edits require a new check against the original evidence.', 'nr-help');
    const validate = button(editor, 'Revalidate', () => submit(input.value));
    validate.disabled = true;
    input.oninput = () => {
        validate.disabled = !input.value.trim();
        status.textContent = 'Unsaved edits · Revalidate before applying.';
        changed(input.value);
    };
    return { input, editor, status };
}

export function renderSummarySet({main, footer, label, drafts, choose}) {
    const picked = new Set(drafts.filter(d => d.selected && d.result && d.edit === undefined));
    const apply = button(footer, 'Apply selected summaries', () =>
        choose({ type: 'saveSummaries', drafts: drafts.filter(d => picked.has(d)) }), 'nr-primary');
    button(footer, 'Discard drafts', () => choose('discardSummaries'));
    function refresh() {
        apply.disabled = !picked.size;
        label.textContent = picked.size + ' of ' + drafts.length + ' selected · Review each character before saving.';
    }
    for (const draft of drafts) {
        const card = el(main, 'section', '', 'nr-optimize');
        const line = el(card, 'label');
        const box = el(line, 'input');
        box.type = 'checkbox';
        box.checked = picked.has(draft);
        box.disabled = !draft.result || draft.edit !== undefined;
        box.onchange = () => {
            draft.selected = box.checked;
            if (box.checked) picked.add(draft);
            else picked.delete(draft);
            refresh();
        };
        el(line, 'strong', draft.group.name);
        if (!draft.result) {
            el(card, 'p', 'No validated draft. Review this character individually.', 'nr-reason');
            const details = el(card, 'details');
            el(details, 'summary', 'Why this draft is unavailable');
            el(details, 'p', draft.failure);
            continue;
        }
        const panel = el(card, 'details');
        el(panel, 'summary', 'Review summary · ' + draft.group.rows.length + ' updates');
        panel.open = draft.edit !== undefined;
        renderSummaryProposal({ main: panel, label, choose, ...draft, batch: true,
            onEdit: value => {
                draft.edit = value;
                box.disabled = true;
                box.checked = false;
                box.onchange();
            } });
    }
    refresh();
}

export function renderSummaryProposal({ main, footer, label, group, state, result, template, choose, batch = false, onEdit, edit, failure }) {
    if (!batch) {
        main.replaceChildren();
        footer.replaceChildren();
    }
    const title = el(main, 'h3', group.name + ' · Validated summary');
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
    const original = [...group.summaries, ...group.rows].map(row => row.entry.content).join('\n');
    compareText(main, original, result.content, ['Current memories', 'Proposed summary']);
    const before = (state.previousSummary?.content.length || 0)
        + state.updates.reduce((total, update) => total + update.content.length, 0);
    el(main, 'p', 'Estimated input text: ~' + Math.ceil(before / 4) + ' → ~'
        + estimate(result.content) + ' tokens', 'nr-help');
    const settings = el(main, 'details');
    el(settings, 'summary', 'Activation settings');
    el(settings, 'p', 'Activation template UID ' + template.uid, 'nr-help');
    if (template.policy)
        el(settings, 'p', 'Activation policy: keys merged across all sources; role from '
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
    let apply;
    if (!batch) {
        label.textContent = 'Draft checked. Nothing has changed yet.';
        button(footer, 'Discard draft', () => choose('review'));
        apply = button(footer, 'Apply summary', () => choose('applySummary'), 'nr-primary');
    }
    const editor = draftEditor(main, result.content, value => {
        title.textContent = group.name + ' · Edits need validation';
        if (apply) {
            apply.disabled = true;
            label.textContent = 'Revalidate your edits before saving.';
        }
        onEdit(value);
    }, value => choose({ type: 'editSummary', group, value }));
    if (edit !== undefined) {
        editor.editor.open = true;
        editor.input.value = edit;
        editor.input.oninput();
        if (failure) editor.status.textContent = failure;
    }
}

export function renderOptimizations({ main, footer, label, rows, tokenizer, writable, choose, selection, edits = new Map() }) {
    const picked = new Set(selection ?? rows.filter(row => row.validated && row.preselected));
    el(main, 'h3', 'Optimize · ' + rows.length + ' active summaries');
    el(main, 'p', 'Checked drafts saving at least 15% are selected by default. Compare the highlighted changes, especially promises, boundaries and relationships.', 'nr-help');
    const technical = el(main, 'details');
    el(technical, 'summary', 'Technical details');
    el(technical, 'p', 'Optimize prompt v' + OPTIMIZE_PROMPT_VERSION + ' · Tokenizer: ' + tokenizer);
    const apply = button(footer, 'Apply selected', () => choose({ type: 'applyOptimizations', selected: rows.filter(row => picked.has(row)) }), 'nr-primary');
    button(footer, 'Discard drafts', () => choose('discardOptimizations'));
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
        el(line, 'strong', row.name);
        el(technical, 'div', row.name + ' · UID ' + row.uid);
        const percent = row.after ? ' · ' + (Math.floor(10000 * (row.before - row.after) / row.before) / 100) + '%' : '';
        el(line, 'span', (row.before ?? '—') + ' → ' + (row.after ?? '—') + ' tokens' + percent);
        if (row.edited) el(card, 'div', 'Edited draft · checked against the active summary', 'nr-help');
        const decision = el(card, 'div');
        const status = el(card, 'p', '', 'nr-help');
        const findings = [];
        if (row.reviewRequired) {
            el(decision, 'p', 'Needs review · Independent validation did not pass.', 'nr-reason');
            for (const issue of row.findings || []) {
                const finding = el(decision, 'div', '', 'nr-finding');
                el(finding, 'strong', (issue.field ? fieldTitle(issue.field) + ' · ' : '') + issue.meaning);
                el(finding, 'p', issue.impact + ' ' + issue.correction);
                if (issue.field) findings.push({ finding, field: issue.field });
            }
            const details = el(card, 'details');
            el(details, 'summary', 'Validation details');
            el(details, 'div', row.reason, 'nr-reason');
        } else el(decision, 'div', row.reason || 'Validated', row.validated ? 'nr-help' : 'nr-reason');
        if (row.content) {
            const panel = el(card, 'details');
            el(panel, 'summary', row.reviewRequired ? 'Compare versions for manual review' : 'Compare versions');
            panel.open = rows.length === 1 || edits.has(row.uid);
            if (row.checks?.length) {
                const checks = el(decision, 'details');
                el(checks, 'summary', 'What the validator checked');
                for (const check of row.checks)
                    el(checks, 'div', fieldTitle(check) + (check.status === 'preserved'
                        ? ' · Meaning preserved' : ' · Scene detail omitted'));
            }
            const lines = compareText(panel, row.original, row.content);
            for (const { finding, field } of findings) {
                const text = sourceLine(lines, field);
                if (text) button(finding, 'Show affected passage', () => {
                    panel.open = true;
                    for (const line of lines) line.text.className = '';
                    text.className = 'nr-affected';
                    text.scrollIntoView({ block: 'center' });
                });
            }
            let review;
            if (writable && (row.reviewRequired || row.validated)) {
                const editor = draftEditor(panel, row.content, value => {
                    edits.set(row.uid, value);
                    status.textContent = 'Edits need validation. The comparison shows the last checked draft.';
                    decision.hidden = true;
                    box.checked = false;
                    box.disabled = true;
                    if (review) review.disabled = true;
                    box.onchange();
                }, editedText => choose({ type: 'optimizeOne', uid: row.uid, editedText, selected: [...picked] }));
                if (edits.has(row.uid)) {
                    editor.editor.open = true;
                    editor.input.value = edits.get(row.uid);
                    editor.input.oninput();
                }
            }
            if (row.reviewRequired && writable) {
                const approved = () => {
                    review.hidden = true;
                    status.textContent = 'Manually approved · Independent validation did not pass.';
                    box.disabled = false;
                    el(panel, 'p', 'Manually reviewed' + (row.structureChanges?.changed
                        ? ' with explicit structure-change override' : '') + '. Independent validation did not pass.', 'nr-help');
                };
                review = button(panel, 'Confirm manual review and select', () => {
                    if (!confirmManualReview(row, message => confirm(message))) return;
                    approved();
                    box.checked = true;
                    box.onchange();
                });
                if (edits.has(row.uid)) review.disabled = true;
                else if (manuallyReviewed(row)) approved();
            }
        }
    }
    refresh();
}
