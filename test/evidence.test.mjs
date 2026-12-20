import test from 'node:test';
import assert from 'node:assert/strict';
import { ANALYSIS_VERSION, analyze, parseUpdateBlocks } from '../analysis.js';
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
    assert.ok(!multiple.blocks[0].issues.some(issue => issue.code === 'ambiguous-property-boundary'));
    assert.ok(multiple.blocks[0].issues.some(issue => issue.code === 'malformed-relationship'));
    assert.equal([...multiple.blocks[0].facts.values()].find(fact => fact.property === 'trust').value, 'low; broken');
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
    const clear = parseUpdateBlocks(block(1, '- Relationships=\n  - Marcus= background=foo; trust=bar baz'), { strict: false });
    assert.equal(clear.blocks[0].issues.length, 0);
    assert.deepEqual([...clear.blocks[0].facts.values()], [
        { counterpart: 'Marcus', property: 'background', value: 'foo' },
        { counterpart: 'Marcus', property: 'trust', value: 'bar baz' },
    ]);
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

test('older retained fatal parser issues do not automatically protect independent newer candidates', () => {
    const data = book(
        block(1, '- Relationships=\n  - broken row'),
        block(2, '- Relationships=\n  - Marcus= trust=medium'),
        block(3, '- Relationships=\n  - Marcus= trust=high'),
        block(4, '- Relationships=\n  - Marcus= trust=stable'),
    );
    const g = group(data);
    assert.match(g.problem, /Malformed relationship/);
    assert.equal(g.assessmentProblem, '');
    assert.deepEqual(g.candidates.map(candidate => candidate.entry.uid), [2, 3]);
    const packet = evidence(g, row(g, 2), [2]);
    assert.ok(packet);
    assert.equal(packet.parseComplete, false);
    assert.ok(packet.issues.some(issue => issue.code === 'malformed-relationship'));
    assert.ok(packet.timeline.some(item => item.uid === 1 && item.content.includes('broken row')));
    assert.equal(evidence(g, row(g, 1), [1]), null);
    assert.ok(protectionReasons(g, row(g, 1)).some(line => line.includes('UID 1') && line.includes('Unresolved evidence')));
});

test('protection reasons retain a fallback when structured lists are empty', () => {
    assert.deepEqual(protectionReasons({}, {
        reason: 'Synthetic issue', reasons: [], protections: [],
    }), ['Synthetic issue']);
});

test('only update entries contribute scan, assessment and cache evidence', async () => {
    const data = book(
        block(1, '- Relationships=\n  - Marcus= trust=low'),
        block(2, '- Relationships=\n  - Marcus= trust=high'),
    );
    data.entries[0] = entry(0, '<npc name="Synthetic">CAST_PROFILE_MUST_NOT_LEAK</npc>', { comment: 'Cast' });
    data.entries[8] = entry(8, '<npc name="Synthetic">SECOND_CAST_MUST_NOT_LEAK</npc>', { comment: 'Cast' });
    data.entries[9] = entry(9, 'UNRELATED_CAST_MUST_NOT_LEAK', { comment: 'Cast' });
    data.entries[10] = entry(10, '<npc name="Synthetic">SUMMARY_CAST_MUST_NOT_LEAK</npc>',
        { comment: 'Update Synthetic Summary' });
    data.entries[11] = entry(11,
        '<npc name="Synthetic">CLOSING_CAST_MUST_NOT_LEAK</npc_update></npc>', { comment: 'Cast' });
    data.entries[12] = entry(12, 'LEGACY_COMMENT_MUST_NOT_LEAK', { comment: 'Update for Synthetic' });
    data.entries[13] = entry(13, '<npc>NO_ATTR_CAST_MUST_NOT_LEAK</npc>',
        { comment: 'Update Synthetic Summary' });
    data.entries[14] = entry(14, '<npc name="Synthetic"></npc>',
        { comment: 'Update Synthetic Summary' });
    data.entries[15] = entry(15,
        '<npc name="Synthetic">OUTER<npc name="Inner">NESTED_NPC_MUST_NOT_LEAK</npc></npc>',
        { comment: 'Update Synthetic Summary' });
    const scan = analyze(data, 0), g = group(data);
    assert.equal(scan.invalid.length, 0);
    assert.equal(g.problem, '');
    assert.equal(Object.hasOwn(g, 'profiles'), false);
    assert.deepEqual(g.assessmentInputs.map(item => item.uid).sort(), [1, 2]);
    const packet = evidence(g, row(g, 1), [1]);
    assert.ok(packet);
    assert.equal(Object.hasOwn(packet, 'profile'), false);
    assert.doesNotMatch(JSON.stringify(packet), /MUST_NOT_LEAK/);
    const mark = (await assessmentMark(g)).mark;
    data.entries[0].content = '<npc name="Synthetic">CHANGED_CAST_MUST_NOT_LEAK</npc>';
    data.entries[8].comment = 'Changed Cast';
    data.entries[9].content = 'CHANGED_UNRELATED_MUST_NOT_LEAK';
    data.entries[10].content = '<npc name="Synthetic">CHANGED_NESTED_MUST_NOT_LEAK</npc>';
    data.entries[11].comment = 'Update for Synthetic';
    data.entries[12].comment = 'Update #12 for Synthetic';
    const changed = group(data);
    assert.equal((await assessmentMark(changed)).mark, mark);
});

test('genuine update envelopes in malformed or mixed entries remain fatal', () => {
    for (const content of [
        '<npc_update>\n- Relationships=\n</npc_update>',
        block(1).replace('<npc_update ', '<NPC_UPDATE '),
        '<npc name="Synthetic">NESTED_UPDATE' + block(3) + '</npc>',
        '<npc>NO_ATTR_NESTED_UPDATE' + block(3) + '</npc>',
        '<npc name="A">A</npc>\n' + block(3) + '\n<npc name="B">B</npc>',
        '<npc><!-- <npc> --></npc>\n' + block(3) + '\n<npc><!-- </npc> -->B</npc>',
        '<npc><![CDATA[</npc>]]></npc>\n' + block(3),
    ]) {
        const data = book(block(1), block(2));
        data.entries[9] = entry(9, content, { comment: 'Cast' });
        const scan = analyze(data, 0);
        assert.equal(scan.invalid.length, 1);
        assert.equal(scan.invalid[0].entry.uid, 9);
        assert.match(group(data).problem, /Unresolved update identity/);
    }
});

test('newer or own parser issues protect dependent entries and block assessment', () => {
    const data = book(
        block(1, '- Relationships=\n  - Marcus= trust=low'),
        block(2, '- Relationships=\n  - Marcus= trust=high'),
        block(3, '- Relationships=\n  - Marcus= trust=stable\n    continued text'),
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
        + block(2, '- Relationships=\n  - Marcus= trust=medium\n    continued text');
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

test('tolerant clear delimiters parse properties and literal semicolons stay in values', () => {
    const clearText = block(1, '- Relationships=\n  - Nick= background=shared text; trust=high');
    const clear = parseUpdateBlocks(clearText, { strict: false });
    assert.equal(clear.blocks[0].issues.length, 0);
    assert.equal(clear.blocks[0].complete, true);
    assert.notEqual(clear.blocks[0].unparsed, true);
    assert.deepEqual([...clear.blocks[0].facts.values()], [
        { counterpart: 'Nick', property: 'background', value: 'shared text' },
        { counterpart: 'Nick', property: 'trust', value: 'high' },
    ]);
    assert.equal(clear.blocks[0].segments.map(segment => segment.raw).join(''), clearText);
    const literalText = block(2, '- Relationships=\n  - Nick= note=foo;bar; trust=high');
    const literal = parseUpdateBlocks(literalText, { strict: false });
    assert.equal(literal.blocks[0].issues.length, 0);
    assert.deepEqual([...literal.blocks[0].facts.values()], [
        { counterpart: 'Nick', property: 'note', value: 'foo;bar' },
        { counterpart: 'Nick', property: 'trust', value: 'high' },
    ]);
    assert.equal(literal.blocks[0].segments.map(segment => segment.raw).join(''), literalText);
    const literalOnly = parseUpdateBlocks(block(3, '- Relationships=\n  - Nick= note=foo;bar'), { strict: false });
    assert.deepEqual([...literalOnly.blocks[0].facts.values()], [
        { counterpart: 'Nick', property: 'note', value: 'foo;bar' },
    ]);
    const g = group(book(clearText));
    assert.equal(g.problem, '');
    assert.deepEqual(g.carryableIssues, []);
    assert.deepEqual(g.summaryBlockers, []);
    assert.equal(g.currentComplete, true);
    assert.deepEqual(g.current.map(fact => [fact.counterpart, fact.property, fact.value, fact.uid]), [
        ['Nick', 'background', 'shared text', 1],
        ['Nick', 'trust', 'high', 1],
    ]);
});

test('literal semicolon input does not relax strict summary output', () => {
    const text = block(1, '- Relationships=\n  - Nick= note=foo;bar');
    const tolerant = parseUpdateBlocks(text, { strict: false });
    assert.equal(tolerant.blocks[0].issues.length, 0);
    assert.deepEqual([...tolerant.blocks[0].facts.values()], [
        { counterpart: 'Nick', property: 'note', value: 'foo;bar' },
    ]);
    const strict = parseUpdateBlocks(text, { strict: true });
    assert.ok(strict.blocks[0].issues.some(issue => issue.code === 'malformed-property'));
    assert.throws(() => validateSummaryContent(text, { name: 'Synthetic', timestamp: '2025-01-01T10:01' }),
        /Malformed property/);
    const clearText = block(2, '- Relationships=\n  - Nick= background=shared text; trust=high');
    const strictClear = parseUpdateBlocks(clearText, { strict: true });
    assert.equal(strictClear.blocks[0].issues.length, 0);
    assert.deepEqual([...strictClear.blocks[0].facts.values()], [
        { counterpart: 'Nick', property: 'background', value: 'shared text' },
        { counterpart: 'Nick', property: 'trust', value: 'high' },
    ]);
});

test('malformed properties after clear delimiters remain fatal', () => {
    const text = block(1, '- Relationships=\n  - Nick= note=foo; trust=');
    const parsed = parseUpdateBlocks(text, { strict: false });
    const issue = parsed.blocks[0].issues.find(candidate => candidate.code === 'malformed-property');
    assert.equal(issue.category, 'structure');
    assert.equal(issue.carryable, false);
    assert.equal(parsed.blocks[0].complete, false);
    assert.notEqual(parsed.blocks[0].unparsed, true);
    assert.equal(parsed.blocks[0].segments.map(segment => segment.raw).join(''), text);
    const g = group(book(text));
    assert.ok(g.summaryBlockers.some(candidate => candidate.code === 'malformed-property'));
    assert.equal(g.carryableIssues.length, 0);
    assert.equal(g.currentComplete, false);
    assert.equal(g.current.length, 0);
    assert.equal(g.rawEvidenceComplete, true);
    assert.equal(evidence(g, row(g, 1), [1]), null);
});

test('residual carry-raw issues quarantine the whole block and preserve raw evidence', () => {
    const text = block(1, '- Relationships=\n  - Nick= background=shared text; trust=high\n    continued text\n  - Alex= role=partner');
    const parsed = parseUpdateBlocks(text, { strict: false });
    const issue = parsed.blocks[0].issues.find(candidate => candidate.code === 'ambiguous-multiline');
    assert.equal(issue.category, 'content-boundary');
    assert.equal(issue.carryable, true);
    assert.equal(issue.summaryDisposition, 'carry-raw');
    assert.equal(parsed.blocks[0].facts.size, 0);
    assert.equal(parsed.blocks[0].unparsed, true);
    assert.equal(parsed.blocks[0].complete, false);
    assert.equal(parsed.blocks[0].segments.map(segment => segment.raw).join(''), text);
    const g = group(book(text, block(2, '- Relationships=\n  - Marcus= trust=low')));
    assert.match(g.problem, /Ambiguous multiline value/);
    assert.deepEqual(g.summaryBlockers, []);
    assert.deepEqual(g.carryableIssues.map(candidate => candidate.code), ['ambiguous-multiline']);
    assert.equal(g.rawEvidenceComplete, true);
    const raw = g.evidenceSources.find(source => source.uid === 1);
    assert.equal(raw.coverageId, 'update:1');
    assert.equal(raw.content, text);
    assert.equal(raw.segments.map(segment => segment.raw).join(''), text);
    assert.equal(raw.blocks[0].segments.map(segment => segment.raw).join(''), text);
    assert.equal(raw.blocks[0].unparsed, true);
    assert.ok(raw.issues.some(candidate => candidate.code === issue.code
        && candidate.uid === 1 && candidate.blockId === '1:0'));
    assert.ok(g.current.every(fact => fact.uid !== 1));
    assert.ok(g.current.some(fact => fact.uid === 2 && fact.property === 'trust' && fact.value === 'low'));
    assert.ok(row(g, 1).protections.some(protection => protection.code === issue.code
        && protection.blocksAssessment && protection.blocksWrite));
});

test('identity failures remain fatal and invalidate raw coverage', () => {
    const data = book(block(1), block(2).replace('name="Synthetic" ', ''));
    const scan = analyze(data, 0), g = scan.groups.find(candidate => candidate.name === 'Synthetic');
    const invalid = scan.invalid.find(candidate => candidate.entry.uid === 2);
    assert.ok(invalid.evidenceIssues.some(issue => issue.code === 'ambiguous-identity'
        && issue.category === 'identity' && !issue.carryable));
    assert.ok(g.summaryBlockers.some(issue => issue.code === 'unresolved-identity'
        && issue.category === 'identity' && !issue.carryable));
    assert.equal(g.rawEvidenceComplete, false);
    assert.equal(g.carryableIssues.length, 0);
});

test('compatible timestamp ties preserve raw references and allow disjoint witnesses', () => {
    const first = block(1, '- Relationships=\n  - Marcus= trust=low');
    const second = block(2, '- Relationships=\n  - Marcus= trust=medium');
    const third = block(2, '- Relationships=\n  - Alex= role=partner').replace('10:02', '10:02:00');
    const g = group(book(first, second, third));
    const expectedTime = Date.parse('2025-01-01T10:02Z');
    assert.equal(ANALYSIS_VERSION, '6.4');
    assert.equal(g.problem, '');
    assert.equal(g.assessmentProblem, '');
    assert.deepEqual(g.summaryBlockers, []);
    assert.equal(g.tieGroups.length, 1);
    const tie = g.tieGroups[0];
    assert.equal(tie.id, `tie:${JSON.stringify(['Synthetic', expectedTime])}`);
    assert.equal(tie.timestampMs, expectedTime);
    assert.equal(tie.timestamp, '2025-01-01T10:02:00.000Z');
    assert.equal(tie.status, 'compatible');
    assert.deepEqual(tie.conflicts, []);
    assert.deepEqual(tie.members.map(member => [member.uid, member.blockId,
        member.presentationPosition, member.rawSourceId, member.timestamp]), [
        [2, '2:0', 0, 'update:2', '2025-01-01T10:02'],
        [3, '3:0', 1, 'update:3', '2025-01-01T10:02:00'],
    ]);
    assert.ok(tie.members.every(member => member.complete && !member.unparsed));
    for (const member of tie.members) {
        const canonical = g.blocks.filter(block => block.blockId === member.blockId);
        assert.equal(canonical.length, 1);
        assert.equal(canonical[0].content, member.uid === 2 ? second : third);
        assert.equal(canonical[0].segments.map(segment => segment.raw).join(''), canonical[0].content);
        const source = g.evidenceSources.find(candidate => candidate.coverageId === member.rawSourceId);
        assert.ok(source);
        assert.equal(source.blocks.filter(block => block.blockId === member.blockId).length, 1);
    }
    assert.deepEqual(g.current.map(fact => [fact.counterpart, fact.property, fact.value, fact.uid]), [
        ['Marcus', 'trust', 'medium', 2],
        ['Alex', 'role', 'partner', 3],
    ]);
    assert.equal(row(g, 1).reason, '');
    assert.ok(row(g, 1).replacements.some(replacement => replacement.to.uid === 2));
    assert.ok(!row(g, 1).protections.some(protection => protection.code === 'timestamp-value-conflict'
        || protection.code === 'timestamp-tie-witness'));
    assert.equal(g.rawEvidenceComplete, true);
});

test('identical timestamp values require an independent witness', () => {
    const tied = group(book(
        block(1, '- Relationships=\n  - Marcus= trust=low'),
        block(2, '- Relationships=\n  - Marcus= trust=high'),
        block(2, '- Relationships=\n  - Marcus= trust=high'),
    ));
    const tie = tied.tieGroups[0];
    assert.equal(tie.status, 'compatible');
    assert.deepEqual(tie.conflicts, []);
    assert.deepEqual(tied.summaryBlockers, []);
    assert.equal(tied.problem, '');
    assert.equal(tied.current.length, 0);
    assert.equal(tied.currentComplete, false);
    for (const uid of [1, 2, 3]) {
        const protections = row(tied, uid).protections.filter(protection =>
            protection.code === 'timestamp-tie-witness');
        assert.equal(protections.length, 2);
        assert.ok(protections.every(protection => protection.blocksAssessment && protection.blocksWrite
            && protection.summaryDisposition === 'assessment-only' && protection.tieId === tie.id));
    }
    assert.ok(row(tied, 1).protections.some(protection => protection.code === 'timestamp-tie-witness'
        && protection.scope === 'dependency'));
    assert.ok(row(tied, 2).protections.some(protection => protection.code === 'timestamp-tie-witness'
        && protection.scope === 'entry' && protection.sourceUid === 2));
    assert.match(row(tied, 1).assessmentProblem, /independent witness/);
    const independent = group(book(
        block(1, '- Relationships=\n  - Marcus= trust=low'),
        block(2, '- Relationships=\n  - Marcus= trust=high'),
        block(2, '- Relationships=\n  - Marcus= trust=high'),
        block(3, '- Relationships=\n  - Marcus= trust=stable'),
    ));
    assert.equal(independent.current.find(fact => fact.property === 'trust').value, 'stable');
    assert.equal(independent.current.find(fact => fact.property === 'trust').uid, 4);
    assert.equal(independent.currentComplete, true);
    assert.ok(independent.rows.every(candidate => !candidate.protections.some(protection =>
        protection.code === 'timestamp-tie-witness')));
    assert.ok(row(independent, 1).replacements.some(replacement => replacement.to.uid === 4));
    assert.deepEqual(independent.summaryBlockers, []);
});

test('timestamp value conflicts are assessment-scoped and omit current values', () => {
    const tied = group(book(
        block(1, '- Relationships=\n  - Marcus= trust=low'),
        block(2, '- Relationships=\n  - Marcus= trust=medium'),
        block(2, '- Relationships=\n  - Marcus= trust=high'),
    ));
    const tie = tied.tieGroups[0];
    assert.equal(tie.status, 'value-conflict');
    assert.equal(tie.conflicts.length, 1);
    assert.equal(tie.conflicts[0].counterpart, 'Marcus');
    assert.equal(tie.conflicts[0].property, 'trust');
    assert.deepEqual(tie.conflicts[0].values.map(value => [value.uid, value.value, value.presentationPosition]), [
        [2, 'medium', 0],
        [3, 'high', 1],
    ]);
    assert.equal(tied.current.length, 0);
    assert.equal(tied.currentComplete, false);
    assert.equal(tied.problem, '');
    assert.equal(tied.assessmentProblem, '');
    assert.deepEqual(tied.summaryBlockers, []);
    for (const uid of [1, 2, 3]) {
        const protections = row(tied, uid).protections.filter(protection =>
            protection.code === 'timestamp-value-conflict');
        assert.equal(protections.length, 2);
        assert.ok(protections.every(protection => protection.blocksAssessment && protection.blocksWrite
            && protection.summaryDisposition === 'assessment-only' && protection.tieId === tie.id
            && protection.counterpart === 'Marcus' && protection.property === 'trust'));
    }
    assert.ok(row(tied, 1).protections.some(protection => protection.code === 'timestamp-value-conflict'
        && protection.scope === 'dependency'));
    assert.ok(row(tied, 2).protections.some(protection => protection.code === 'timestamp-value-conflict'
        && protection.scope === 'entry' && protection.sourceUid === 2));
    assert.match(row(tied, 1).assessmentProblem, /Conflicting values at equal timestamp/);
    const newer = group(book(
        block(1, '- Relationships=\n  - Marcus= trust=low'),
        block(2, '- Relationships=\n  - Marcus= trust=medium'),
        block(2, '- Relationships=\n  - Marcus= trust=high'),
        block(3, '- Relationships=\n  - Marcus= trust=stable'),
    ));
    assert.equal(newer.current.find(fact => fact.property === 'trust').value, 'stable');
    assert.equal(newer.current.find(fact => fact.property === 'trust').uid, 4);
    assert.ok(row(newer, 1).protections.some(protection => protection.code === 'timestamp-value-conflict'));
    assert.deepEqual(newer.summaryBlockers, []);
});

test('unresolved timestamp ties retain raw members without current winners', () => {
    const complete = block(1, '- Relationships=\n  - Marcus= trust=high');
    const unresolved = block(1, '- Relationships=\n  - Marcus= trust=low\n    continued text');
    const g = group(book(complete, unresolved));
    const tie = g.tieGroups[0];
    assert.equal(tie.status, 'unresolved');
    assert.deepEqual(tie.conflicts, []);
    assert.deepEqual(tie.members.map(member => [member.uid, member.complete, member.unparsed]), [
        [1, true, false],
        [2, false, true],
    ]);
    assert.equal(g.current.length, 0);
    assert.equal(g.currentComplete, false);
    assert.deepEqual(g.summaryBlockers, []);
    assert.deepEqual(g.carryableIssues.map(issue => issue.code), ['ambiguous-multiline']);
    assert.equal(g.rawEvidenceComplete, true);
    assert.equal(g.blocks.find(block => block.blockId === '1:0').content, complete);
    assert.equal(g.blocks.find(block => block.blockId === '2:0').content, unresolved);
    for (const block of g.blocks)
        assert.equal(block.segments.map(segment => segment.raw).join(''), block.content);
    assert.ok(row(g, 1).reason);
    assert.ok(row(g, 2).reason);
});

test('recent protection includes every block at the cutoff timestamp', () => {
    const g = group(book(
        block(1, '- Relationships=\n  - Marcus= trust=low'),
        block(2, '- Relationships=\n  - Marcus= trust=medium'),
        block(2, '- Relationships=\n  - Alex= role=partner'),
        block(3, '- Relationships=\n  - Marcus= trust=stable'),
    ), 'Synthetic', 2);
    for (const uid of [2, 3, 4])
        assert.ok(row(g, uid).protections.some(protection => protection.code === 'recent-update'));
    assert.ok(!row(g, 1).protections.some(protection => protection.code === 'recent-update'));
});

test('invalid recent values retain the default protection window', () => {
    const data = book(
        block(1, '- Relationships=\n  - Marcus= trust=low'),
        block(2, '- Relationships=\n  - Marcus= trust=medium'),
        block(2, '- Relationships=\n  - Alex= role=partner'),
        block(3, '- Relationships=\n  - Marcus= trust=stable'),
    );
    const recentUids = recent => analyze(data, recent).groups[0].rows
        .filter(candidate => candidate.protections.some(protection => protection.code === 'recent-update'))
        .map(candidate => candidate.entry.uid).sort((a, b) => a - b);
    const expected = recentUids(2);
    assert.deepEqual(expected, [2, 3, 4]);
    assert.deepEqual(recentUids(0), []);
    assert.deepEqual(recentUids(undefined), expected);
    for (const invalid of [-1, 1.5, NaN, Infinity, -Infinity, '2', null, true, {}, 2n])
        assert.deepEqual(recentUids(invalid), expected, `recent=${String(invalid)}`);
});

test('invalid timestamps remain fatal when raw text is complete', () => {
    const invalid = group(book(block(1), block(2).replace('10:02', '25:02')));
    const invalidIssue = invalid.issues.find(issue => issue.code === 'invalid-timestamp');
    assert.equal(invalidIssue.category, 'timestamp');
    assert.equal(invalidIssue.carryable, false);
    assert.ok(invalid.summaryBlockers.includes(invalidIssue));
    assert.equal(invalid.tieGroups.length, 0);
    assert.equal(invalid.rawEvidenceComplete, true);
    assert.equal(invalid.currentComplete, false);
    assert.equal(evidence(invalid, row(invalid, 1), [1]), null);
});

test('envelope failures stay fatal and invalid entries cannot claim complete raw coverage', () => {
    const nested = group(book(block(1).replace('</npc_update>', '<npc>nested</npc></npc_update>')));
    const unsupported = nested.issues.find(issue => issue.code === 'unsupported-block');
    assert.equal(unsupported.category, 'envelope');
    assert.equal(unsupported.carryable, false);
    assert.ok(nested.summaryBlockers.includes(unsupported));
    assert.equal(nested.rawEvidenceComplete, true);
    const data = book(block(1), block(2) + '\noutside');
    const scan = analyze(data, 0), g = scan.groups.find(candidate => candidate.name === 'Synthetic');
    const invalid = scan.invalid.find(candidate => candidate.entry.uid === 2);
    assert.ok(invalid.evidenceIssues.some(issue => issue.code === 'unsupported-remainder'
        && issue.category === 'envelope' && !issue.carryable));
    assert.equal(g.rawEvidenceComplete, false);
    assert.ok(g.summaryBlockers.some(issue => issue.code === 'unresolved-identity'));
});

test('malformed relationship UID 189 is a fatal structural blocker', () => {
    const data = { entries: {
        0: entry(0, '<npc name="Synthetic">Synthetic profile</npc>'),
        189: entry(189, block(1, '- Relationships=\n  - broken row')),
    } };
    const g = group(data), malformed = g.issues.find(issue => issue.code === 'malformed-relationship');
    assert.equal(malformed.category, 'structure');
    assert.equal(malformed.carryable, false);
    assert.equal(malformed.summaryDisposition, 'block');
    assert.ok(g.summaryBlockers.includes(malformed));
    assert.equal(g.carryableIssues.length, 0);
    assert.ok(row(g, 189).protections.some(protection => protection.code === 'malformed-relationship'
        && protection.scope === 'entry' && protection.blocksWrite));
    assert.equal(evidence(g, row(g, 189), [189]), null);
    const mixed = group(book(block(1,
        '- Relationships=\n  - Nick= background=shared text; trust=high\n    continued text\n  - broken row')));
    assert.ok(mixed.carryableIssues.some(issue => issue.code === 'ambiguous-multiline'));
    assert.ok(mixed.summaryBlockers.some(issue => issue.code === 'malformed-relationship'));
    assert.equal(mixed.rawEvidenceComplete, true);
});

test('dependent evidence keeps its source without an incomplete-evidence cascade', () => {
    const data = book(
        block(1, '- Relationships=\n  - Marcus= trust=low'),
        block(2, '- Relationships=\n  - Marcus= trust=medium'),
        block(3, '- Relationships=\n  - Marcus= trust=stable\n    continued text'),
    );
    const g = group(data), dependent = row(g, 1);
    const protection = dependent.protections.find(candidate => candidate.code === 'ambiguous-multiline'
        && candidate.scope === 'dependency');
    assert.equal(protection.sourceUid, 3);
    assert.equal(protection.category, 'content-boundary');
    assert.equal(protection.carryable, true);
    assert.equal(protection.blocksAssessment, true);
    assert.equal(protection.blocksWrite, true);
    assert.ok(!dependent.protections.some(candidate => candidate.code === 'incomplete-evidence'));
    assert.ok(protectionReasons(g, dependent).some(line => line.includes('UID 3')
        && line.includes('dependent evidence')));
    assert.equal(evidence(g, dependent, [1]), null);
    assert.equal(g.rawEvidenceComplete, true);
    assert.deepEqual(g.summaryBlockers, []);
});

test('invalid blocks do not create a redundant incomplete-evidence cascade', () => {
    const text = block(1, '- Relationships=\n  - Marcus= trust=low; trust=high');
    const parsed = parseUpdateBlocks(text, { strict: false });
    assert.ok(parsed.blocks[0].issues.some(issue => issue.code === 'duplicate-property' && !issue.carryable));
    assert.ok(parsed.blocks[0].facts.size > 0);
    const g = group(book(text)), candidate = row(g, 1);
    assert.ok(candidate.protections.some(protection => protection.code === 'duplicate-property'));
    assert.ok(!candidate.protections.some(protection => protection.code === 'incomplete-evidence'));
    assert.ok(g.summaryBlockers.some(issue => issue.code === 'duplicate-property'));
    assert.equal(evidence(g, candidate, [1]), null);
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
