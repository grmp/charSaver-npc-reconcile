import { canonical, hash, summaryComment } from './analysis.js';
import { summaryBlockerReason, summaryRawEvidenceProblem, validateSummaryContent } from './summary.js';
import { ensure } from './workflow.js';

export const activationFields = Object.freeze([
    'key', 'keysecondary', 'constant', 'vectorized', 'selective', 'selectiveLogic', 'addMemo',
    'order', 'position', 'ignoreBudget', 'excludeRecursion', 'preventRecursion',
    'matchPersonaDescription', 'matchCharacterDescription', 'matchCharacterPersonality',
    'matchScenario', 'matchCreatorNotes', 'delayUntilRecursion', 'probability', 'useProbability',
    'depth', 'outletName', 'group', 'groupOverride', 'groupWeight', 'scanDepth', 'caseSensitive',
    'matchWholeWords', 'useGroupScoring', 'automationId', 'role', 'sticky', 'cooldown', 'delay', 'triggers',
]);

export function activationValues(entry) {
    const filter = entry.characterFilter;
    if (filter && (filter.isExclude || filter.names?.length || filter.tags?.length))
        throw Error('Character-filtered summary templates are unsupported');
    return Object.fromEntries(activationFields.filter(field => Object.hasOwn(entry, field)
        && entry[field] !== undefined).map(field => [field, entry[field]]));
}

export function activationTemplate(group, state) {
    const rows = [...group.summaries, ...group.rows];
    ensure(rows.length, 'Summary activation template missing');
    const values = rows.map(row => canonical(validateActivation(row.entry)));
    ensure(values.every(value => value === values[0]),
        'Conflicting activation settings across summary sources');
    const previous = group.summaries[0];
    const uid = previous?.entry.uid ?? state.updates.at(-1).uid;
    const entry = previous?.entry || group.rows.find(row => row.entry.uid === uid)?.entry;
    ensure(entry, 'Summary activation template missing');
    return { uid, entry };
}

export const encodeLiteral = value => String(value).replace(/\\(?=[{}|])/g, '\\\\');

export function encodeValue(value) {
    if (Array.isArray(value)) {
        ensure(value.every(item => typeof item === 'string'), 'Unsupported activation key encoding');
        return encodeLiteral(JSON.stringify(value));
    }
    if (typeof value === 'string') return encodeLiteral(value);
    if (typeof value === 'boolean') return String(value);
    if (typeof value === 'number') {
        ensure(Number.isFinite(value), 'Unsupported activation number');
        return String(value);
    }
    throw Error('Unsupported activation value');
}

export function validateActivation(entry) {
    const values = activationValues(entry);
    for (const value of Object.values(values)) if (value !== null) encodeValue(value);
    return values;
}

export async function createSummaryBatch(scope, group, state, content, template) {
    const expected = activationTemplate(group, state);
    ensure(expected.uid === template.uid
        && canonical(activationValues(expected.entry)) === canonical(activationValues(template.entry)),
    'Summary activation template changed or conflicts with another source');
    const rows = [...group.summaries, ...group.rows];
    return {
        id: crypto.randomUUID(), time: new Date().toISOString(), book: scope.book,
        kind: 'summary', status: 'pending', summaryUid: null,
        evidenceMark: await hash(state), contentHash: await hash(content),
        templateUid: template.uid, templateHash: await hash(activationValues(template.entry)),
        items: await Promise.all(rows.map(async row => ({
            uid: row.entry.uid, operation: 'disable', before: row.entry.disable,
            fingerprint: await hash(row.entry), disabled: await hash({ ...row.entry, disable: true }),
            status: 'pending', reason: 'Summary compaction · Validated', replacements: [],
        }))),
    };
}

async function writeField(expected, uid, field, value, io, item, status = 'writing') {
    await io.check(expected);
    io.beforeDispatch?.();
    if (item) { item.status = status; io.persist(); }
    expected.entries[uid][field] = structuredClone(value);
    await io.set(uid, field, encodeValue(value), expected);
    await io.verify(expected);
    io.guard();
    io.persist();
}

export async function applySummary({ batch, name, state, content, template, data, io }) {
    ensure(batch.kind === 'summary' && batch.status === 'pending' && batch.summaryUid === null);
    const values = validateActivation(template.entry);
    ensure(await hash(state) === batch.evidenceMark && await hash(content) === batch.contentHash
        && await hash(activationValues(template.entry)) === batch.templateHash,
    'Summary evidence or activation template changed. Generate and approve again.');
    validateSummaryContent(content, state.output);
    let expected = structuredClone(data);
    for (const item of batch.items)
        ensure(item.operation === 'disable' && item.status === 'pending' && expected.entries[item.uid]?.disable === false
            && await hash(expected.entries[item.uid]) === item.fingerprint, 'Summary source evidence changed.');
    batch.status = 'creating';
    io.persist();
    try {
        await io.check(expected, 'createentry');
        io.beforeDispatch?.();
        let item;
        const created = await io.create(expected, async uid => {
            item = { uid, operation: 'create', status: 'creating', fingerprint: null,
                disabled: null, activated: null, reason: 'Summary compaction · Create and activate', replacements: [] };
            batch.summaryUid = uid;
            batch.items.unshift(item);
            io.persist();
        });
        expected = created.data;
        const uid = created.uid, entry = expected.entries[uid];
        ensure(item?.uid === uid, 'Summary create allocation was not journaled');
        item.fingerprint = await hash(entry);
        item.status = 'writing';
        io.persist();
        ensure(entry && entry.uid === uid && !entry.content && !entry.comment && (!entry.key || !entry.key.length),
            'Unexpected new entry defaults or UID. Inspect before retrying.');
        for (const [field, value] of Object.entries(values))
            ensure(value !== null || canonical(entry[field]) === canonical(value),
                'Unsupported null activation value. Inspect the created UID before retrying.');
        await writeField(expected, uid, 'disable', true, io, item);
        await writeField(expected, uid, 'content', content, io, item);
        await writeField(expected, uid, 'comment', summaryComment(name), io, item);
        for (const field of activationFields) {
            if (!Object.hasOwn(values, field)) continue;
            if (canonical(expected.entries[uid][field]) !== canonical(values[field]))
                await writeField(expected, uid, field, values[field], io, item);
        }
        item.disabled = await hash(expected.entries[uid]);
        item.activated = await hash({ ...expected.entries[uid], disable: false });
        item.status = 'created';
        batch.status = 'created';
        io.persist();
        await writeField(expected, uid, 'disable', false, io, item);
        item.activated = await hash(expected.entries[uid]);
        item.status = 'verified';
        batch.status = 'activated';
        io.persist();
        for (const source of batch.items.slice(1)) {
            const current = expected.entries[source.uid];
            ensure(source.operation === 'disable' && source.status === 'pending' && current?.disable === false
                && await hash(current) === source.fingerprint, 'Summary source changed before deactivation.');
            await writeField(expected, source.uid, 'disable', true, io, source);
            source.status = 'verified';
            io.persist();
        }
        await io.check(expected);
        batch.status = 'complete';
        return { uid, items: batch.items };
    } catch (error) {
        batch.status = 'interrupted';
        throw error;
    } finally { io.persist(); }
}

export function summaryScanProblem(scan) {
    if (scan.invalid.length) return 'Unresolved update identity in this book';
    for (const group of scan.groups) {
        const problem = summaryBlockerReason(group);
        if (problem) return problem;
        const rawProblem = summaryRawEvidenceProblem(group);
        if (rawProblem) return rawProblem;
        if (group.rows.some(row => row.reasons.includes('Summary coverage')))
            return 'Mixed active summary and source evidence';
    }
    return '';
}

export function unresolvedSummaryBatches(history, book) {
    return history.filter(batch => {
        if (batch.book !== book || batch.kind !== 'summary' || batch.status === 'resolved') return false;
        if (batch.status === 'complete') return !batch.items.length
            || batch.items.some(item => !['verified', 'superseded'].includes(item.status));
        if (batch.status === 'restored') return !batch.items.length
            || batch.items.some(item => item.status !== 'restored');
        return true;
    });
}

export function resolveSummaryBatch(batch, log) {
    ensure(unresolvedSummaryBatches(log.history, batch.book).includes(batch),
        'Summary batch is not unresolved');
    batch.status = 'resolved';
    log.persist();
}

export async function restorableSummary(batch, data, history) {
    if (batch.kind !== 'summary' || batch.status !== 'complete') return [];
    const items = [];
    for (const item of batch.items) {
        const entry = data.entries[item.uid];
        const newer = history.slice(history.indexOf(batch) + 1).some(other =>
            other.book === batch.book && other.items.some(candidate => candidate.uid === item.uid
                && candidate.status !== 'pending'));
        if (newer || item.status !== 'verified') continue;
        if (item.operation === 'create' && entry?.disable === false
            && item.activated === await hash(entry)) items.push(item);
        if (item.operation === 'disable' && item.before === false && entry?.disable === true
            && item.disabled === await hash(entry)) items.push(item);
    }
    // Starting recovery is all-or-nothing; interrupted recovery blocks later writes for manual resolution.
    return items.length === batch.items.length ? items : [];
}

export async function undoSummary({ batch, items, data, io }) {
    ensure(batch.kind === 'summary' && items.length === batch.items.length,
        'Summary batch is not fully restorable.');
    const expected = structuredClone(data);
    // Keep the created summary active until every prior baseline has been restored.
    const ordered = items.slice().sort((a, b) => a.operation === 'create' ? 1 : b.operation === 'create' ? -1 : 0);
    batch.status = 'restoring';
    io.persist();
    try {
        for (const item of ordered) {
            const entry = expected.entries[item.uid];
            if (item.operation === 'create') {
                ensure(item.status === 'verified' && entry?.disable === false
                    && await hash(entry) === item.activated, 'Created summary changed externally.');
                await writeField(expected, item.uid, 'disable', true, io, item, 'restoring');
            } else {
                ensure(item.operation === 'disable' && item.status === 'verified' && item.before === false
                    && entry?.disable === true && await hash(entry) === item.disabled,
                'Summary source changed externally.');
                await writeField(expected, item.uid, 'disable', false, io, item, 'restoring');
            }
            item.status = 'restored';
            io.persist();
        }
        await io.check(expected);
        batch.status = batch.items.some(item => item.status === 'verified') ? 'partially restored' : 'restored';
    } catch (error) {
        batch.status = 'interrupted';
        throw error;
    } finally { io.persist(); }
}
