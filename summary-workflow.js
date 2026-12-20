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

const activationPolicyFields = new Set(['key', 'role']);
const comparableActivationValues = values => Object.fromEntries(Object.entries(values)
    .filter(([field]) => !activationPolicyFields.has(field)));
const activationRole = entry => entry.role ?? 0;
const activationKeys = entry => {
    const value = entry.key;
    if (value == null) return [];
    if (Array.isArray(value)) return value;
    ensure(typeof value === 'string', 'Unsupported activation key encoding');
    return [value];
};
const mergedActivationKeys = rows => [...new Set(rows.flatMap(row => activationKeys(row.entry)))]
    .sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
const defaultActivationEntry = entry => entry.key === null || entry.role === null ? { ...entry,
    ...(entry.key === null ? { key: [] } : {}),
    ...(entry.role === null ? { role: 0 } : {}),
} : entry;

export function activationTemplate(group, state, override = null) {
    const rows = [...group.summaries, ...group.rows];
    ensure(rows.length, 'Summary activation template missing');
    if (override === null) {
        const values = rows.map(row => validateActivation(row.entry));
        const comparable = values.map(value => canonical(comparableActivationValues(value)));
        ensure(comparable.every(value => value === comparable[0]),
            'Conflicting activation settings across summary sources');
        const previous = group.summaries[0] || null;
        const uid = previous?.entry.uid ?? state.updates.at(-1)?.uid;
        const base = previous?.entry || group.rows.find(row => row.entry.uid === uid)?.entry;
        ensure(base, 'Summary activation template missing');
        if (!previous) {
            const times = state.updates.map(update => Date.parse(update.timestamp + 'Z'));
            const latest = Math.max(...times);
            const latestUids = new Set(state.updates.filter((update, index) => times[index] === latest)
                .map(update => update.uid));
            ensure(latestUids.size, 'Summary activation template missing');
            const roles = new Set(rows.filter(row => latestUids.has(row.entry.uid))
                .map(row => canonical(activationRole(row.entry))));
            ensure(roles.size === 1, 'Conflicting activation settings across summary sources');
        }
        const keys = mergedActivationKeys(rows), baseKeys = Object.hasOwn(base, 'key') ? base.key : [];
        const entry = canonical(baseKeys) === canonical(keys) ? base : { ...base, key: keys };
        return { uid, entry: defaultActivationEntry(entry),
            policy: { key: 'union', role: previous ? 'previous-summary' : 'latest-update' } };
    }
    ensure(typeof override === 'object' && !Array.isArray(override)
        && override.kind === 'activation-template' && Number.isSafeInteger(override.uid)
        && override.confirmed === true, 'Invalid activation template override');
    const sources = activationSources(group);
    const selected = sources.find(source => source.uid === override.uid);
    ensure(selected, 'Activation template override UID is not a summary source');
    const sourceFingerprint = canonical(sources.map(({ uid, values }) => ({ uid, values })));
    ensure(!Object.hasOwn(override, 'sourceFingerprint') || override.sourceFingerprint === sourceFingerprint,
        'Summary activation template changed. Generate and approve again.');
    return { uid: selected.uid, entry: defaultActivationEntry(selected.row.entry),
        override: { kind: 'activation-template', uid: selected.uid, confirmed: true, sourceFingerprint } };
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

export function activationSources(group) {
    return [...group.summaries, ...group.rows].map(row => ({
        row, uid: row.entry.uid, values: validateActivation(row.entry),
    }));
}

export function activationConflictFields(group) {
    const sources = activationSources(group), conflicting = [];
    for (const field of activationFields) {
        const marks = new Set(sources.map(({ values }) => {
            const normalized = { ...values };
            if (!Object.hasOwn(normalized, 'key') || normalized.key == null) normalized.key = [];
            if (!Object.hasOwn(normalized, 'role') || normalized.role == null) normalized.role = 0;
            return Object.hasOwn(normalized, field) ? 'value:' + canonical(normalized[field]) : 'missing';
        }));
        if (marks.size > 1) conflicting.push(field);
    }
    return conflicting.sort();
}

const overrideMark = override => override
    ? { kind: override.kind, uid: override.uid, confirmed: override.confirmed } : null;
const rawOverrideKeys = ['kind', 'uid', 'blockId', 'confirmed'];
const rawOverrideMarks = state => {
    const overrides = state.approvedRawOverrides ?? [];
    ensure(Array.isArray(overrides) && overrides.every(override => override && typeof override === 'object'
        && !Array.isArray(override) && Object.keys(override).every(key => rawOverrideKeys.includes(key))
        && override.kind === 'malformed-raw' && Number.isSafeInteger(override.uid)
        && typeof override.blockId === 'string' && override.blockId && override.confirmed === true),
    'Invalid raw summary override');
    return overrides.map(override => ({ kind: override.kind, uid: override.uid,
        blockId: override.blockId, confirmed: true }));
};

export async function createSummaryBatch(scope, group, state, content, template) {
    const rawOverrides = rawOverrideMarks(state);
    const expected = activationTemplate(group, state, template.override);
    ensure(expected.uid === template.uid
        && canonical(activationValues(expected.entry)) === canonical(activationValues(template.entry))
        && canonical(expected.policy ?? null) === canonical(template.policy ?? null)
        && canonical(overrideMark(expected.override)) === canonical(overrideMark(template.override)),
    'Summary activation template changed or conflicts with another source');
    const rows = [...group.summaries, ...group.rows];
    const batch = {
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
    if (expected.override)
        batch.activationOverride = { kind: 'activation-template', uid: expected.uid, confirmed: true };
    if (rawOverrides.length) batch.rawOverrides = rawOverrides;
    return batch;
}

async function writeField(expected, uid, field, value, io, item, status = 'writing') {
    await io.check(expected);
    io.beforeDispatch?.();
    if (item) { item.status = status; item.field = field; io.persist(); }
    expected.entries[uid][field] = structuredClone(value);
    await io.set(uid, field, encodeValue(value), expected);
    await io.verify(expected);
    io.guard();
    if (item) delete item.field;
    io.persist();
}

export async function applySummary({ batch, name, state, content, template, data, io }) {
    ensure(batch.kind === 'summary' && batch.status === 'pending' && batch.summaryUid === null);
    const journaled = batch.activationOverride ?? null, requested = template.override ?? null;
    ensure(Boolean(journaled) === Boolean(requested)
        && (!journaled || (journaled.kind === 'activation-template' && requested.kind === 'activation-template'
            && journaled.uid === requested.uid && journaled.confirmed === true && requested.confirmed === true)),
    'Summary activation override changed. Generate and approve again.');
    const requestedRaw = rawOverrideMarks(state), journaledRaw = batch.rawOverrides ?? [];
    ensure(Array.isArray(journaledRaw) && canonical(journaledRaw) === canonical(requestedRaw),
        'Summary raw override changed. Generate and approve again.');
    const values = validateActivation(template.entry);
    ensure(await hash(state) === batch.evidenceMark && await hash(content) === batch.contentHash
        && await hash(activationValues(template.entry)) === batch.templateHash,
    'Summary evidence or activation template changed. Generate and approve again.');
    validateSummaryContent(content, state.output, state.winners);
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

export const summaryIdentityProblem = scan => scan.invalid.length
    ? 'Unresolved update identity in this book' : '';

export function summaryGroup(scan, name) {
    const problem = summaryIdentityProblem(scan);
    ensure(!problem, problem);
    const group = scan.groups.find(candidate => candidate.name === name);
    ensure(group, 'Summary evidence unavailable');
    return group;
}

const summaryProblemContext = group => {
    const sources = [...new Set((group.issues || []).map(issue => issue?.blockId
        ? 'block ' + issue.blockId : issue?.uid != null ? 'UID ' + issue.uid : null).filter(Boolean))];
    const details = sources.slice(0, 3).join(', ');
    return group.name + (sources.length ? ' (' + details
        + (sources.length > 3 ? ', +' + (sources.length - 3) + ' more' : '') + ')' : '');
};

export function summaryScanProblem(scan, onlyName = null) {
    const identityProblem = summaryIdentityProblem(scan);
    if (identityProblem) return identityProblem;
    const groups = onlyName === null ? scan.groups
        : scan.groups.filter(candidate => candidate.name === onlyName);
    if (onlyName !== null && groups.length !== 1) return 'Summary evidence unavailable';
    for (const group of groups) {
        const context = summaryProblemContext(group);
        const problem = summaryBlockerReason(group);
        if (problem) return context + ': ' + problem;
        const rawProblem = summaryRawEvidenceProblem(group);
        if (rawProblem) return context + ': ' + rawProblem;
        if (group.rows.some(row => row.reasons.includes('Summary coverage')))
            return context + ': Mixed active summary and source evidence';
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

// Read-only comparison. Journal status alone cannot tell whether a dispatched save landed.
export async function inspectSummaryBatch(batch, data) {
    const created = batch.items.find(item => item.operation === 'create');
    const originals = batch.items.filter(item => item.operation === 'disable');
    const uid = batch.summaryUid;
    if (!Number.isSafeInteger(uid) || created?.uid !== uid || !originals.length
        || originals.length + 1 !== batch.items.length
        || new Set(batch.items.map(item => item.uid)).size !== batch.items.length) return null;
    const entry = data.entries[uid];
    const state = entry?.uid !== uid ? 'missing' : entry.disable === true ? 'inactive'
        : entry.disable === false ? 'active' : 'unknown';
    const changed = [];
    for (const item of originals) {
        const source = data.entries[item.uid];
        if (!Number.isSafeInteger(item.uid) || source?.uid !== item.uid || source.disable !== false
            || await hash(source) !== item.fingerprint) changed.push(item.uid);
    }
    const stoppedEarly = batch.status === 'interrupted' && ['creating', 'writing', 'created'].includes(created.status)
        && originals.every(item => item.status === 'pending');
    return { uid, state, changed, count: originals.length, stoppedEarly,
        canKeep: stoppedEarly && !changed.length && state === 'inactive' };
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
