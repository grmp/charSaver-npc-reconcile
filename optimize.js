import { analyze, canonical } from './analysis.js';
import { optimizeDraft, validateOptimization, validateSummaryContent } from './summary.js';
import { activationTemplate, applySummary, createSummaryBatch, summaryScanProblem,
    unresolvedSummaryBatches } from './summary-workflow.js';
import { ensure } from './workflow.js';

export function savings(before, after) {
    ensure([before, after].every(n => Number.isSafeInteger(n) && n > 0), 'Invalid token count.');
    return { before, after, eligible: 100n * BigInt(after) <= 85n * BigInt(before) };
}

function prepare(group, limit) {
    ensure(group.summaries.length === 1, 'Multiple active summaries');
    const row = group.summaries[0], { uid, content } = row.entry;
    const output = { name: group.name, timestamp: row.blocks[0].timestamp };
    validateSummaryContent(content, output);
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
const verified = new WeakMap();
export async function assessOptimizations(rows, counter, config, signal, check, progress, request) {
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
        progress(row, 'Generating');
        try { proposal = await optimizeDraft(row.state, config, signal, request); }
        catch {
            results.push({ ...row, before, reason: 'Generation failed or draft did not pass safety checks' });
        }
        await checkContext();
        if (!proposal) continue;
        const { content } = proposal;
        try { counts = savings(before, counter.count(content)); }
        catch {
            counter.check();
            results.push({ ...row, before, content, reason: 'Draft token count unavailable' });
            continue;
        }
        const item = { ...row, ...counts, content };
        if (!counts.eligible) {
            results.push({ ...item, reason: 'Below 15%' });
            continue;
        }
        progress(row, 'Validating');
        try {
            await validateOptimization(row.state, proposal, config, signal, request);
            const approved = Object.freeze({ ...item, validated: true });
            verified.set(approved, counter);
            results.push(approved);
        } catch { results.push({ ...item, reason: 'Independent validation failed or unavailable' }); }
        await checkContext();
    }
    return results;
}

function preflight(scan, item, counter, limit) {
    ensure(verified.get(item) === counter && item.validated && item.eligible, 'Unverified optimization.');
    const problem = summaryScanProblem(scan, item.name);
    ensure(!problem, problem);
    const group = scan.groups.find(g => g.name === item.name);
    ensure(group && canonical(group.summaries[0]?.entry) === item.fingerprint, 'Original summary changed.');
    const prepared = prepare(group, limit);
    validateSummaryContent(item.content, prepared.state.output);
    ensure(counter.count(item.original) === item.before && counter.count(item.content) === item.after
        && savings(item.before, item.after).eligible, 'Token counts changed. Run Optimize again.');
    return prepared;
}

// Called inside the book lock after confirmation. Every completed replacement has its own Undo.
export async function applyOptimizations({ selected, scope, data, log, counter, limit, writer, guard }) {
    ensure(selected.length && new Set(selected.map(item => item.uid)).size === selected.length,
        'Select unique validated summaries.');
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
        io.beforeDispatch();
        log.history.push(batch);
        const applied = await applySummary({ batch, name: item.name, state, content: item.content,
            template, data: expected, io });
        expected = applied.expected;
    }
}
