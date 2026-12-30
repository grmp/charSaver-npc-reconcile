import { analyze, canonical, hash, summaryComment } from './analysis.js';
import { conflictOptions, summaryEvidence, summaryBlockerReason, summaryRawEvidenceProblem, validateSummaryContent } from './summary.js';
import { ensure } from './workflow.js';
import { normalizePlacement } from './placement.js';
import { encodeLiteral } from './literal.js';

export { encodeLiteral };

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
const comparableActivationValues = (values, placement) => Object.fromEntries(Object.entries(values)
    .filter(([field]) => !activationPolicyFields.has(field) && !Object.hasOwn(placement || {}, field)));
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

export function activationTemplate(group, state, override = null, placement = null) {
    const rows = [...group.summaries, ...group.rows];
    if (state.operation === 'optimize') {
        ensure(!placement && !override && group.summaries.length === 1 && !group.rows.length,
            'Optimize requires exactly one original summary.');
        const { entry } = group.summaries[0];
        ensure(entry.uid === state.previousSummary.uid && entry.content === state.previousSummary.content);
        validateActivation(entry);
        return { uid: entry.uid, entry };
    }
    const normalizedPlacement = normalizePlacement(placement);
    const withPlacement = template => normalizedPlacement ? { ...template,
        entry: { ...template.entry, ...normalizedPlacement }, placement: normalizedPlacement } : template;
    ensure(rows.length, 'Summary activation template missing');
    if (override === null) {
        const values = rows.map(row => validateActivation(row.entry));
        const comparable = values.map(value => canonical(comparableActivationValues(value, normalizedPlacement)));
        ensure(comparable.every(value => value === comparable[0]),
            'Conflicting activation settings across summary sources');
        const previous = group.summaries[0] || null;
        const uid = previous?.entry.uid ?? state.updates.at(-1)?.uid;
        const base = previous?.entry || group.rows.find(row => row.entry.uid === uid)?.entry;
        ensure(base, 'Summary activation template missing');
        if (!previous && !Object.hasOwn(normalizedPlacement || {}, 'role')) {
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
        return withPlacement({ uid, entry: defaultActivationEntry(entry),
            policy: { key: 'union', role: previous ? 'previous-summary' : 'latest-update' } });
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
    return withPlacement({ uid: selected.uid, entry: defaultActivationEntry(selected.row.entry),
        override: { kind: 'activation-template', uid: selected.uid, confirmed: true, sourceFingerprint } });
}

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

export function activationConflictFields(group, placement = null) {
    const sources = activationSources(group), conflicting = [];
    const normalizedPlacement = normalizePlacement(placement);
    for (const field of activationFields) {
        if (Object.hasOwn(normalizedPlacement || {}, field)) continue;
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
    const expected = activationTemplate(group, state, template.override, template.placement ?? null);
    ensure(expected.uid === template.uid
        && canonical(activationValues(expected.entry)) === canonical(activationValues(template.entry))
        && canonical(expected.policy ?? null) === canonical(template.policy ?? null)
        && canonical(expected.placement ?? null) === canonical(template.placement ?? null)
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
    if (state.operation === 'optimize') batch.optimize = true;
    if (expected.override)
        batch.activationOverride = { kind: 'activation-template', uid: expected.uid, confirmed: true };
    if (expected.placement) batch.placement = { ...expected.placement };
    if (rawOverrides.length) batch.rawOverrides = rawOverrides;
    return batch;
}

async function writeField(expected, uid, field, value, io, item, status = 'writing') {
    const checkpoint = item?.operation === 'create' && status === 'writing' ? {
        beforeWrite: await hash(expected.entries[uid]),
        afterWrite: await hash({ ...expected.entries[uid], [field]: value }),
    } : null;
    await io.check(expected);
    io.beforeDispatch?.();
    if (item) {
        if (checkpoint) Object.assign(item, checkpoint);
        item.status = status;
        item.field = field;
        io.persist();
    }
    expected.entries[uid][field] = structuredClone(value);
    await io.set(uid, field, encodeValue(value), expected);
    await io.verify(expected);
    io.guard();
    if (checkpoint) item.beforeWrite = item.afterWrite;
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
    ensure(canonical(batch.placement ?? null) === canonical(template.placement ?? null),
        'Summary placement changed. Generate and approve again.');
    ensure(await hash(state) === batch.evidenceMark && await hash(content) === batch.contentHash
        && await hash(activationValues(template.entry)) === batch.templateHash,
    'Summary evidence or activation template changed. Generate and approve again.');
    validateSummaryContent(content, state.output, state.winners, state.operation);
    let expected = structuredClone(data);
    for (const item of batch.items)
        ensure(item.operation === 'disable' && item.status === 'pending' && expected.entries[item.uid]?.disable === false
            && await hash(expected.entries[item.uid]) === item.fingerprint, 'Summary source evidence changed.');
    batch.baseline = await hash(data);
    batch.winnerIds = conflictList(state).map(({ tieId, counterpart, property }) =>
        state.winners?.find(w => w.tieId === tieId && w.counterpart === counterpart && w.property === property)?.uid ?? null);
    batch.awaitingCreate = true;
    batch.status = 'creating';
    io.persist();
    try {
        expected = await allocateSummary(batch, expected, io);
        return await finishSummary(batch, expected, name, content, values, io);
    } catch (error) {
        batch.status = 'interrupted';
        throw error;
    } finally { io.persist(); }
}

async function allocateSummary(batch, expected, io) {
    await io.check(expected, 'createentry');
    io.beforeDispatch?.();
    delete batch.awaitingCreate;
    io.persist();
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
    ensure(entry && entry.uid === uid && !entry.content && !entry.comment && (!entry.key || !entry.key.length),
        'Unexpected new entry defaults or UID. Inspect before retrying.');
    item.fingerprint = await hash(entry);
    item.status = 'writing';
    io.persist();
    return expected;
}

// World Info coerces command arguments using the destination field's current type.
// The scanner treats false and zero as off, and true as recursion level one.
const timers = ['sticky', 'cooldown', 'delay'];
function destinationValues(entry, values) {
    values = { ...values };
    // setentryfield stores text for nullable timers. A literal "0" is truthy
    // in the timed effect checks, so preserve null or clear an existing string.
    for (const timer of timers) {
        const target = values[timer], current = entry[timer];
        if (!Object.hasOwn(values, timer) || target === null || typeof current === 'number') continue;
        if (current !== null && typeof current !== 'string') continue;
        if (typeof target === 'string') continue;
        ensure(Number.isSafeInteger(target) && target >= 0, 'Unsupported timer value.');
        values[timer] = target === 0 ? (current === null ? null : '') : String(target);
    }
    const field = 'delayUntilRecursion';
    if (!Object.hasOwn(values, field)) return values;
    const current = entry[field], target = values[field];
    const level = typeof target === 'boolean' ? Number(target) : target;
    ensure(level === null || (Number.isSafeInteger(level) && level >= 0), 'Unsupported recursion delay.');
    if (level === null) return values;
    if (typeof current === 'boolean') {
        ensure(level <= 1, 'The destination cannot represent this recursion level.');
        return { ...values, [field]: Boolean(level) };
    }
    // A previous numeric write of "false" can have persisted as null. The scanner
    // skips falsy delays. Sending "0" to a null field would leave a truthy string.
    if (current === null) {
        ensure(level === 0, 'The destination cannot represent this recursion level.');
        return { ...values, [field]: null };
    }
    return { ...values, [field]: level };
}

// The same ordered writer handles the initial save and a separately confirmed continuation.
async function finishSummary(batch, expected, name, content, values, io) {
    const [item, ...sources] = batch.items;
    const uid = item.uid, entry = expected.entries[uid];
    if (item.status !== 'verified' && !(item.activated && entry.disable === false)) {
        const destination = destinationValues(entry, values);
        if (batch.optimize) ensure(canonical(destination) === canonical(values),
            'Destination cannot preserve the original activation settings exactly.');
        values = destination;
        for (const [field, value] of Object.entries(values))
            ensure(value !== null || canonical(entry[field]) === canonical(value),
                'Unsupported null activation value. Inspect the created UID before retrying.');
        const fields = { disable: true, content, comment: summaryComment(name), ...values };
        for (const [field, value] of Object.entries(fields)) {
            if (canonical(entry[field]) !== canonical(value))
                await writeField(expected, uid, field, value, io, item);
        }
        item.disabled = await hash(entry);
        item.activated = await hash({ ...entry, disable: false });
        // The host may supply extra defaults absent from a sparse source entry.
        if (batch.optimize) batch.savedActivationHash = await hash(validateActivation(entry));
        item.status = 'created';
        batch.status = 'created';
        io.persist();
        await writeField(expected, uid, 'disable', false, io, item);
    }
    ensure(entry.disable === false && item.activated === await hash(entry));
    item.status = 'verified';
    delete item.field;
    delete item.beforeWrite;
    delete item.afterWrite;
    batch.status = 'activated';
    io.persist();
    for (const source of sources) {
        const current = expected.entries[source.uid];
        if (current.disable === false) {
            ensure(source.operation === 'disable' && ['pending', 'writing'].includes(source.status)
                && await hash(current) === source.fingerprint, 'Summary source changed before deactivation.');
            await writeField(expected, source.uid, 'disable', true, io, source);
        } else ensure(current.disable === true && await hash(current) === source.disabled);
        source.status = 'verified';
        delete source.field;
        io.persist();
    }
    await io.check(expected);
    batch.status = 'complete';
    return { uid, items: batch.items, expected };
}

const conflictList = state => (state.tieGroups || []).flatMap(tie => tie.conflicts.map(conflict =>
    ({ ...conflict, tieId: tie.id })));

async function approvedState(group, batch) {
    const build = choices => summaryEvidence(group, Infinity, batch.rawOverrides, choices).state;
    const base = build([]);
    ensure(base);
    const conflicts = conflictList(base);
    // Older journals only retained the evidence hash. Accept a reconstruction only on an exact match.
    let combinations = [[]];
    if (batch.winnerIds) ensure(batch.winnerIds.length === conflicts.length);
    else if (await hash(base) === batch.evidenceMark) return base;
    for (const [index, conflict] of conflicts.entries()) {
        const ids = batch.winnerIds ? [batch.winnerIds[index]] : [null, ...conflictOptions(conflict).map(v => v.uid)];
        ensure(combinations.length * ids.length <= 64);
        combinations = combinations.flatMap(choices => ids.map(uid => uid === null ? choices
            : [...choices, { ...conflict, uid }]));
    }
    for (const choices of combinations) {
        const state = build(choices);
        if (state && await hash(state) === batch.evidenceMark) return state;
    }
    throw Error('The approved evidence or winning updates could not be verified.');
}

async function matchesPartial(item, entry, name, content, legacy) {
    const mark = await hash(entry);
    if (item.status === 'verified') return mark === item.activated && entry.disable === false;
    if (item.status === 'created') return entry.disable === true && mark === item.disabled;
    if (item.status !== 'writing') return false;
    if (item.activated) return mark === item.activated || mark === item.disabled;
    if (item.beforeWrite) return mark === item.beforeWrite || mark === item.afterWrite;
    if (mark === item.fingerprint) return true;
    if (!legacy || entry.disable !== true || entry.content !== content
        || !['', summaryComment(name)].includes(entry.comment)) return false;
    // Confirm an older incomplete entry by matching its exact allocation defaults.
    for (const disable of [false, true]) {
        for (const key of [entry.key, []]) {
            if (await hash({ ...entry, disable, key, content: '', comment: '' }) === item.fingerprint) return true;
        }
    }
    return false;
}

export async function summaryContinuation(batch, data, draft) {
    ensure(!batch.optimize, 'Inspect the interrupted optimization in History before running Optimize again.');
    ensure(batch.kind === 'summary' && ['creating', 'created', 'activated', 'interrupted'].includes(batch.status));
    const allocate = batch.awaitingCreate === true && batch.summaryUid === null && Boolean(batch.baseline);
    const item = allocate ? null : batch.items[0], sources = allocate ? batch.items : batch.items.slice(1);
    const uid = batch.summaryUid, entry = allocate ? null : data.entries[uid];
    ensure(sources.length && !batch.undoStarted);
    if (!allocate) ensure(Number.isSafeInteger(uid) && item?.operation === 'create' && item.uid === uid
        && entry?.uid === uid && item.fingerprint);
    const content = entry?.content || draft;
    ensure(content && await hash(content) === batch.contentHash, 'The validated text is missing or changed.');
    const baseline = structuredClone(data);
    if (!allocate) delete baseline.entries[uid]; // In-memory reconstruction only. Never sent to the host.
    let pending = false;
    const remaining = [];
    for (const source of sources) {
        const original = baseline.entries[source.uid];
        ensure(source.operation === 'disable' && source.before === false && original?.uid === source.uid
            && ['pending', 'writing', 'verified'].includes(source.status));
        if (source.status !== 'pending') ensure(!pending && item?.status === 'verified');
        pending ||= source.status !== 'verified';
        if (original.disable === true) {
            ensure(source.status !== 'pending' && await hash(original) === source.disabled);
            original.disable = false;
        } else {
            ensure(original.disable === false && source.status !== 'verified');
            remaining.push(source.uid);
        }
        ensure(await hash(original) === source.fingerprint);
    }
    if (batch.baseline) ensure(await hash(baseline) === batch.baseline);
    const scan = analyze(baseline, 0);
    const group = scan.groups.find(g => g.rows.some(row => row.entry.uid === sources.at(-1).uid));
    ensure(group && !scan.invalid.length);
    const rows = [...group.summaries, ...group.rows];
    ensure(canonical(rows.map(row => row.entry.uid)) === canonical(sources.map(source => source.uid)));
    const state = await approvedState(group, batch);
    validateSummaryContent(content, state.output, state.winners,
        batch.optimize ? 'optimize' : state.operation);
    const template = activationTemplate(group, state, batch.activationOverride, batch.placement ?? null);
    const values = validateActivation(template.entry);
    ensure(template.uid === batch.templateUid && await hash(values) === batch.templateHash);
    if (allocate) return { name: group.name, content, values, remaining, uid, allocate };
    const destination = destinationValues(entry, values);
    if (!await matchesPartial(item, entry, group.name, content, !batch.baseline)) {
        // Only accept the known conversion failure on an inactive entry. Reconstruct
        // both sides of that single write and require both full-entry hashes.
        const field = item.field;
        const timer = timers.includes(field) && Number.isSafeInteger(values[field])
            && values[field] >= 0 && entry[field] === String(values[field]);
        const recursion = field === 'delayUntilRecursion' && entry[field] === null && values[field] === false;
        ensure(item.status === 'writing' && !item.activated && entry.disable === true && (timer || recursion)
            && await hash({ ...entry, [field]: timer ? null : 0 }) === item.beforeWrite
            && await hash({ ...entry, [field]: values[field] }) === item.afterWrite);
    }
    if (await hash(entry) === item.fingerprint)
        ensure(!entry.content && !entry.comment && (!entry.key || !entry.key.length));
    if (!batch.baseline && entry.key?.length) ensure(canonical(entry.key) === canonical(values.key));
    if (item.activated) ensure(await hash({ ...entry, disable: false, content, comment: summaryComment(group.name),
        ...destination }) === item.activated);
    return { name: group.name, content, values, remaining, uid, active: Boolean(item.activated && !entry.disable) };
}

// A fresh copy never reuses or edits the interrupted destination. Rebuild the
// approved operation from today's active evidence and verify every source.
export async function replacementPlan(batch, data, draft) {
    ensure(!batch.optimize, 'Inspect the interrupted optimization in History before running Optimize again.');
    const report = await inspectSummaryBatch(batch, data);
    ensure(report?.canKeep && !batch.undoStarted && batch.items[0].operation === 'create'
        && batch.items[0].status === 'writing' && timers.includes(batch.items[0].field),
        'Only an inactive entry interrupted during timer setup can be replaced.');
    const content = draft || data.entries[report.uid].content;
    ensure(content && await hash(content) === batch.contentHash, 'The approved text could not be verified.');
    const scan = analyze(data, 0), sources = batch.items.slice(1);
    const group = scan.groups.find(g => g.rows.some(row => row.entry.uid === sources.at(-1).uid));
    ensure(group && !scan.invalid.length, 'The original NPC could not be identified.');
    const rows = [...group.summaries, ...group.rows];
    ensure(canonical(rows.map(row => row.entry.uid)) === canonical(sources.map(source => source.uid)),
        'The active sources changed. Check World Info.');
    const state = await approvedState(group, batch);
    validateSummaryContent(content, state.output, state.winners,
        batch.optimize ? 'optimize' : state.operation);
    const template = activationTemplate(group, state, batch.activationOverride, batch.placement ?? null);
    ensure(template.uid === batch.templateUid && await hash(validateActivation(template.entry)) === batch.templateHash,
        'The approved activation settings changed.');
    return { replacement: true, allocate: true, uid: report.uid, remaining: sources.map(s => s.uid),
        group, state, content, template, name: group.name };
}

export async function resumeSummary({ batch, data, draft, io }) {
    const plan = await summaryContinuation(batch, data, draft);
    await io.check(data);
    try {
        let expected = structuredClone(data);
        if (plan.allocate) expected = await allocateSummary(batch, expected, io);
        return await finishSummary(batch, expected, plan.name, plan.content, plan.values, io);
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

// An edit after a completed save revokes undo ownership. It is not an
// interrupted write. Check the current structure without renewing any hashes.
function intactEditedBatch(batch, data, scan, later) {
    const [created, ...sources] = batch.items;
    if (batch.undoStarted || created?.operation !== 'create' || created.uid !== batch.summaryUid
        || !sources.length || new Set(batch.items.map(i => i.uid)).size !== batch.items.length
        || batch.items.some(i => !Number.isSafeInteger(i.uid) || data.entries[i.uid]?.uid !== i.uid)) return false;
    const projected = {};
    for (const item of sources) {
        const entry = data.entries[item.uid];
        if (item.operation !== 'disable' || item.before !== false || entry.disable !== true
            || !['verified', 'changed externally'].includes(item.status)) return false;
        projected[item.uid] = { ...entry, disable: false };
    }
    // Parse disabled originals in isolation. This projection never reaches the host.
    const previous = analyze({ entries: projected }, 0);
    const [group] = previous.groups;
    if (previous.invalid.length || previous.groups.length !== 1
        || group.rows.length + group.summaries.length !== sources.length) return false;
    // A confirmed Optimize record still explains why the previous copy is
    // inactive. Follow only verified, forward links to the same NPC.
    let uid = created.uid;
    for (const next of later) {
        if (data.entries[uid].disable !== true) break;
        if (data.entries[uid].comment !== summaryComment(group.name)) return false;
        if (next.book !== batch.book || next.kind !== 'summary') continue;
        const source = next.items.find(i => i.operation === 'disable' && i.uid === uid
            && i.before === false && ['verified', 'changed externally'].includes(i.status));
        if (!source) continue;
        if (next.status === 'complete') return true;
        if (next.status !== 'resolved' || next.optimize !== true || next.undoStarted
            || next.templateUid !== uid || next.items.length !== 2 || source.status !== 'verified'
            || next.items.some(i => i.field)) continue;
        const copy = next.items.find(i => i.operation === 'create');
        if (!copy || !['verified', 'changed externally'].includes(copy.status)
            || copy.uid !== next.summaryUid || !Number.isSafeInteger(copy.uid)
            || copy.uid === uid || data.entries[copy.uid]?.uid !== copy.uid) return false;
        uid = copy.uid;
    }
    if (data.entries[uid].disable !== false || !['verified', 'changed externally', 'superseded'].includes(created.status)
        || summaryScanProblem(scan, group.name)) return false;
    const current = scan.groups.find(g => g.name === group.name);
    return current?.summaries.length === 1 && current.summaries[0].entry.uid === uid;
}

export function unresolvedSummaryBatches(history, book, data) {
    let scan;
    return history.filter((batch, index) => {
        if (batch.book !== book || batch.kind !== 'summary' || batch.status === 'resolved') return false;
        if (batch.status === 'complete') {
            if (data?.entries && batch.items.some(i => i.status === 'changed externally')
                && batch.items.every(i => ['verified', 'superseded', 'changed externally'].includes(i.status)))
                return !intactEditedBatch(batch, data, scan ??= analyze(data, 0), history.slice(index + 1));
            return !batch.items.length || batch.items.some(item => !['verified', 'superseded'].includes(item.status));
        }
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
    const changed = [], modified = [], inactive = [], missing = [], ambiguous = [];
    for (const item of originals) {
        const source = data.entries[item.uid];
        if (!Number.isSafeInteger(item.uid) || !source) missing.push(item.uid);
        else if (source.uid !== item.uid || typeof source.disable !== 'boolean'
            || item.before !== false || !/^[a-f0-9]{64}$/.test(item.fingerprint)) ambiguous.push(item.uid);
        else if (source.disable) inactive.push(item.uid);
        else if (await hash(source) !== item.fingerprint) modified.push(item.uid);
        else continue;
        changed.push(item.uid);
    }
    // Inspect an in-memory projection only. Never pass it to the writer.
    let comparison;
    if (inactive.length && !missing.length && !ambiguous.length) {
        const projected = {};
        let unchanged = 0;
        for (const item of originals) {
            const source = data.entries[item.uid];
            projected[item.uid] = { ...source, disable: false };
            if (source.disable && await hash(source) === item.disabled
                && await hash(projected[item.uid]) === item.fingerprint) unchanged++;
        }
        const previous = analyze({ entries: projected }, 0);
        const current = analyze(data, 0);
        const identity = !previous.invalid.length && previous.groups.length === 1
            && previous.groups[0].rows.length + previous.groups[0].summaries.length === originals.length;
        const group = identity && current.groups.find(g => g.name === previous.groups[0].name);
        const summaries = [];
        for (const row of group?.summaries || []) {
            summaries.push({ uid: row.entry.uid, exact: await hash(row.entry.content) === batch.contentHash });
        }
        comparison = { name: group?.name, unchanged, identity, summaries, activeUpdates: group?.rows.length || 0,
            draftMatches: Boolean(entry?.content && await hash(entry.content) === batch.contentHash),
            clean: !summaryScanProblem(current) };
    }
    const stoppedEarly = batch.status === 'interrupted' && ['creating', 'writing', 'created'].includes(created.status)
        && originals.every(item => item.status === 'pending');
    // A final coordination failure can leave both writes verified but the batch open.
    // Never infer success from matching text alone or renew the original Undo hashes.
    let matchingOptimization = false;
    const source = originals[0];
    if (batch.kind === 'summary' && batch.optimize === true && !batch.undoStarted
        && ['complete', 'activated', 'interrupted'].includes(batch.status)
        && originals.length === 1 && batch.templateUid === source.uid && source.status === 'verified'
        && !created.field && !source.field && ['verified', 'changed externally'].includes(created.status)
        && state === 'active' && comparison?.clean && comparison.unchanged === 1
        && comparison.summaries.length === 1 && comparison.summaries[0].uid === uid
        && comparison.summaries[0].exact && entry.comment === data.entries[source.uid].comment) {
        try {
            const settings = await hash(validateActivation(entry));
            // Older journals only have the source template and full activated copy.
            const copyMatches = batch.savedActivationHash
                ? settings === batch.savedActivationHash
                : settings === batch.templateHash || await hash(entry) === created.activated;
            matchingOptimization = copyMatches
                && await hash(validateActivation(data.entries[source.uid])) === batch.templateHash;
        } catch { /* Unsupported settings require individual inspection. */ }
    }
    return { uid, state, changed, modified, inactive, missing, ambiguous, comparison, matchingOptimization, count: originals.length, stoppedEarly,
        canReview: stoppedEarly && !batch.undoStarted && state === 'inactive'
            && modified.length > 0 && modified.length === changed.length,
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
    batch.undoStarted = true;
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
