import { analyze, canonical } from './analysis.js';
import { editedOptimization, optimizationStructureChanges, optimizeDraft, validateOptimization, validateSummaryContent } from './summary.js';
import { activationTemplate, applySummary, createSummaryBatch, summaryScanProblem,
    unresolvedSummaryBatches } from './summary-workflow.js';
import { ensure } from './workflow.js';

export function savings(before, after) {
    ensure([before, after].every(n => Number.isSafeInteger(n) && n > 0), 'Invalid token count.');
    return { before, after, preselected: 100n * BigInt(after) <= 85n * BigInt(before) };
}

function prepare(group, limit) {
    ensure(group.summaries.length === 1, 'Multiple active summaries');
    const row = group.summaries[0], { uid, content } = row.entry;
    const output = { name: group.name, timestamp: row.blocks[0].timestamp };
    validateSummaryContent(content, output, [], 'optimize');
    const state = { operation: 'optimize', npc: group.name, output, updates: [],
        previousSummary: { uid, content, timestamp: output.timestamp }, coverageIds: ['summary:' + uid] };
    ensure(JSON.stringify(state).length <= limit, 'Summary exceeds input limit');
    const source = { name: group.name, summaries: [row], rows: [] };
    const template = activationTemplate(source, state);
    return { source, state, template };
}

export function optimizationRows(scan, limit) {
    const rows = scan.invalid.filter(row => row.summary).map(row => ({
        uid: row.entry.uid, name: row.name || 'Unknown', reason: 'Malformed summary or ambiguous identity',
    }));
    for (const group of scan.groups) for (const { entry } of group.summaries) {
        const item = { name: group.name, uid: entry.uid, original: entry.content };
        try {
            const problem = summaryScanProblem(scan, group.name);
            ensure(!problem, problem);
            const { state } = prepare(group, limit);
            rows.push({ ...item, state, fingerprint: canonical(entry) });
        } catch (error) { rows.push({ ...item, reason: error.message }); }
    }
    return rows;
}

// Approval belongs to these immutable results and this tokenizer for this dialog only.
const checked = new WeakMap();
const manualApprovals = new WeakSet();

export function confirmManualReview(item, ask) {
    ensure(checked.has(item) && item.reviewRequired && !item.structureChanges?.changed, 'Manual review unavailable.');
    if (!ask('UID ' + item.uid + ' · ' + item.name + '\n' + item.reason
        + '\n\nIndependent validation did not pass. This replacement could lose character-relevant meaning or development, weaken conditions or attribution, retain episode material, or introduce unsupported or contradictory content.'
        + ' Have you compared both versions and verified that every lasting character fact, development, current relationship meaning, goal, preference, belief, boundary, condition, qualifier and unresolved tension is preserved, with no weakened conditions or false attribution?'
        + ' Also verify that no facts, motives, habits or closure were invented, no unsupported generalizations or additions were introduced, no new contradictions were introduced, and only nonqualifying episode detail was omitted?'
        + ' Confirm to select this draft for final approval.')) return false;
    manualApprovals.add(item);
    return true;
}

export const manuallyReviewed = item => manualApprovals.has(item);

function validationReason(error) {
    if (error?.code === 'SUMMARY_VALIDATION_FAILED') {
        const issues = error.issues.map(issue => issue.trim()).filter(Boolean);
        return 'Independent validation failed. ' + (issues.length
            ? issues.join('\n') : 'The validator rejected the draft without giving a reason.');
    }
    // requestProfile strips provider payloads. Keep diagnostics in the dialog only.
    return 'Independent validation unavailable. ' + (error?.message || 'No diagnostic was returned.');
}

export async function assessOptimizations(rows, counter, config, signal, check, progress, request, editedText) {
    const edited = editedText !== undefined;
    ensure(!edited || rows.length === 1, 'Select one summary to check edits.');
    const results = [];
    async function checkContext() {
        await check();
        counter.check();
        signal.throwIfAborted();
    }
    await checkContext();
    for (const row of rows) {
        if (row.reason) { results.push(row); continue; }
        progress(row, 'Counting');
        let before, proposal, counts;
        try { before = counter.count(row.original); }
        catch {
            counter.check();
            results.push({ ...row, reason: 'Original token count unavailable' });
            continue;
        }
        progress(row, edited ? 'Checking edits' : 'Generating');
        try {
            proposal = edited ? editedOptimization(row.state, editedText)
                : await optimizeDraft(row.state, config, signal, request);
        }
        catch (error) {
            // Expose only local diagnostics. Provider payloads and draft text stay private.
            const message = error?.message || '';
            const reason = error?.code === 'SUMMARY_UNCERTAINTY' ? 'The writer reported uncertainty.'
                : error?.code === 'INVALID_SUMMARY_CONTENT' ? 'Invalid summary grammar or identity.'
                : /^(Invalid optimization fields: |Field draft was not valid JSON|Summary request timed out|Summary response reached|Summary connection or response failure|Empty summary response|Summary response contained reasoning)/.test(message)
                    ? message : 'Draft did not pass safety checks.';
            results.push({ ...row, before, reason: 'Generation failed. ' + reason });
        }
        await checkContext();
        if (!proposal) continue;
        const { content } = proposal;
        const structureChanges = optimizationStructureChanges(row.state, proposal);
        try { counts = savings(before, counter.count(content)); }
        catch {
            counter.check();
            results.push({ ...row, before, content, reason: 'Draft token count unavailable' });
            continue;
        }
        const item = { ...row, ...counts, content, edited, structureChanges };
        progress(row, 'Validating');
        try {
            await validateOptimization(row.state, proposal, config, signal, request);
            const approved = Object.freeze({ ...item, validated: true });
            checked.set(approved, counter);
            results.push(approved);
        } catch (error) {
            signal.throwIfAborted();
            if (error?.name === 'AbortError') throw error;
            if (edited) {
                results.push({ ...item, reason: validationReason(error)
                    + (structureChanges.changed ? ' Structure changes require successful independent validation.' : '') });
                continue;
            }
            if (structureChanges.changed) {
                results.push(Object.freeze({ ...item, reason: validationReason(error)
                    + ' Structure changes require successful independent validation.' }));
                continue;
            }
            const pending = Object.freeze({ ...item, reviewRequired: true, reason: validationReason(error) });
            checked.set(pending, counter);
            results.push(pending);
        }
        await checkContext();
    }
    return results;
}

function preflight(scan, item, counter, limit) {
    ensure(checked.get(item) === counter && (item.validated || manuallyReviewed(item)), 'Unverified optimization.');
    ensure(!item.structureChanges?.changed || item.validated, 'Structure changes require successful independent validation.');
    const problem = summaryScanProblem(scan, item.name);
    ensure(!problem, problem);
    const group = scan.groups.find(g => g.name === item.name);
    ensure(group && canonical(group.summaries[0]?.entry) === item.fingerprint, 'Original summary changed.');
    const prepared = prepare(group, limit);
    validateSummaryContent(item.content, prepared.state.output, [], 'optimize');
    ensure(counter.count(item.original) === item.before && counter.count(item.content) === item.after, 'Token counts changed. Run Optimize again.');
    return prepared;
}

// Called inside the book lock after confirmation. Every completed replacement has its own Undo.
export async function applyOptimizations({ selected, scope, data, log, counter, limit, writer, guard }) {
    ensure(selected.length && new Set(selected.map(item => item.uid)).size === selected.length,
        'Select unique approved summaries.');
    ensure(!unresolvedSummaryBatches(log.history, scope.book, data).length, 'Resolve pending history first.');
    const scan = analyze(data, 0);
    for (const item of selected) preflight(scan, item, counter, limit);
    let expected = data;
    for (const item of selected) {
        guard();
        const { source, state, template } = preflight(analyze(expected, 0), item, counter, limit);
        const io = writer();
        const beforeDispatch = io.beforeDispatch;
        io.beforeDispatch = () => { guard(); counter.check(); beforeDispatch?.(); };
        await io.check(expected, 'createentry');
        const batch = await createSummaryBatch(scope, source, state, item.content, template);
        if (manuallyReviewed(item)) batch.items[0].reason = 'Optimize · Manually reviewed after unsuccessful validation';
        io.beforeDispatch();
        log.history.push(batch);
        const applied = await applySummary({ batch, name: item.name, state, content: item.content,
            template, data: expected, io });
        expected = applied.expected;
    }
}
