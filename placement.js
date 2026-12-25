import { encodeLiteral } from './literal.js';

export const positionNames = Object.freeze({
    0: 'Before Character Definitions',
    1: 'After Character Definitions',
    2: "Before Author's Note",
    3: "After Author's Note",
    4: 'At Depth',
    5: 'Before Example Messages',
    6: 'After Example Messages',
    7: 'Outlet',
});

export const roleNames = Object.freeze({ 0: 'System', 1: 'User', 2: 'Assistant' });

function normalizedInteger(value, maximum, label) {
    if (!Number.isSafeInteger(value) || value < 0 || value > maximum)
        throw Error(label + ' must be an integer between 0 and ' + maximum + '.');
    return value;
}

export function normalizePlacement(placement) {
    if (placement == null) return null;
    if (typeof placement !== 'object' || Array.isArray(placement)) throw Error('Invalid entry placement.');
    const normalized = {
        order: normalizedInteger(placement.order, Number.MAX_SAFE_INTEGER, 'Entry order'),
        depth: normalizedInteger(placement.depth, Number.MAX_SAFE_INTEGER, 'Entry depth'),
        position: normalizedInteger(placement.position, 7, 'Entry position'),
    };
    if (normalized.position === 4) normalized.role = normalizedInteger(placement.role, 2, 'Entry role');
    if (normalized.position === 7) {
        const outletName = String(placement.outletName ?? '').trim();
        if (!outletName) throw Error('An outlet name is required for the Outlet position.');
        normalized.outletName = outletName;
    }
    return normalized;
}

export function placementFields(placement) {
    const fields = ['order', 'depth', 'position'];
    if (placement.position === 4) fields.push('role');
    if (placement.position === 7) fields.push('outletName');
    return fields;
}

export function describePlacement(placement) {
    const normalized = normalizePlacement(placement);
    if (!normalized) return '';
    const parts = ['Order ' + normalized.order, 'Depth ' + normalized.depth, positionNames[normalized.position]];
    if (Object.hasOwn(normalized, 'role')) parts.push('Role: ' + roleNames[normalized.role]);
    if (Object.hasOwn(normalized, 'outletName')) parts.push('Outlet: ' + normalized.outletName);
    return parts.join(' · ');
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

const placementDefaults = Object.freeze({ order: 100, depth: 4, position: 0, role: 0, outletName: '' });

export function migrationPlan(data, placement) {
    const normalized = normalizePlacement(placement);
    if (!normalized) throw Error('Entry placement is required for migration.');
    if (!data?.entries || typeof data.entries !== 'object' || Array.isArray(data.entries))
        throw Error('Unsupported lorebook.');
    const changes = [], uids = new Set(), fields = placementFields(normalized);
    for (const [id, entry] of Object.entries(data.entries)) {
        if (!updateEntryName(entry)) continue;
        if (!Number.isSafeInteger(entry.uid) || String(entry.uid) !== id)
            throw Error('Update entry UID ' + id + ' is ambiguous. Inspect it before migration.');
        uids.add(entry.uid);
        for (const field of fields) {
            const missing = !Object.hasOwn(entry, field);
            let current = entry[field];
            if (field === 'role' && current === null) {
                if (normalized.role === 0) continue;
                throw Error('Update entry UID ' + entry.uid
                    + ' has a null role; only the System default can be migrated without manual normalization.');
            }
            if (missing) current = placementDefaults[field];
            if (field === 'outletName' ? current != null && typeof current !== 'string'
                : typeof current !== 'number' || !Number.isFinite(current)) {
                throw Error('Update entry UID ' + entry.uid + ' needs '
                    + (field === 'outletName' ? 'a string outletName' : 'a numeric ' + field)
                    + ' before migration. Normalize it in World Info first.');
            }
            if (missing || current !== normalized[field]) changes.push({ uid: entry.uid, field, value: normalized[field] });
        }
    }
    return { placement: normalized, changes, entryCount: uids.size };
}

export async function migrateUpdateEntries({ data, placement, io, onProgress }) {
    const plan = migrationPlan(data, placement);
    const expected = structuredClone(data);
    let completed = 0;
    for (const change of plan.changes) {
        await io.check(expected);
        io.beforeDispatch?.();
        const entry = expected.entries[change.uid];
        if (!updateEntryName(entry)) throw Error('Update entry UID ' + change.uid + ' changed before migration.');
        entry[change.field] = change.value;
        await io.set(change.uid, change.field, encodeLiteral(String(change.value)), expected);
        await io.verify(expected);
        io.guard();
        completed++;
        await onProgress?.({ ...change, completed, total: plan.changes.length });
    }
    return { entryCount: plan.entryCount,
        changedEntries: new Set(plan.changes.map(change => change.uid)).size,
        changedFields: plan.changes.length };
}
