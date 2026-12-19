export const PARSER_VERSION = 2;

const closingTag = '</npc_update>';

export function attrs(raw) {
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

function parseBlock(header, body, content, start, strict, blockIndex) {
    const { name, timestamp, ...extra } = attrs(header);
    const block = { name, timestamp, facts: new Map(), other: false, issues: [], segments: [],
        complete: true, content, body, start, end: start + content.length, blockIndex, strict };
    const bodyStart = content.indexOf('>') + 1;
    const bodyEnd = content.length - closingTag.length;
    const addSegment = (kind, raw, offset, extra = {}) => {
        const index = block.segments.length;
        block.segments.push({ kind, raw, start: offset, end: offset + raw.length, ...extra });
        return index;
    };
    const addIssue = (code, message, scope, segmentIndex, extra = {}) => {
        const segment = block.segments[segmentIndex];
        block.issues.push({ code, message, scope, blockIndex, segmentIndex,
            start: segment?.start ?? start, end: segment?.end ?? start + content.length, ...extra });
        block.complete = false;
    };
    const setKind = (segmentIndex, kind, extra = {}) => {
        Object.assign(block.segments[segmentIndex], { kind }, extra);
    };
    const addFact = (counterpart, property, value, segmentIndex) => {
        const key = JSON.stringify([counterpart, property]);
        if (block.facts.has(key)) addIssue('duplicate-property', 'Duplicate property', 'block', segmentIndex);
        block.facts.set(key, { counterpart, property, value });
    };

    addSegment('open', content.slice(0, bodyStart), start);
    if (!name?.trim() || name !== name.trim())
        addIssue('ambiguous-identity', 'Ambiguous identity', 'group', 0);
    else if (!validTime(timestamp))
        addIssue('invalid-timestamp', 'Invalid timestamp', 'group', 0);
    else if (Object.keys(extra).length || !body.trim() || /<\/?[a-z]/i.test(body))
        addIssue('unsupported-block', 'Unsupported block', 'group', 0);

    let relationships = false, sectionIndent = 0, currentRow = null, seenRelationships = false;
    const processStrictLine = (line, segmentIndex) => {
        if (!line.trim()) { setKind(segmentIndex, 'blank'); return; }
        if (/^- Relationships=\s*$/.test(line)) {
            setKind(segmentIndex, 'section');
            if (seenRelationships || block.facts.size)
                addIssue('duplicate-relationship-section', 'Duplicate relationship section', 'block', segmentIndex);
            seenRelationships = true;
            relationships = true;
        } else if (/^- [^=]+=/.test(line)) {
            setKind(segmentIndex, 'other');
            block.other = true;
            relationships = false;
        } else if (relationships) {
            const row = /^\s+- ([^=;]+)=(.+)$/.exec(line);
            if (!row || !row[1].trim()) {
                addIssue('malformed-relationship', 'Malformed relationship', 'block', segmentIndex);
                setKind(segmentIndex, 'raw');
                return;
            }
            setKind(segmentIndex, 'relationship', { counterpart: row[1].trim() });
            for (const part of row[2].split(';')) {
                const pair = /^([\w-]+)\s*=\s*([^=]+)$/.exec(part.trim());
                if (!pair?.[2].trim()) {
                    addIssue('malformed-property', 'Malformed property', 'block', segmentIndex);
                    continue;
                }
                addFact(row[1].trim(), pair[1], pair[2].trim(), segmentIndex);
            }
        } else {
            setKind(segmentIndex, 'raw');
            addIssue('unsupported-text', 'Unsupported text', 'block', segmentIndex);
        }
    };

    const propertyParts = text => {
        const parts = [];
        let start = 0, ambiguous = false;
        for (let index = 0; index < text.length; index++) {
            if (text[index] !== ';' || !/^\s*[\w-]+\s*=/.test(text.slice(index + 1))) {
                if (text[index] === ';') ambiguous = true;
                continue;
            }
            parts.push({ text: text.slice(start, index), boundary: start !== 0 });
            start = index + 1;
        }
        parts.push({ text: text.slice(start), boundary: start !== 0 });
        const multiple = parts.length > 1;
        for (const part of parts) {
            const equals = part.text.indexOf('=');
            const value = equals < 0 ? '' : part.text.slice(equals + 1).trim();
            part.ambiguousBoundary = multiple && /\s/.test(value);
        }
        return { parts, ambiguous: ambiguous || parts.some(part => part.ambiguousBoundary) };
    };

    const processTolerantLine = (line, segmentIndex) => {
        if (!line.trim()) { setKind(segmentIndex, 'blank'); return; }
        const indent = /^[ \t]*/.exec(line)[0].length;
        if (/^\s*[-*]\s+Relationships=\s*$/.test(line)) {
            setKind(segmentIndex, 'section');
            if (seenRelationships || block.facts.size)
                addIssue('duplicate-relationship-section', 'Duplicate relationship section', 'block', segmentIndex);
            seenRelationships = true;
            relationships = true;
            sectionIndent = indent;
            currentRow = null;
            return;
        }
        if (/^\s*[-*]\s+[^=]+=/.test(line) && (!relationships || indent <= sectionIndent)) {
            setKind(segmentIndex, 'other');
            block.other = true;
            relationships = false;
            currentRow = null;
            return;
        }
        if (relationships && !/^\s*[-*]\s+/.test(line)) {
            addIssue(currentRow && indent > currentRow.indent ? 'ambiguous-multiline' : 'malformed-relationship',
                currentRow && indent > currentRow.indent ? 'Ambiguous multiline value' : 'Malformed relationship',
                'block', segmentIndex);
            setKind(segmentIndex, 'raw');
            currentRow = null;
            return;
        }
        if (relationships) {
            const row = /^\s*[-*]\s+([^=;]+?)\s*=\s*([\s\S]+)$/.exec(line);
            if (!row || !row[1].trim() || !row[2].trim()) {
                addIssue('malformed-relationship', 'Malformed relationship', 'block', segmentIndex);
                setKind(segmentIndex, 'raw');
                currentRow = null;
                return;
            }
            const counterpart = row[1].trim();
            setKind(segmentIndex, 'relationship', { counterpart });
            currentRow = { indent };
            const { parts, ambiguous } = propertyParts(row[2]);
            if (ambiguous || parts.some(part => part.ambiguousBoundary))
                addIssue('ambiguous-property-boundary', 'Ambiguous property boundary', 'block', segmentIndex);
            for (const part of parts) {
                const text = part.text.trim(), equals = text.indexOf('=');
                const property = equals < 0 ? '' : text.slice(0, equals).trim();
                const value = equals < 0 ? '' : text.slice(equals + 1).trim();
                if (!property || !/^[\w-]+$/.test(property) || !value) {
                    addIssue('malformed-property', 'Malformed property', 'block', segmentIndex);
                    continue;
                }
                addFact(counterpart, property, value, segmentIndex);
            }
            return;
        }
        if (currentRow && indent > currentRow.indent) {
            addIssue('ambiguous-multiline', 'Ambiguous multiline value', 'block', segmentIndex);
            setKind(segmentIndex, 'raw');
            return;
        }
        setKind(segmentIndex, block.other ? 'other' : 'raw');
        if (!block.other) addIssue('unsupported-text', 'Unsupported text', 'block', segmentIndex);
    };

    let cursor = bodyStart;
    while (cursor < bodyEnd) {
        const newline = content.indexOf('\n', cursor);
        const end = newline < 0 || newline >= bodyEnd ? bodyEnd : newline + 1;
        const raw = content.slice(cursor, end);
        const line = (raw.endsWith('\n') ? raw.slice(0, -1) : raw).replace(/\r$/, '');
        const segmentIndex = addSegment('line', raw, start + cursor, { line });
        if (strict) processStrictLine(line, segmentIndex);
        else processTolerantLine(line, segmentIndex);
        cursor = end;
    }
    addSegment('close', closingTag, start + bodyEnd);
    if (!block.facts.size && !block.other && !block.issues.length)
        addIssue('empty-relationship', 'Empty relationship', 'block', block.segments.length - 1);
    if (block.issues.length) block.error = block.issues.map(issue => issue.message).join(' · ');
    return block;
}

export function parseUpdateBlocks(text, { strict = true } = {}) {
    const input = String(text), blocks = [], segments = [], issues = [];
    const pattern = /<npc_update(\s[^>]*)>([\s\S]*?)<\/npc_update>/g;
    let cursor = 0, match, blockIndex = 0;
    const addRemainder = (raw, start) => {
        const segmentIndex = segments.length;
        segments.push({ kind: 'raw', raw, start, end: start + raw.length });
        if (raw.trim()) issues.push({ code: 'unsupported-remainder',
            message: 'Unsupported text outside update block', scope: 'book', segmentIndex,
            blockSegmentIndex: null, start, end: start + raw.length, blockIndex: null });
    };
    while ((match = pattern.exec(input))) {
        if (match.index > cursor) addRemainder(input.slice(cursor, match.index), cursor);
        const content = match[0], start = match.index;
        const block = parseBlock(match[1], match[2], content, start, strict, blockIndex);
        const segmentIndex = segments.length;
        segments.push({ kind: 'block', raw: content, start, end: start + content.length, blockIndex });
        blocks.push(block);
        issues.push(...block.issues.map(issue => ({ ...issue,
            blockSegmentIndex: issue.segmentIndex, segmentIndex })));
        cursor = start + content.length;
        blockIndex++;
    }
    if (cursor < input.length) addRemainder(input.slice(cursor), cursor);
    return { blocks, segments, issues,
        remainder: segments.filter(segment => segment.kind === 'raw').map(segment => segment.raw).join('') };
}
