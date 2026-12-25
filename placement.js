export const placementFields = Object.freeze(['order', 'depth']);

export function normalizePlacement(placement) {
    if (placement == null) return null;
    if (typeof placement !== 'object' || Array.isArray(placement)) throw Error('Invalid entry placement.');
    const normalized = {};
    for (const field of placementFields) {
        const value = placement[field];
        if (!Number.isSafeInteger(value) || value < 0)
            throw Error('Entry order and depth must be nonnegative integers.');
        normalized[field] = value;
    }
    return normalized;
}

export function updateEntryName(entry) {
    const comment = String(entry?.comment || '');
    const patterns = [
        /^Update for ([^\r\n]+)$/,
        /^Update ([^\r\n]+) #[1-9]\d*$/,
        /^Update #[1-9]\d* for ([^\r\n]+)$/,
        /^Update ([^\r\n]+) Summary$/,
    ];
    for (const pattern of patterns) {
        const match = pattern.exec(comment);
        if (match && match[1] === match[1].trim() && match[1]) return match[1];
    }
    return null;
}

export function migrationPlan(data, placement) {
    const normalized = normalizePlacement(placement);
    if (!normalized) throw Error('Entry placement is required for migration.');
    if (!data?.entries || typeof data.entries !== 'object' || Array.isArray(data.entries))
        throw Error('Unsupported lorebook.');
    const changes = [], uids = new Set();
    for (const [id, entry] of Object.entries(data.entries)) {
        if (!updateEntryName(entry)) continue;
        if (!Number.isSafeInteger(entry.uid) || String(entry.uid) !== id)
            throw Error('Update entry UID ' + id + ' is ambiguous. Inspect it before migration.');
        uids.add(entry.uid);
        for (const field of placementFields) {
            if (typeof entry[field] !== 'number' || !Number.isFinite(entry[field]))
                throw Error('Update entry UID ' + entry.uid + ' needs a numeric ' + field
                    + ' before migration. Normalize it in World Info first.');
            if (entry[field] !== normalized[field]) changes.push({ uid: entry.uid, field, value: normalized[field] });
        }
    }
    return { placement: normalized, changes, entryCount: uids.size };
}

export async function migrateUpdateEntries({ data, placement, io }) {
    const plan = migrationPlan(data, placement);
    const expected = structuredClone(data);
    for (const change of plan.changes) {
        await io.check(expected);
        io.beforeDispatch?.();
        const entry = expected.entries[change.uid];
        if (!updateEntryName(entry)) throw Error('Update entry UID ' + change.uid + ' changed before migration.');
        entry[change.field] = change.value;
        await io.set(change.uid, change.field, String(change.value), expected);
        await io.verify(expected);
        io.guard();
    }
    return { entryCount: plan.entryCount,
        changedEntries: new Set(plan.changes.map(change => change.uid)).size,
        changedFields: plan.changes.length };
}
