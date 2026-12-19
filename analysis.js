// Treat XML-like tracker text as data. Never load it into the browser DOM.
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

function attrs(raw) {
    const fields = Object.create(null);
    while (raw.trim()) {
        const match = /^\s+([\w-]+)\s*=\s*(?:"([^"<>]*)"|'([^'<>]*)')/.exec(raw);
        if (!match || Object.hasOwn(fields, match[1])) return {};
        fields[match[1]] = match[2] ?? match[3];
        raw = raw.slice(match[0].length);
    }
    return fields;
}
function validTime(t) {
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/.test(t)) return false;
    const date = new Date(t + 'Z');
    return Number.isFinite(+date) && date.toISOString().startsWith(t + (t.length === 16 ? ':' : '.'));
}
function parseBlock(header, body) {
    const { name, timestamp, ...extra } = attrs(header);
    const facts = new Map();
    const block = { name, timestamp, facts, other: false };
    if (!name?.trim() || name !== name.trim()) block.error = 'Ambiguous identity';
    else if (!validTime(timestamp)) block.error = 'Invalid timestamp';
    else if (Object.keys(extra).length || !body.trim() || /<\/?[a-z]/i.test(body)) block.error = 'Unsupported block';
    let relationships = false;
    for (const line of body.trimEnd().split(/\r?\n/)) {
        if (!line.trim()) continue;
        if (/^- Relationships=\s*$/.test(line)) {
            if (facts.size || relationships) block.error = 'Duplicate relationship section';
            relationships = true;
        } else if (/^- [^=]+=/.test(line)) {
            block.other = true;
            relationships = false;
        } else if (relationships) {
            const row = /^\s+- ([^=;]+)=(.+)$/.exec(line);
            if (!row || !row[1].trim()) { block.error = 'Malformed relationship'; continue; }
            for (const part of row[2].split(';')) {
                const pair = /^([\w-]+)\s*=\s*([^=]+)$/.exec(part.trim());
                if (!pair?.[2].trim()) { block.error = 'Malformed property'; continue; }
                const counterpart = row[1].trim(), property = pair[1];
                const key = JSON.stringify([counterpart, property]);
                if (facts.has(key)) block.error = 'Duplicate property';
                facts.set(key, { counterpart, property, value: pair[2].trim() });
            }
        } else if (!block.other) block.error = 'Unsupported text';
    }
    if (!facts.size && !block.other) block.error ||= 'Empty relationship';
    return block;
}

export function parseUpdateBlocks(text) {
    const blocks = [];
    const remainder = String(text).replace(/<npc_update(\s[^>]*)>([\s\S]*?)<\/npc_update>/g,
        (content, header, body) => {
            blocks.push({ ...parseBlock(header, body), content });
            return '';
        });
    return { blocks, remainder };
}

export function analyze(data, recent = 2) {
    const groups = new Map(), invalid = [];
    function group(name) {
        if (!groups.has(name)) groups.set(name, { name, profiles: [], rows: [], summaries: [], blocks: [], current: [] });
        return groups.get(name);
    }
    for (const [id, entry] of Object.entries(data.entries)) {
        if (entry.disable) continue;
        const text = String(entry.content ?? '').trim();
        const comment = String(entry.comment || '');
        const summary = /^Update (.+) Summary$/.exec(comment);
        const profile = /^<npc\s([^>]*)>([\s\S]+)<\/npc>$/.exec(text);
        if (profile && !summary && !/<\/?npc\b|<\/?npc_update\b/i.test(profile[2])) {
            const { name } = attrs(' ' + profile[1]);
            if (name && profile[2].trim()) group(name).profiles.push(entry);
            continue;
        }
        if (!summary && !/<\/?npc_update\b/i.test(text) && !/^Update (?:for |#\d+ for |.+ #\d+$)/.test(comment)) continue;
        const { blocks, remainder } = parseUpdateBlocks(text);
        const name = blocks[0]?.name;
        const row = { entry, name, blocks, replacements: [], tokens: estimate(text), summary: Boolean(summary) };
        const validUid = Number.isSafeInteger(entry.uid) && String(entry.uid) === id && entry.disable === false;
        if (summary) {
            if (blocks.length !== 1 || name !== summary[1] || blocks[0]?.error || remainder.trim() || !validUid) {
                row.reason = 'Ambiguous summary identity or malformed entry';
                invalid.push(row);
                continue;
            }
            group(name).summaries.push(row);
            continue;
        }
        if (!name || blocks.some(b => b.name !== name) || remainder.trim() || !validUid) {
            row.reason = 'Ambiguous identity or malformed entry';
            invalid.push(row);
            continue;
        }
        const g = group(name);
        g.rows.push(row);
        g.blocks.push(...blocks.map(b => ({ ...b, uid: entry.uid })));
    }
    const results = [...groups.values()].filter(g => g.rows.length || g.summaries.length);
    for (const g of results) {
        const latest = new Map();
        const time = b => Date.parse(b.timestamp + 'Z');
        g.blocks.sort((a,b) => time(b) - time(a));
        const tied = g.blocks.some((b,i) => i && time(b) === time(g.blocks[i-1]));
        const problems = new Set(g.blocks.map(b => b.error).filter(Boolean));
        if (invalid.length) problems.add('Unresolved update identity in this book');
        if (tied) problems.add('Conflicting timestamps');
        if (g.summaries.length > 1) problems.add('Conflicting active summaries');
        const summaryTimes = g.summaries.map(s => time(s.blocks[0]));
        const summaryTime = summaryTimes.length ? Math.max(...summaryTimes) : -Infinity;
        g.summaryTimestamp = g.summaries.length === 1 ? g.summaries[0].blocks[0].timestamp : '';
        g.problem = [...problems].join(' · ');
        const protectedIds = new Set(g.blocks.slice(0, recent).map(b => b.uid));
        for (const b of g.blocks) for (const [key, fact] of b.facts) {
            if (!latest.has(key)) latest.set(key, { ...fact, uid: b.uid, timestamp: b.timestamp });
        }
        g.current = [...latest.values()];
        for (const r of g.rows) {
            const uid = r.entry.uid;
            const reasons = new Set(problems);
            if (protectedIds.has(uid)) reasons.add('Recent update');
            if (r.blocks.some(b => time(b) <= summaryTime)) reasons.add('Summary coverage');
            if (r.blocks.some(b => b.other)) reasons.add('Other attributes');
            for (const b of r.blocks) for (const [key, fact] of b.facts) {
                const to = latest.get(key);
                if (to.uid === uid || time(to) <= time(b)) reasons.add('Current information');
                else r.replacements.push({ from: { ...fact, timestamp: b.timestamp }, to });
            }
            if (!r.replacements.length && !reasons.size) reasons.add('No replacement evidence');
            r.reasons = [...reasons];
            r.reason = r.reasons[0] || '';
        }
        g.candidates = g.rows.filter(r => !r.reason);
    }
    return { groups: results, invalid };
}
