import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, parseUpdateBlocks } from '../analysis.js';
import { evidence, questions } from '../decision.js';
import { protectionReasons } from '../review.js';
import { validateSummaryContent } from '../summary.js';
import { assessmentMark, apply, createBatch, evaluate } from '../workflow.js';

const entry = (uid, content, extra = {}) => ({ uid, content, disable: false, key: ['synthetic'], comment: '', ...extra });
const block = (minute, body = '- Relationships=\n  - Marcus= trust=high', name = 'Synthetic') =>
    `<npc_update name="${name}" timestamp="2025-01-01T10:${String(minute).padStart(2, '0')}">\n${body}\n</npc_update>`;
const book = (...blocks) => ({ entries: Object.fromEntries([
    entry(0, '<npc name="Synthetic">Synthetic profile</npc>'),
    ...blocks.map((content, index) => entry(index + 1, content)),
].map(item => [item.uid, item])) });
const group = (data, name = 'Synthetic', recent = 0) => analyze(data, recent).groups.find(candidate => candidate.name === name);
const row = (g, uid) => g.rows.find(candidate => candidate.entry.uid === uid);

test('parser segments reconstruct input and blocks with offsets and CRLF', () => {
    const first = block(1).replaceAll('\n', '\r\n'), second = block(2).replaceAll('\n', '\r\n');
    const input = `prefix\r\n${first}\r\nbetween\r\n${second}\r\nsuffix`;
    const parsed = parseUpdateBlocks(input, { strict: false });
    assert.equal(parsed.segments.map(segment => segment.raw).join(''), input);
    assert.equal(parsed.blocks.length, 2);
    let cursor = 0;
    for (const segment of parsed.segments) {
        assert.equal(segment.start, cursor);
        assert.equal(segment.end, cursor + segment.raw.length);
        cursor = segment.end;
    }
    assert.equal(cursor, input.length);
    for (const block of parsed.blocks) {
        assert.equal(block.segments.map(segment => segment.raw).join(''), block.content);
        let blockCursor = block.start;
        for (const segment of block.segments) {
            assert.equal(segment.start, blockCursor);
            assert.equal(segment.end, blockCursor + segment.raw.length);
            blockCursor = segment.end;
        }
        assert.equal(blockCursor, block.end);
    }
});

test('parser preserves unmatched and nested input and collects multiple issues', () => {
    const unclosed = 'before\r\n<npc_update name="Synthetic" timestamp="2025-01-01T10:00">\r\n- Relationships=';
    const unmatched = parseUpdateBlocks(unclosed, { strict: false });
    assert.equal(unmatched.segments.map(segment => segment.raw).join(''), unclosed);
    assert.equal(unmatched.blocks.length, 0);
    assert.ok(unmatched.issues.some(issue => issue.code === 'unsupported-remainder'));
    const nested = block(1).replace('</npc_update>', '<npc>nested</npc></npc_update>');
    const parsed = parseUpdateBlocks(nested, { strict: false });
    assert.equal(parsed.segments.map(segment => segment.raw).join(''), nested);
    assert.ok(parsed.issues.length > 0);
    const multiple = parseUpdateBlocks(block(1, '- Relationships=\n  - Marcus= trust=low; broken\n  - broken row\nplain text'), { strict: false });
    assert.ok(multiple.blocks[0].issues.length >= 2);
    assert.ok(multiple.blocks[0].issues.some(issue => issue.code === 'ambiguous-property-boundary'));
    assert.ok(multiple.blocks[0].issues.some(issue => issue.code === 'malformed-relationship'));
    const issue = multiple.issues.find(issue => issue.code === 'malformed-relationship');
    assert.equal(multiple.segments[issue.segmentIndex].kind, 'block');
    assert.equal(multiple.segments[issue.segmentIndex].blockIndex, issue.blockIndex);
    assert.equal(issue.start, multiple.blocks[0].segments[issue.blockSegmentIndex].start);
    assert.equal(multiple.blocks[0].segments.map(segment => segment.raw).join(''), multiple.blocks[0].content);
});

test('tolerant reading accepts confirmed bullet and value variants without relaxing strict summaries', () => {
    const text = block(1, '* Relationships=\n  * Nick= background=shared text with spaces and foo=bar');
    const tolerant = parseUpdateBlocks(text, { strict: false });
    assert.equal(tolerant.blocks[0].issues.length, 0);
    assert.deepEqual([...tolerant.blocks[0].facts.values()], [{
        counterpart: 'Nick', property: 'background', value: 'shared text with spaces and foo=bar',
    }]);
    assert.ok(parseUpdateBlocks(text, { strict: true }).blocks[0].issues.length > 0);
    assert.throws(() => validateSummaryContent(text, { name: 'Synthetic', timestamp: '2025-01-01T10:01' }));
    const ambiguous = parseUpdateBlocks(block(1, '- Relationships=\n  - Marcus= background=foo; trust=bar baz'), { strict: false });
    assert.ok(ambiguous.blocks[0].issues.some(issue => issue.code === 'ambiguous-property-boundary'));
});

test('strict summaries reject prose after other sections and duplicate relationship sections', () => {
    const output = { name: 'Synthetic', timestamp: '2025-01-01T10:01' };
    const prose = block(1, '- Goals= preserve goal\nstandalone prose\n* Relationships=\n  * Marcus= trust=high');
    assert.throws(() => validateSummaryContent(prose, output), /Unsupported text/);
    const duplicate = block(1, '- Relationships=\n- Goals= preserve goal\n- Relationships=\n  - Marcus= trust=high');
    const parsed = parseUpdateBlocks(duplicate, { strict: true });
    assert.ok(parsed.blocks[0].issues.some(issue => issue.code === 'duplicate-relationship-section'));
    assert.throws(() => validateSummaryContent(duplicate, output), /Duplicate relationship section/);
});

test('older retained parser issues do not automatically protect independent newer candidates', () => {
    const data = book(
        block(1, '- Relationships=\n  - Marcus= trust=low; broken'),
        block(2, '- Relationships=\n  - Marcus= trust=medium'),
        block(3, '- Relationships=\n  - Marcus= trust=high'),
        block(4, '- Relationships=\n  - Marcus= trust=stable'),
    );
    const g = group(data);
    assert.match(g.problem, /Ambiguous property boundary/);
    assert.equal(g.assessmentProblem, '');
    assert.deepEqual(g.candidates.map(candidate => candidate.entry.uid), [2, 3]);
    const packet = evidence(g, row(g, 2), [2]);
    assert.ok(packet);
    assert.equal(packet.parseComplete, false);
    assert.ok(packet.issues.some(issue => issue.code === 'ambiguous-property-boundary'));
    assert.ok(packet.timeline.some(item => item.uid === 1 && item.content.includes('broken')));
    assert.equal(evidence(g, row(g, 1), [1]), null);
    assert.ok(protectionReasons(g, row(g, 1)).some(line => line.includes('UID 1') && line.includes('Unresolved evidence')));
});

test('protection reasons retain a fallback when structured lists are empty', () => {
    assert.deepEqual(protectionReasons({ profiles: [{}] }, {
        reason: 'Synthetic issue', reasons: [], protections: [],
    }), ['Synthetic issue']);
});

test('newer or own parser issues protect dependent entries and block assessment', () => {
    const data = book(
        block(1, '- Relationships=\n  - Marcus= trust=low'),
        block(2, '- Relationships=\n  - Marcus= trust=high'),
        block(3, '- Relationships=\n  - Marcus= trust=stable; broken'),
    );
    const g = group(data);
    assert.deepEqual(g.candidates, []);
    const dependent = row(g, 1);
    assert.ok(dependent.protections.some(protection => protection.scope === 'dependency' && protection.sourceUid === 3));
    assert.equal(evidence(g, dependent, [1]), null);
    assert.equal(evidence(g, row(g, 3), [3]), null);
});

test('protection applies to the whole entry when one appended block is unresolved', () => {
    const combined = block(1, '- Relationships=\n  - Marcus= trust=low') + '\n'
        + block(2, '- Relationships=\n  - Marcus= trust=medium; broken');
    const data = book(combined, block(3, '- Relationships=\n  - Marcus= trust=high'),
        block(4, '- Relationships=\n  - Marcus= trust=stable'));
    const g = group(data), first = row(g, 1);
    assert.equal(first.blocks.length, 2);
    assert.ok(first.reason);
    assert.ok(first.protections.some(protection => protection.sourceUid === 1 && protection.scope === 'entry'));
    assert.ok(!g.candidates.includes(first));
});

test('identified invalid entries are scoped while missing identity remains book-wide', () => {
    const data = book(block(1), block(2), block(1, '- Relationships=\n  - Marcus= trust=high', 'Other'),
        block(2, '- Relationships=\n  - Marcus= trust=stable', 'Other'));
    data.entries[0] = entry(0, '<npc name="Other">Other profile</npc>');
    data.entries[9] = entry(9, block(1), { uid: 99 });
    let scan = analyze(data, 0);
    assert.match(scan.groups.find(g => g.name === 'Synthetic').problem, /Unresolved update identity/);
    assert.equal(scan.groups.find(g => g.name === 'Other').problem, '');
    data.entries[10] = entry(10, '<npc_update timestamp="2025-01-01T10:00">\n- Relationships=\n</npc_update>');
    scan = analyze(data, 0);
    assert.ok(scan.groups.every(g => /Unresolved update identity/.test(g.problem)));
});

test('invalid timestamps and selected replacement witnesses cannot produce evidence', () => {
    const invalid = book(block(1), block(2).replace('10:02', '25:02'), block(3));
    const g = group(invalid);
    assert.equal(g.currentComplete, false);
    assert.match(g.assessmentProblem, /Invalid timestamp/);
    assert.equal(evidence(g, row(g, 1), [1]), null);
    const valid = group(book(block(1, '- Relationships=\n  - Marcus= trust=low'),
        block(2, '- Relationships=\n  - Marcus= trust=high'),
        block(3, '- Relationships=\n  - Marcus= trust=stable')));
    const candidate = row(valid, 1), witness = candidate.replacements[0].to.uid;
    assert.equal(evidence(valid, candidate, [1, witness]), null);
});

test('assessment marks include scoped invalid dependencies but not unrelated NPC edits', async () => {
    const data = book(block(1), block(2), block(1, '- Relationships=\n  - Marcus= trust=high', 'Other'),
        block(2, '- Relationships=\n  - Marcus= trust=stable', 'Other'));
    data.entries[0] = entry(0, '<npc name="Other">Other profile</npc>');
    data.entries[9] = entry(9, block(1), { uid: 99 });
    const first = analyze(data, 0), synthetic = first.groups.find(g => g.name === 'Synthetic'),
        other = first.groups.find(g => g.name === 'Other');
    const syntheticMark = (await assessmentMark(synthetic)).mark, otherMark = (await assessmentMark(other)).mark;
    data.entries[9].comment = 'changed';
    const second = analyze(data, 0);
    assert.notEqual((await assessmentMark(second.groups.find(g => g.name === 'Synthetic'))).mark, syntheticMark);
    assert.equal((await assessmentMark(second.groups.find(g => g.name === 'Other'))).mark, otherMark);
});

test('duplicate issues on one line are not collapsed', () => {
    const parsed = parseUpdateBlocks(block(1, '- Relationships=\n  - Marcus= trust=low; trust=medium; trust=high'), { strict: false });
    assert.equal(parsed.blocks[0].issues.filter(issue => issue.code === 'duplicate-property').length, 2);
});

test('mixed summary identities retain book-wide protection', () => {
    const data = book(block(1), block(2), block(1, '- Relationships=\n  - Marcus= trust=high', 'Other'),
        block(2, '- Relationships=\n  - Marcus= trust=stable', 'Other'));
    data.entries[0] = entry(0, '<npc name="Other">Other profile</npc>');
    data.entries[9] = entry(9, block(1, '- Relationships=\n  - Marcus= trust=high', 'Synthetic') + '\n'
        + block(2, '- Relationships=\n  - Marcus= trust=stable', 'Other'), {
        comment: 'Update Synthetic Summary',
    });
    const scan = analyze(data, 0);
    assert.equal(scan.invalid.length, 1);
    assert.ok(scan.groups.every(g => /Unresolved update identity/.test(g.problem)));
    assert.ok(scan.groups.every(g => g.assessmentInputs.some(entry => entry.uid === 9)));
});

test('all UID fingerprints are checked before any write or journal I/O', async () => {
    const data = book(
        block(1, '- Relationships=\n  - Marcus= trust=low'),
        block(2, '- Relationships=\n  - Marcus= trust=medium'),
        block(3, '- Relationships=\n  - Marcus= trust=high'),
        block(4, '- Relationships=\n  - Marcus= trust=stable'),
    );
    const g = group(data), rows = g.candidates;
    const config = { endpoint: 'https://test.invalid/api', key: 'dummy', model: 'synthetic', timeout: 1 };
    const request = async () => ({
        ok: true,
        json: async () => ({
            answers: Object.fromEntries(Object.keys(questions).map(key =>
                [key, { type: 'noul', noul: key === 'fullySuperseded' ? 1 : 0 }])),
        }),
    });
    await evaluate(g, rows, config, null, () => {}, () => {}, request);
    const batch = await createBatch({ book: 'Synthetic' }, rows);
    batch.items[1].fingerprint = '0'.repeat(64);
    let persists = 0, fields = 0;
    const io = { persist() { persists++; }, guard() {}, async check() { throw Error('unexpected I/O'); },
        beforeDispatch() {}, async field() { fields++; }, async verify() {} };
    await assert.rejects(apply({ batch, items: batch.items, rows, data, recent: 0, io }), /preflight/);
    assert.equal(persists, 0);
    assert.equal(fields, 0);
    assert.equal(batch.status, 'pending');
});
