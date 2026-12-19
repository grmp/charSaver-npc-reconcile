import { attrs, PARSER_VERSION, classifyIssue, parseUpdateBlocks } from './parser.js';

export { parseUpdateBlocks } from './parser.js';
export const ANALYSIS_VERSION = `4.${PARSER_VERSION}`;
export const estimate = text => Math.ceil(text.length / 4);
export const summaryComment = name => 'Update ' + name + ' Summary';
export const canonical = value => JSON.stringify(value, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
export async function hash(value) {
    const bytes = new TextEncoder().encode(canonical(value));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

export function resolveBook(settings = {}, metadata = {}, cards = [], id, manual = '') {
    if (manual) return { book: manual, scope: 'Manual' };
    if (settings.lorebookScope !== 'character') {
        return { book: metadata.characterSaverWorld || metadata.world_info || '',
            scope: metadata.characterSaverWorld ? 'Chat · charSaver' : 'Chat · native' };
    }
    const card = cards[id], books = settings.characterLorebooks || {};
    const key = 'avatar:' + card?.avatar;
    let book = '';
    if (card?.avatar) {
        if (Object.hasOwn(books, key)) book = books[key];
        else if (card.name && Object.hasOwn(books, card.name)
            && cards.filter(c => c?.name === card.name).length === 1) book = books[card.name];
    }
    return { book: book || '', scope: 'Character' };
}

const time = block => Date.parse(block.timestamp + 'Z');
const finiteTime = block => Number.isFinite(time(block));
const unique = values => [...new Set(values.filter(Boolean))];
export const carryableContentIssue = issue => Boolean(issue
    && issue.category === 'content-boundary' && issue.carryable === true
    && issue.summaryDisposition === 'carry-raw');
const makeIssue = (code, message, scope, extra = {}) => ({ code, message, scope, kind: 'evidence',
    ...classifyIssue(code), ...extra });
const evidenceProtection = (issue, scope = issue.scope) => ({
    code: issue.code, message: issue.message, scope, kind: 'evidence',
    category: issue.category ?? 'structure', carryable: issue.carryable === true,
    summaryDisposition: issue.summaryDisposition ?? 'block',
    sourceUid: issue.uid ?? null, sourceBlock: issue.blockId ?? null,
    blocksAssessment: true, blocksWrite: true,
});
const policyProtection = (code, message, uid, blocksAssessment = false) => ({
    code, message, scope: 'entry', kind: 'policy', sourceUid: uid, sourceBlock: null,
    category: code === 'incomplete-evidence' ? 'coverage' : 'policy', carryable: false,
    blocksAssessment, blocksWrite: true,
});
const normalizeBlock = (block, uid) => {
    const blockId = `${uid}:${block.blockIndex}`;
    return { ...block, uid, blockId,
        issues: block.issues.map(issue => ({ ...issue, uid, blockId })) };
};
const segmentsComplete = (segments, start, end) => {
    let cursor = start;
    for (const segment of segments) {
        if (segment.start !== cursor || segment.end !== segment.start + segment.raw.length) return false;
        cursor = segment.end;
    }
    return cursor === end;
};
const evidenceSource = row => ({
    uid: row.entry.uid, kind: row.summary ? 'summary' : 'update',
    coverageId: `${row.summary ? 'summary' : 'update'}:${row.entry.uid}`,
    content: row.rawContent, segments: row.rawSegments,
    blocks: row.blocks.map(block => ({
        blockId: block.blockId, content: block.content, segments: block.segments,
        issues: block.issues, complete: block.complete, unparsed: block.unparsed === true,
    })),
    issues: row.evidenceIssues, rawComplete: row.rawComplete,
});
const finalizeRow = row => {
    row.reasons = unique(row.protections.map(protection => protection.message));
    row.reason = row.reasons[0] || '';
    row.assessmentProblem = unique(row.protections.filter(protection => protection.blocksAssessment)
        .map(protection => protection.message)).join(' · ');
    row.evidenceComplete = !row.protections.some(protection => protection.blocksAssessment);
    row.parseComplete = row.blocks.every(block => block.complete)
        && !row.protections.some(protection => protection.kind === 'evidence');
};
const invalidateRow = (row, message) => {
    row.reason = message;
    row.reasons = [message];
    row.protections = [{ code: 'invalid-entry', message, scope: 'book', kind: 'evidence',
        ...classifyIssue('invalid-entry'), sourceUid: row.entry.uid, sourceBlock: null,
        blocksAssessment: true, blocksWrite: true }];
    row.assessmentProblem = message;
    row.evidenceComplete = false;
    row.parseComplete = false;
};

export function analyze(data, recent = 2) {
    const groups = new Map(), invalid = [];
    function group(name) {
        if (!groups.has(name)) groups.set(name, { name, profiles: [], rows: [], summaries: [], blocks: [],
            current: [], issues: [], assessmentInputs: [], summaryBlockers: [], carryableIssues: [],
            evidenceSources: [], rawEvidenceComplete: false });
        return groups.get(name);
    }
    for (const [id, entry] of Object.entries(data.entries)) {
        if (entry.disable) continue;
        const rawText = String(entry.content ?? ''), text = rawText.trim();
        const comment = String(entry.comment || '');
        const summary = /^Update (.+) Summary$/.exec(comment);
        const profile = /^<npc\s([^>]*)>([\s\S]+)<\/npc>$/.exec(text);
        if (profile && !summary && !/<\/?npc\b|<\/?npc_update\b/i.test(profile[2])) {
            const { name } = attrs(' ' + profile[1]);
            if (name && profile[2].trim()) group(name).profiles.push(entry);
            continue;
        }
        if (!summary && !/<\/?npc_update\b/i.test(text)
            && !/^Update (?:for |#\d+ for |.+ #\d+$)/.test(comment)) continue;
        const parsed = parseUpdateBlocks(rawText, { strict: Boolean(summary) });
        const blocks = parsed.blocks.map(block => normalizeBlock(block, entry.uid));
        const name = blocks[0]?.name;
        const evidenceIssues = parsed.issues.map(issue => ({ ...issue, uid: entry.uid,
            blockId: issue.blockIndex == null ? null : `${entry.uid}:${issue.blockIndex}` }));
        const rawComplete = segmentsComplete(parsed.segments, 0, rawText.length)
            && blocks.every(block => segmentsComplete(block.segments, block.start, block.end));
        const row = { entry, name, blocks, remainder: parsed.remainder, replacements: [], tokens: estimate(text),
            summary: Boolean(summary), protections: [], reasons: [], reason: '', assessmentProblem: '',
            evidenceComplete: true, parseComplete: true, rawContent: rawText,
            rawSegments: parsed.segments, evidenceIssues, rawComplete };
        const validUid = Number.isSafeInteger(entry.uid) && String(entry.uid) === id && entry.disable === false;
        const consistentName = blocks.length && blocks.every(block => block.name === name) ? name : null;
        const consistentIdentity = consistentName && !parsed.remainder.trim() ? consistentName : null;
        row.identityName = summary
            ? (blocks.length === 1 && consistentIdentity === summary[1] ? summary[1] : null)
            : consistentIdentity;
        if (summary) {
            if (blocks.length !== 1 || name !== summary[1] || blocks[0]?.issues.length
                || parsed.remainder.trim() || !validUid) {
                invalidateRow(row, 'Ambiguous summary identity or malformed entry');
                invalid.push(row);
                continue;
            }
            group(name).summaries.push(row);
            continue;
        }
        if (!name || blocks.some(block => block.name !== name) || parsed.remainder.trim() || !validUid) {
            invalidateRow(row, 'Ambiguous identity or malformed entry');
            invalid.push(row);
            continue;
        }
        const g = group(name);
        g.rows.push(row);
        g.blocks.push(...blocks);
    }
    const results = [...groups.values()].filter(g => g.rows.length || g.summaries.length);
    const resultNames = new Set(results.map(g => g.name));
    const unassignedInvalid = invalid.filter(row => !row.identityName || !resultNames.has(row.identityName));
    for (const g of results) {
        const assignedInvalid = invalid.filter(row => row.identityName === g.name);
        const relevantInvalid = [...assignedInvalid, ...unassignedInvalid];
        const invalidIssues = relevantInvalid.map(row => makeIssue('unresolved-identity',
            'Unresolved update identity in this book', assignedInvalid.includes(row) ? 'group' : 'book',
            { uid: row.entry.uid, blockId: null }));
        g.assessmentInputs = [...g.rows.map(row => row.entry), ...g.summaries.map(row => row.entry),
            ...relevantInvalid.map(row => row.entry)];
        g.blocks.sort((a, b) => {
            const left = time(a), right = time(b);
            return Number.isFinite(left) && Number.isFinite(right) ? right - left : 0;
        });
        const timedBlocks = g.blocks.filter(finiteTime);
        const times = new Map();
        for (const block of timedBlocks) {
            const timestamp = time(block);
            if (!times.has(timestamp)) times.set(timestamp, []);
            times.get(timestamp).push(block);
        }
        const tiedBlocks = [...times.values()].filter(blocks => blocks.length > 1).flat();
        const issues = [...g.blocks.flatMap(block => block.issues), ...invalidIssues];
        if (tiedBlocks.length) issues.push(makeIssue('conflicting-timestamps', 'Conflicting timestamps', 'group', {
            sourceUids: [...new Set(tiedBlocks.map(block => block.uid))],
            sourceBlocks: tiedBlocks.map(block => block.blockId),
        }));
        if (g.summaries.length > 1)
            issues.push(makeIssue('conflicting-summaries', 'Conflicting active summaries', 'group'));
        g.issues = issues;
        g.carryableIssues = issues.filter(carryableContentIssue);
        g.summaryBlockers = issues.filter(issue => !carryableContentIssue(issue));
        g.problem = unique(issues.map(issue => issue.message)).join(' · ');
        g.assessmentProblem = unique(issues.filter(issue => issue.scope !== 'block')
            .map(issue => issue.message)).join(' · ');
        const summaryTimes = g.summaries.map(summary => time(summary.blocks[0])).filter(Number.isFinite);
        const summaryTime = summaryTimes.length ? Math.max(...summaryTimes) : -Infinity;
        g.summaryTimestamp = g.summaries.length === 1 ? g.summaries[0].blocks[0].timestamp : '';
        const latest = new Map();
        for (const block of g.blocks) {
            if (!block.complete || !finiteTime(block)) continue;
            for (const [key, fact] of block.facts) if (!latest.has(key))
                latest.set(key, { ...fact, uid: block.uid, timestamp: block.timestamp });
        }
        g.current = [...latest.values()];
        g.currentComplete = g.blocks.every(block => block.complete && finiteTime(block));
        g.parseComplete = g.currentComplete && g.summaries.every(summary =>
            summary.blocks.every(block => block.complete && finiteTime(block)));
        g.evidenceSources = [...g.rows, ...g.summaries].map(evidenceSource);
        // This describes lossless raw coverage only; fatal issues are tracked separately.
        g.rawEvidenceComplete = relevantInvalid.length === 0
            && g.evidenceSources.every(source => source.rawComplete);
        const protectedIds = new Set(timedBlocks.slice(0, recent).map(block => block.uid));
        for (const row of g.rows) {
            const uid = row.entry.uid;
            const add = protection => {
                const key = JSON.stringify([protection.code, protection.message, protection.scope,
                    protection.sourceUid, protection.sourceBlock, protection.blocksAssessment]);
                if (!row.protections.some(existing => JSON.stringify([existing.code, existing.message,
                    existing.scope, existing.sourceUid, existing.sourceBlock, existing.blocksAssessment]) === key))
                    row.protections.push(protection);
            };
            for (const issue of issues.filter(issue => issue.scope !== 'block'))
                add(evidenceProtection(issue));
            if (protectedIds.has(uid)) add(policyProtection('recent-update', 'Recent update', uid));
            if (row.blocks.some(block => finiteTime(block) && time(block) <= summaryTime))
                add(policyProtection('summary-coverage', 'Summary coverage', uid));
            if (row.blocks.some(block => block.other)) add(policyProtection('other-attributes', 'Other attributes', uid));
            // Issue-bearing blocks are excluded from latest witnesses and cannot be candidates.
            // Only issues older than every block in this entry are independent; newer or own
            // issues retain dependency protection because they may change current evidence.
            for (const block of g.blocks) for (const issue of block.issues.filter(issue => issue.scope === 'block')) {
                const own = row.blocks.some(candidate => candidate.blockId === block.blockId);
                const dependent = own || row.blocks.some(candidate => !finiteTime(candidate) || !finiteTime(block)
                    || time(block) >= time(candidate));
                if (dependent) add(evidenceProtection(issue, own ? 'entry' : 'dependency'));
            }
            for (const block of row.blocks) {
                // Invalid blocks already retain their own fatal issue; do not cascade a
                // second generic coverage error from their untrusted partial facts.
                if (!block.complete || !finiteTime(block)) continue;
                for (const [key, fact] of block.facts) {
                    const to = latest.get(key);
                    if (!to) {
                        add(policyProtection('incomplete-evidence', 'Incomplete evidence', uid, true));
                        continue;
                    }
                    if (to.uid === uid || !finiteTime(to) || time(to) <= time(block))
                        add(policyProtection('current-information', 'Current information', uid));
                    else row.replacements.push({ from: { ...fact, timestamp: block.timestamp }, to });
                }
            }
            if (!row.replacements.length && !row.protections.length)
                add(policyProtection('no-replacement-evidence', 'No replacement evidence', uid));
            finalizeRow(row);
        }
        for (const row of g.rows) for (const protection of row.protections) {
            if (protection.code !== 'incomplete-evidence' || !protection.blocksAssessment) continue;
            if (!g.summaryBlockers.some(issue => issue.code === protection.code
                && issue.uid === protection.sourceUid && issue.blockId === protection.sourceBlock))
                g.summaryBlockers.push(makeIssue('incomplete-evidence', protection.message, 'group', {
                    uid: protection.sourceUid, blockId: protection.sourceBlock,
                }));
        }
        g.candidates = g.rows.filter(row => !row.reason);
    }
    return { groups: results, invalid };
}
