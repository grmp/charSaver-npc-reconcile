import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, canonical, hash, summaryComment } from '../analysis.js';
import { evidence } from '../decision.js';
import { hostIO, invalidateEdited } from '../host.js';
import { requestProfile, supportedProfiles } from '../profile-connection.js';
import { generateSummary, retrySummary, generationMessages, parseSummaryProposal, summaryEvidence, validateSummaryContent,
    validationMessages } from '../summary.js';
import { activationConflictFields, activationTemplate, activationValues, applySummary, createSummaryBatch, encodeLiteral, encodeValue,
    inspectSummaryBatch, replacementPlan, resumeSummary, summaryContinuation, restorableSummary, resolveSummaryBatch, summaryScanProblem, undoSummary, unresolvedSummaryBatches, validateActivation } from '../summary-workflow.js';

const relationships = (trust = 'high') => '- Relationships=\n  - Marcus= role=partner; trust=' + trust;
const block = (timestamp, body = relationships(), name = 'Lena') =>
    '<npc_update name="' + name + '" timestamp="' + timestamp + '">\n' + body + '\n</npc_update>';
const entry = (uid, content, extra = {}) => ({ uid, content, disable: false, key: ['Lena'], comment: 'Entry ' + uid, ...extra });
const stamp = minute => '2025-07-12T10:' + String(minute).padStart(2, '0');

function fixture() {
    return { entries: {
        0: entry(0, '<npc name="Lena">Original profile</npc>', { comment: 'Cast' }),
        1: entry(1, block(stamp(1), relationships('low') + '\n- Beliefs= Keep this qualification')),
        2: entry(2, block(stamp(2), relationships('high'))),
        3: entry(3, block(stamp(3), relationships('secret')), { disable: true }),
        4: entry(4, block(stamp(1), relationships('other'), 'Other'), { key: ['Other'] }),
    } };
}
const group = data => analyze(data, 0).groups.find(candidate => candidate.name === 'Lena');
function boundaryFixture() {
    const data = fixture();
    data.entries[1].content = block(stamp(1),
        '- Relationships=\n  - Marcus= background=shared text; trust=low\n    continued text\n- Beliefs= Keep this qualification');
    return data;
}
function multiBlockBoundaryFixture() {
    const data = fixture();
    data.entries[1].content = block(stamp(1), relationships('low')) + '\n'
        + block(stamp(2), '- Relationships=\n  - Marcus= background=shared text; trust=medium\n    continued text');
    data.entries[2].content = block(stamp(3), relationships('high'));
    return data;
}
function addSummary(data, uid, timestamp, disable = false) {
    data.entries[uid] = entry(uid, block(timestamp, relationships('high') + '\n- Beliefs= Preserved qualification'), {
        comment: summaryComment('Lena'), disable, key: ['Lena'],
    });
}
function proposal(state) {
    return {
        content: block(state.output.timestamp, relationships('high') + '\n- Beliefs= Preserved qualification'),
        coverage: state.coverageIds.map(id => ({ id, disposition: id === 'update:1' ? 'superseded' : 'preserved',
            reason: 'Synthetic evidence' })),
        warnings: [],
    };
}
const malformedProposal = state => {
    const value = proposal(state);
    return { ...value, content: value.content.replace('trust=high', 'trust=') };
};
function assertTieReferences(state) {
    for (const tie of state.tieGroups || []) for (const member of tie.members) {
        const update = state.updates.find(candidate => candidate.blockId === member.blockId);
        assert.ok(update, 'Missing tied update ' + member.blockId);
        assert.equal(update.tieId, tie.id);
        assert.equal(update.presentationPosition, member.presentationPosition);
        assert.equal(typeof update.content, 'string');
    }
}

test('standard npc_update summaries are excluded from normal candidates and replacement witnesses', () => {
    const data = fixture();
    addSummary(data, 5, stamp(4));
    const g = group(data);
    assert.equal(g.summaries.length, 1);
    assert.equal(g.rows.length, 2);
    assert.equal(g.blocks.length, 2);
    assert.ok(g.rows.every(row => row.reasons.includes('Summary coverage')));
    assert.equal(g.candidates.length, 0);
    assert.ok(g.current.every(fact => fact.uid !== 5));
    const state = evidence(g, g.rows[0], [1]);
    assert.ok(state.timeline.some(block => block.summary && block.uid === 5 && block.status === 'retain'));
    addSummary(data, 6, stamp(5));
    assert.match(group(data).problem, /Conflicting active summaries/);
    assert.equal(summaryEvidence(group(data)).reason, 'Conflicting active summaries');
});
test('malformed summary identity fails closed', () => {
    const data = fixture();
    addSummary(data, 5, stamp(4));
    data.entries[5].content = data.entries[5].content.replace('name="Lena"', 'name="Other"');
    assert.equal(analyze(data, 0).invalid.length, 1);
    assert.match(group(data).problem, /Unresolved update identity/);
});
test('outer profile content is ignored even with an exact summary comment', () => {
    for (const content of ['<npc name="Lena">Not a summary</npc>',
        '<npc>Not a summary</npc>', '<npc name="Lena"></npc>', '<npc></npc>']) {
        const data = fixture();
        data.entries[5] = entry(5, content, { comment: summaryComment('Lena') });
        const scan = analyze(data, 0), g = scan.groups.find(candidate => candidate.name === 'Lena');
        assert.equal(scan.invalid.length, 0);
        assert.equal(g.summaries.length, 0);
        assert.ok(!g.assessmentInputs.some(item => item.uid === 5));
        assert.ok(summaryEvidence(g).state);
    }
});
test('self-closing or ambiguous profile markup with a summary comment fails closed', () => {
    for (const content of ['<npc/>', '<npc />', '<npc><!-- ambiguous --></npc>']) {
        const data = fixture();
        data.entries[5] = entry(5, content, { comment: summaryComment('Lena') });
        const scan = analyze(data, 0);
        assert.equal(scan.invalid.length, 1);
        assert.equal(scan.invalid[0].entry.uid, 5);
    }
});
test('summary evidence includes every active update section and excludes Cast profiles, disabled or unrelated data', () => {
    const built = summaryEvidence(group(fixture()));
    assert.ok(built.state, built.reason);
    assert.equal(Object.hasOwn(built.state, 'profile'), false);
    assert.deepEqual(built.state.coverageIds, ['update:1', 'update:2']);
    assert.deepEqual(built.state.updates.map(update => update.uid), [1, 2]);
    assert.equal(built.state.output.timestamp, stamp(2));
    assert.match(JSON.stringify(built.state), /Keep this qualification/);
    assert.doesNotMatch(JSON.stringify(built.state), /secret|Other|Original profile/);
    assert.equal(summaryEvidence(group(fixture()), 10).reason, 'Summary evidence exceeds the configured input limit');
    assert.equal(summaryEvidence({ ...group(fixture()), name: 'Lena\nOther' }).reason, 'Ambiguous summary identity');
});
test('tolerant semicolon input parses properties while strict summary output stays strict', () => {
    const data = fixture();
    data.entries[1].content = block(stamp(1),
        '- Relationships=\n  - Marcus= background=shared text; trust=low\n  - Alex= note=foo;bar; trust=high');
    const g = group(data), built = summaryEvidence(g), facts = Object.fromEntries(g.current.map(fact =>
        [fact.counterpart + '/' + fact.property, fact.value]));
    assert.equal(g.problem, '');
    assert.deepEqual(g.summaryBlockers, []);
    assert.deepEqual(g.carryableIssues, []);
    assert.ok(built.state, built.reason);
    assert.ok(built.state.updates.every(update => update.unparsed === undefined && update.issues === undefined));
    assert.equal(facts['Marcus/background'], 'shared text');
    assert.equal(facts['Marcus/trust'], 'high');
    assert.equal(facts['Alex/note'], 'foo;bar');
    assert.equal(facts['Alex/trust'], 'high');
    assert.equal(summaryScanProblem(analyze(data, 0)), '');
    const literal = block(stamp(2), '- Relationships=\n  - Marcus= note=foo;bar');
    assert.throws(() => validateSummaryContent(literal, { name: 'Lena', timestamp: stamp(2) }),
        /Malformed property/);
});
test('carry-raw content boundaries keep complete evidence, coverage and scan coherence', () => {
    const data = boundaryFixture(), scan = analyze(data, 0), g = scan.groups.find(candidate => candidate.name === 'Lena');
    assert.match(g.problem, /Ambiguous multiline value/);
    assert.deepEqual(g.summaryBlockers, []);
    assert.equal(g.rawEvidenceComplete, true);
    const built = summaryEvidence(g);
    assert.ok(built.state, built.reason);
    const flagged = built.state.updates.find(update => update.uid === 1);
    assert.equal(flagged.content, data.entries[1].content);
    assert.equal(flagged.unparsed, true);
    assert.ok(flagged.issues.some(issue => issue.code === 'ambiguous-multiline'
        && issue.category === 'content-boundary' && issue.summaryDisposition === 'carry-raw'));
    assert.deepEqual(built.state.coverageIds, ['update:1', 'update:2']);
    assert.equal(summaryScanProblem(scan), '');
    const value = proposal(built.state);
    assert.doesNotThrow(() => parseSummaryProposal(JSON.stringify(value), built.state));
    const missingReason = structuredClone(value), coverage = missingReason.coverage.find(item => item.id === 'update:1');
    coverage.disposition = 'preserved';
    coverage.reason = '';
    assert.throws(() => parseSummaryProposal(JSON.stringify(missingReason), built.state), /coverage/);
    const missingMetadata = structuredClone(built.state);
    missingMetadata.updates.find(update => update.uid === 1).issues = [];
    const unexplained = proposal(missingMetadata), rawCoverage = unexplained.coverage.find(item => item.id === 'update:1');
    rawCoverage.disposition = 'preserved';
    rawCoverage.reason = '';
    assert.throws(() => parseSummaryProposal(JSON.stringify(unexplained), missingMetadata), /coverage/);
    assert.match(generationMessages(built.state)[0].content, /carry-raw/);
    const validation = validationMessages(built.state, value);
    assert.match(validation[0].content, /raw content/);
    assert.match(validation[1].content, /"unparsed":true/);
});
test('carry-raw issue offsets are relative to their block in multi-block entries', () => {
    const data = multiBlockBoundaryFixture(), g = group(data), built = summaryEvidence(g);
    assert.ok(built.state, built.reason);
    const flagged = built.state.updates.find(update => update.unparsed === true);
    const sourceBlock = g.blocks.find(block => block.uid === 1 && block.blockIndex === 1);
    const rawIssue = sourceBlock.issues.find(issue => issue.code === 'ambiguous-multiline');
    const packet = flagged.issues.find(issue => issue.code === 'ambiguous-multiline');
    assert.equal(flagged.content, sourceBlock.content);
    assert.equal(packet.offsetBase, 'block');
    assert.equal(packet.start, rawIssue.start - sourceBlock.start);
    assert.equal(packet.end, rawIssue.end - sourceBlock.start);
    assert.equal(flagged.content.slice(packet.start, packet.end),
        data.entries[1].content.slice(rawIssue.start, rawIssue.end));
    assert.equal(flagged.content.slice(packet.start, packet.end),
        sourceBlock.segments[rawIssue.segmentIndex].raw);
    assert.ok(packet.start >= 0 && packet.end <= flagged.content.length);
    for (const mutate of [
        issue => { issue.start = -1; },
        issue => { issue.start = 0; issue.end = 1; },
        issue => { issue.segmentIndex = 999; },
    ]) {
        const invalidScan = analyze(multiBlockBoundaryFixture(), 0), invalid = invalidScan.groups[0];
        const issue = invalid.blocks.find(block => block.uid === 1 && block.blockIndex === 1).issues[0];
        mutate(issue);
        assert.match(summaryEvidence(invalid).reason, /issue offsets/i);
        assert.match(summaryScanProblem(invalidScan), /issue offsets/i);
    }
});
test('compatible timestamp ties retain disjoint facts and raw references', () => {
    const data = fixture();
    data.entries[1].content = block(stamp(1), '- Relationships=\n  - Marcus= trust=low');
    data.entries[2].content = block(stamp(1), '- Relationships=\n  - Alex= role=partner');
    const scan = analyze(data, 0), g = scan.groups.find(candidate => candidate.name === 'Lena');
    assert.equal(g.tieGroups.length, 1);
    assert.equal(g.tieGroups[0].status, 'compatible');
    assert.deepEqual(g.tieGroups[0].conflicts, []);
    assert.deepEqual(g.summaryBlockers, []);
    assert.deepEqual(g.current.map(fact => [fact.counterpart, fact.property, fact.value]).sort(), [
        ['Alex', 'role', 'partner'], ['Marcus', 'trust', 'low'],
    ]);
    const built = summaryEvidence(g);
    assert.ok(built.state, built.reason);
    assertTieReferences(built.state);
    assert.deepEqual(built.state.updates.map(update => update.content),
        [data.entries[1].content, data.entries[2].content]);
    assert.deepEqual(built.state.updates.map(update => update.presentationPosition), [0, 1]);
    assert.deepEqual(built.state.tieGroups[0].members.map(member => member.blockId), ['1:0', '2:0']);
    assert.ok(built.state.tieGroups[0].members.every(member => !Object.hasOwn(member, 'content')));
    assert.equal(summaryScanProblem(scan), '');
});
test('timestamp value conflicts carry complete raw evidence without a presentation-order winner', () => {
    const data = fixture();
    data.entries[1].content = block(stamp(1), '- Relationships=\n  - Marcus= trust=low\n- Beliefs= Keep one');
    data.entries[2].content = block(stamp(1), '- Relationships=\n  - Marcus= trust=high\n- Beliefs= Keep two');
    const scan = analyze(data, 0), g = scan.groups.find(candidate => candidate.name === 'Lena');
    assert.equal(g.tieGroups.length, 1);
    assert.equal(g.tieGroups[0].status, 'value-conflict');
    assert.deepEqual(g.summaryBlockers, []);
    assert.ok(g.current.every(fact => fact.property !== 'trust'));
    const built = summaryEvidence(g);
    assert.ok(built.state, built.reason);
    assertTieReferences(built.state);
    assert.deepEqual(built.state.updates.map(update => update.content),
        [data.entries[1].content, data.entries[2].content]);
    assert.deepEqual(built.state.tieGroups[0].conflicts[0].values.map(value => value.value), ['low', 'high']);
    assert.equal(summaryScanProblem(scan), '');
    assert.match(generationMessages(built.state)[0].content, /tieGroups/);
    assert.match(generationMessages(built.state)[0].content, /strictly greater parsed timestamp/);
    const value = proposal(built.state);
    assert.match(validationMessages(built.state, value)[0].content, /presentationPosition/);
    assert.doesNotThrow(() => parseSummaryProposal(JSON.stringify(value), built.state));
    const missingReason = structuredClone(value);
    missingReason.coverage.find(item => item.id === 'update:2').reason = '';
    assert.throws(() => parseSummaryProposal(JSON.stringify(missingReason), built.state), /coverage/);
    for (const mutate of [
        changed => changed.tieGroups[0].members.pop(),
        changed => { changed.tieGroups[0].members[0].rawSourceId = 'update:999'; },
        changed => { changed.tieGroups[0].status = 'unresolved'; },
        changed => { changed.blocks.find(block => block.uid === 2).content = 'tampered'; },
    ]) {
        const changed = structuredClone(g);
        mutate(changed);
        assert.match(summaryEvidence(changed).reason, /timestamp tie metadata|raw summary evidence/i);
    }
});
test('unresolved timestamp ties keep carry-raw members available to summary', () => {
    const data = fixture();
    data.entries[1].content = block(stamp(1), '- Relationships=\n  - Marcus= trust=low\n    continued text');
    data.entries[2].content = block(stamp(1), '- Relationships=\n  - Alex= role=partner');
    const scan = analyze(data, 0), g = scan.groups.find(candidate => candidate.name === 'Lena');
    assert.equal(g.tieGroups[0].status, 'unresolved');
    assert.deepEqual(g.summaryBlockers, []);
    assert.ok(g.carryableIssues.some(issue => issue.code === 'ambiguous-multiline'));
    assert.equal(g.current.length, 0);
    const built = summaryEvidence(g);
    assert.ok(built.state, built.reason);
    assertTieReferences(built.state);
    assert.deepEqual(built.state.updates.map(update => update.content),
        [data.entries[1].content, data.entries[2].content]);
    assert.deepEqual(built.state.tieGroups[0].members.map(member =>
        [member.uid, member.complete, member.unparsed]), [[1, false, true], [2, true, false]]);
    const flagged = built.state.updates.find(update => update.uid === 1);
    assert.equal(flagged.unparsed, true);
    assert.ok(flagged.issues.some(issue => issue.code === 'ambiguous-multiline'
        && issue.summaryDisposition === 'carry-raw'));
    assert.equal(summaryScanProblem(scan), '');
});
test('invalid timestamps and malformed-structure blockers remain fatal with carry-raw evidence', () => {
    const invalid = fixture();
    invalid.entries[2].content = block('2025-07-12T25:02', relationships('high'));
    assert.match(summaryEvidence(group(invalid)).reason, /Invalid timestamp/);
    const malformed = boundaryFixture();
    malformed.entries[1].content = block(stamp(1),
        '- Relationships=\n  - Marcus= background=shared text; trust=low\n    continued text\n  - broken row\n- Beliefs= Keep this qualification');
    const combinedScan = analyze(malformed, 0), combined = combinedScan.groups.find(candidate => candidate.name === 'Lena');
    assert.ok(combined.carryableIssues.some(issue => issue.code === 'ambiguous-multiline'));
    assert.ok(combined.summaryBlockers.some(issue => issue.code.startsWith('malformed-')));
    assert.match(summaryEvidence(combined).reason, /Malformed/);
    assert.match(summaryScanProblem(combinedScan), /Malformed/);
});
test('carry-raw requires complete raw sources and exact source coverage in evidence and scan', () => {
    const incompleteScan = analyze(boundaryFixture(), 0), incomplete = incompleteScan.groups[0];
    incomplete.rawEvidenceComplete = false;
    assert.match(summaryEvidence(incomplete).reason, /raw summary evidence/i);
    assert.match(summaryScanProblem(incompleteScan), /raw summary evidence/i);
    const missingScan = analyze(boundaryFixture(), 0), missing = missingScan.groups[0];
    missing.evidenceSources = missing.evidenceSources.slice(1);
    assert.match(summaryEvidence(missing).reason, /source coverage/i);
    assert.match(summaryScanProblem(missingScan), /source coverage/i);
    const tamperedScan = analyze(boundaryFixture(), 0), tampered = tamperedScan.groups[0];
    const source = tampered.evidenceSources.find(candidate => candidate.coverageId === 'update:1');
    const segment = source.segments.find(candidate => candidate.raw.length);
    segment.raw = 'X'.repeat(segment.raw.length);
    assert.match(summaryEvidence(tampered).reason, /raw summary evidence/i);
    assert.match(summaryScanProblem(tamperedScan), /raw summary evidence/i);
    const replacedScan = analyze(boundaryFixture(), 0), replaced = replacedScan.groups[0];
    const replacedSource = replaced.evidenceSources.find(candidate => candidate.coverageId === 'update:1');
    replacedSource.content = 'X'.repeat(replacedSource.content.length);
    replacedSource.segments = [{ raw: replacedSource.content, start: 0, end: replacedSource.content.length }];
    assert.match(summaryEvidence(replaced).reason, /raw summary evidence/i);
    assert.match(summaryScanProblem(replacedScan), /raw summary evidence/i);
});
test('carry-raw rejects inconsistent group, block and partition metadata', () => {
    const mismatchScan = analyze(boundaryFixture(), 0), mismatch = mismatchScan.groups[0];
    mismatch.blocks.find(block => block.uid === 1).issues = [];
    assert.match(summaryEvidence(mismatch).reason, /issue metadata/i);
    assert.match(summaryScanProblem(mismatchScan), /issue metadata/i);
    const partition = group(boundaryFixture());
    partition.carryableIssues = [];
    partition.problem = '';
    assert.match(summaryEvidence(partition).reason, /issue metadata/i);
    const unparsed = group(boundaryFixture());
    unparsed.blocks.find(block => block.uid === 2).unparsed = true;
    assert.match(summaryEvidence(unparsed).reason, /issue metadata/i);
});
test('an existing summary is the baseline and late or tied updates fail closed', () => {
    const data = fixture();
    addSummary(data, 5, stamp(2));
    data.entries[1].disable = data.entries[2].disable = true;
    data.entries[6] = entry(6, block(stamp(3), relationships('stable')));
    const built = summaryEvidence(group(data));
    assert.ok(built.state, built.reason);
    assert.equal(built.state.previousSummary.uid, 5);
    assert.deepEqual(built.state.updates.map(update => update.uid), [6]);
    assert.deepEqual(built.state.coverageIds, ['summary:5', 'update:6']);
    data.entries[7] = entry(7, block('2025-07-12T10:01:30', relationships('late')));
    assert.equal(summaryEvidence(group(data)).reason, 'Update predates or ties the active summary coverage boundary');
    assert.ok(group(data).rows.some(row => row.entry.uid === 7 && row.reasons.includes('Summary coverage')));
});
test('summary scan coherence allows newer updates but rejects duplicates and mixed coverage', () => {
    const data = fixture();
    addSummary(data, 5, stamp(2));
    data.entries[1].disable = data.entries[2].disable = true;
    data.entries[6] = entry(6, block(stamp(3), relationships('stable')));
    assert.equal(summaryScanProblem(analyze(data, 0)), '');
    addSummary(data, 7, stamp(4));
    assert.match(summaryScanProblem(analyze(data, 0)), /Conflicting active summaries/);
    data.entries[7].disable = true;
    data.entries[8] = entry(8, block(stamp(1), relationships('late')));
    assert.match(summaryScanProblem(analyze(data, 0)), /Mixed active summary and source evidence/);
});
test('summary content validation requires one exact standard npc_update', () => {
    const output = { name: 'Lena', timestamp: stamp(2) };
    const valid = block(stamp(2), relationships() + '\n- Goals= Preserve this goal');
    assert.equal(validateSummaryContent(valid, output), valid);
    for (const invalid of [valid.replace('<npc_update ', '<npc_summary '), valid.replace('name="Lena"', 'name="Other"'),
        valid.replace(stamp(2), stamp(3)), valid.replace('<npc_update ', '<npc_update extra="x" '), valid + '\n' + valid,
        valid.replace('</npc_update>', '<npc>nested</npc></npc_update>')])
        assert.throws(() => validateSummaryContent(invalid, output));
    const preamble = valid.replace('\n- Relationships=', '\nCopied profile prose\n- Relationships=');
    assert.throws(() => validateSummaryContent(preamble, output), /Unsupported text/);
});
test('generation requires strict content, complete coverage and independent validation', async () => {
    const state = summaryEvidence(group(fixture())).state;
    const calls = [], progress = [];
    const request = async (config, messages) => {
        calls.push(messages);
        return calls.length === 1 ? { text: JSON.stringify(proposal(state)), usage: [10, 5], ms: 2,
            reasoning: 'Synthetic generation thinking' }
            : { text: JSON.stringify({ valid: true, issues: [] }), usage: [20, 3], ms: 4,
                reasoning: 'Synthetic validation thinking' };
    };
    const result = await generateSummary(state, {}, null, request, null, event => progress.push(event));
    assert.equal(calls.length, 2);
    for (const [system] of calls) {
        assert.match(system.content, /Preserve character development and relationship turning points/);
        assert.match(system.content, /Preserve all open commitments/);
        assert.match(system.content, /exact terms, timing, conditions/);
        assert.match(system.content, /Omit scene chronology/);
        assert.match(system.content, /third-party biographies/);
        assert.match(system.content, /Do not generalize a single action/);
        assert.match(system.content, /Never assume VectFox/);
    }
    assert.match(calls[1][0].content, /Reject missing changes, lost causes, weakened terms/);
    assert.match(calls[1][0].content, /Flag scene recaps/);
    assert.match(calls[0][0].content, /standalone prose/);
    assert.match(calls[0][0].content, /free-text update evidence/);
    assert.doesNotMatch(calls[0][1].content, /Original profile/);
    assert.doesNotMatch(calls[1][1].content, /Original profile/);
    assert.match(calls[0][0].content, /literal semicolons/);
    assert.match(calls[0][0].content, /equals signs/);
    assert.match(calls[1][0].content, /Independently validate/);
    assert.match(calls[1][0].content, /delimiter/);
    assert.deepEqual(result.usage, [30, 8]);
    assert.equal(result.ms, 6);
    assert.deepEqual(progress.map(event => [event.stage, event.status, event.request, event.maxRequests]), [
        ['generate', 'running', 1, 2], ['generate', 'complete', 1, 2],
        ['validate', 'running', 2, 2], ['validate', 'complete', 2, 2],
    ]);
    assert.deepEqual(progress.filter(event => event.status === 'complete').map(event => event.reasoning),
        ['Synthetic generation thinking', 'Synthetic validation thinking']);
    assert.equal(Object.hasOwn(result, 'reasoning'), false);
    assert.match(result.content, /^<npc_update /);
    const parsed = parseSummaryProposal(JSON.stringify(proposal(state)), state);
    assert.equal(parsed.coverage.length, state.coverageIds.length);
    for (const mutate of [
        value => ({ ...value, warnings: ['uncertain'] }),
        value => ({ ...value, coverage: value.coverage.slice(1) }),
        value => ({ ...value, content: value.content.replace('name="Lena"', 'name="Other"') }),
    ]) {
        let count = 0;
        await assert.rejects(generateSummary(state, {}, null, async () => {
            count++;
            return { text: count === 1 ? JSON.stringify(mutate(proposal(state))) : JSON.stringify({ valid: true, issues: [] }) };
        }));
        assert.equal(count, 1);
    }
    await assert.rejects(generateSummary(state, {}, null, async () => ({ text: JSON.stringify({
        ...proposal(state), warnings: ['Synthetic uncertainty'],
    }) })), error => error.code === 'SUMMARY_UNCERTAINTY' && error.message.includes('Synthetic uncertainty'));
    await assert.rejects(generateSummary(state, {}, null, async (config, messages) => ({
        text: messages[0].content.startsWith('Create') ? JSON.stringify(proposal(state)) : JSON.stringify({ valid: false, issues: ['missing fact'] }),
    })), /validation reported.*missing fact/);
    await assert.rejects(generateSummary(state, {}, null, async () => ({ text: 'not json' })), /not valid JSON/);
    await assert.rejects(generateSummary(state, { maxTokens: 1 }, null,
        async () => ({ text: JSON.stringify(proposal(state)) })), /token estimate/);
});
test('scene-only coverage requires a reason and cannot bypass independent validation of mixed evidence', async () => {
    const data = fixture();
    data.entries[1].content = block(stamp(1), '- Behaviour= Lena crossed the tiled hall.');
    data.entries[2].content = block(stamp(2), '- Background= At the gate Lena began trusting Marcus after he defended her. She promised to deliver his key by noon.');
    const { state } = summaryEvidence(group(data));
    const value = proposal(state);
    value.content = block(stamp(2), '- Relationships=\n  - Marcus= trust=growing after his defense');
    const scene = value.coverage[0];
    scene.disposition = 'out_of_scope';
    scene.reason = ' ';
    assert.throws(() => parseSummaryProposal(JSON.stringify(value), state), /coverage/);
    scene.reason = 'Incidental movement only';
    assert.deepEqual(parseSummaryProposal(JSON.stringify(value), state).coverage, value.coverage);
    let checked = false;
    await assert.rejects(generateSummary(state, {}, null, async (_, messages) => {
        const input = JSON.parse(messages[1].content);
        if (input.task === 'generate_summary') return { text: JSON.stringify(value) };
        assert.equal(input.task, 'validate_summary');
        assert.equal(input.state.updates[1].content, data.entries[2].content);
        assert.equal(input.proposal.coverage[0].disposition, 'out_of_scope');
        checked = true;
        return { text: JSON.stringify({ valid: false, issues: ['Missing delivery promise'] }) };
    }), /Missing delivery promise/);
    assert.ok(checked);
});

test('authorized format repair preserves strict validation and aggregates usage', async () => {
    const state = summaryEvidence(group(fixture())).state;
    const calls = [], authorizations = [], progress = [];
    const request = async (config, messages) => {
        calls.push(messages);
        if (calls.length === 1) return { text: JSON.stringify(malformedProposal(state)), usage: [1, 1], ms: 1 };
        if (calls.length === 2) return { text: JSON.stringify(proposal(state)), usage: [2, 1], ms: 2 };
        return { text: JSON.stringify({ valid: true, issues: [] }), usage: [3, 1], ms: 3 };
    };
    const result = await generateSummary(state, {}, null, request, async error => {
        authorizations.push(error);
        return true;
    }, event => progress.push(event));
    assert.equal(calls.length, 3);
    assert.deepEqual(progress.map(event => [event.stage, event.status, event.request, event.maxRequests]), [
        ['generate', 'running', 1, 2], ['generate', 'complete', 1, 2],
        ['repair', 'running', 2, 3], ['repair', 'complete', 2, 3],
        ['validate', 'running', 3, 3], ['validate', 'complete', 3, 3],
    ]);
    assert.equal(authorizations.length, 1);
    assert.equal(authorizations[0].code, 'INVALID_SUMMARY_CONTENT');
    assert.match(authorizations[0].message, /Malformed property/);
    assert.match(authorizations[0].proposalText, /trust=/);
    assert.match(calls[0][0].content, /nonempty value/);
    assert.match(calls[1][0].content, /Repair the proposed NPC summary/);
    for (const messages of calls) {
        assert.match(messages[0].content, /Natural character development is desirable/);
        assert.match(messages[0].content, /Never invent motives/);
    }
    const repairInput = JSON.parse(calls[1][1].content);
    assert.equal(repairInput.task, 'repair_summary');
    assert.match(repairInput.error, /Malformed property/);
    assert.match(repairInput.invalidProposal, /trust=/);
    assert.match(calls[2][0].content, /Independently validate/);
    assert.deepEqual(result.usage, [6, 3]);
    assert.equal(result.ms, 6);
    assert.doesNotThrow(() => validateSummaryContent(result.content, state.output));
});

test('declined format repair sends no additional requests', async () => {
    const state = summaryEvidence(group(fixture())).state;
    let calls = 0, authorizations = 0;
    const progress = [];
    const result = await generateSummary(state, {}, null, async () => {
        calls++;
        return { text: JSON.stringify(malformedProposal(state)) };
    }, async () => { authorizations++; return false; }, event => progress.push(event));
    assert.equal(result, null);
    assert.equal(calls, 1);
    assert.equal(authorizations, 1);
    assert.deepEqual(progress.at(-1), { stage: 'repair', status: 'declined', request: 2, maxRequests: 3 });
});

test('format repair still requires independent validation', async () => {
    const state = summaryEvidence(group(fixture())).state;
    let calls = 0;
    await assert.rejects(generateSummary(state, {}, null, async () => {
        calls++;
        if (calls === 1) return { text: JSON.stringify(malformedProposal(state)) };
        if (calls === 2) return { text: JSON.stringify(proposal(state)) };
        return { text: JSON.stringify({ valid: false, issues: ['missing fact'] }) };
    }, async () => true), /validation reported/);
    assert.equal(calls, 3);
});

test('repair output must pass the same strict grammar', async () => {
    const state = summaryEvidence(group(fixture())).state;
    let calls = 0;
    await assert.rejects(generateSummary(state, {}, null, async () => {
        calls++;
        return { text: JSON.stringify(malformedProposal(state)) };
    }, async () => true), error => error.code === 'INVALID_SUMMARY_CONTENT');
    assert.equal(calls, 2);
});

test('connection profiles expose no secrets and requests normalize output and failures', async () => {
    const service = {
        getSupportedProfiles: () => [{ id: 'p1', name: 'Synthetic', api: 'openai', mode: 'cc', secret: 'dummy-key' }],
        sendRequest: async (id, messages, maxTokens, options) => {
            assert.equal(id, 'p1');
            assert.equal(messages[0].content, 'Synthetic request');
            assert.equal(maxTokens, 100);
            assert.equal(options.stream, false);
            return { content: '{"ok":true}', usage: { input_tokens: 4, output_tokens: 2 } };
        },
    };
    const profiles = supportedProfiles({ extensionSettings: { disabledExtensions: [] } }, service);
    assert.doesNotMatch(JSON.stringify(profiles), /dummy-key|secret/);
    const result = await requestProfile({ service, profileId: 'p1', maxTokens: 100, timeout: 1 },
        [{ role: 'user', content: 'Synthetic request' }], null);
    assert.equal(result.text, '{"ok":true}');
    assert.deepEqual(result.usage, [4, 2]);
    await assert.rejects(requestProfile({ service: { sendRequest: async () => { throw Error('dummy-key'); } },
        profileId: 'p1', maxTokens: 100, timeout: 1 }, [{ role: 'user', content: 'Synthetic' }], null),
    error => !error.message.includes('dummy-key'));
    await assert.rejects(requestProfile({ service: { sendRequest: async (id, messages, maxTokens, options) =>
        new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(Error('abort')))) },
    profileId: 'p1', maxTokens: 100, timeout: .01 }, [{ role: 'user', content: 'Synthetic' }], null), /timed out/);
    assert.throws(() => supportedProfiles({ extensionSettings: { disabledExtensions: [] } }, {
        getSupportedProfiles: () => [{ id: 'same', name: 'A' }, { id: 'same', name: 'B' }],
    }), /Ambiguous/);
    await assert.rejects(requestProfile({ service, profileId: 7, maxTokens: 100, timeout: 1 },
        [{ role: 'user', content: 'Synthetic' }], null), /Check summary profile/);
});
test('raw connection diagnostics distinguish token limits and normalize successful responses', async () => {
    let options;
    const limited = { sendRequest: async (id, messages, maxTokens, received) => {
        options = received;
        return { choices: [{ finish_reason: 'length', message: { content: null, reasoning: 'Synthetic reasoning' } }],
            usage: { prompt_tokens: 24, completion_tokens: maxTokens } };
    } };
    await assert.rejects(requestProfile({ service: limited, profileId: 'p1', maxTokens: 64, timeout: 1, extractData: false },
        [{ role: 'user', content: 'Synthetic request' }], null), /token limit/);
    assert.equal(options.extractData, false);
    const service = { sendRequest: async () => ({ choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
        usage: { prompt_tokens: 4, completion_tokens: 2 } }) };
    const result = await requestProfile({ service, profileId: 'p1', maxTokens: 100, timeout: 1, extractData: false },
        [{ role: 'user', content: 'Synthetic request' }], null);
    assert.equal(result.text, '{"ok":true}');
    assert.deepEqual(result.usage, [4, 2]);
});
test('raw summary responses expose provider reasoning as metadata', async () => {
    let options;
    const service = { sendRequest: async (id, messages, maxTokens, received) => {
        options = received;
        return { choices: [{ finish_reason: 'stop', message: {
            content: '{"ok":true}', reasoning_content: 'Synthetic thinking',
        } }], usage: { prompt_tokens: 4, completion_tokens: 2 } };
    } };
    const result = await requestProfile({ service, profileId: 'p1', maxTokens: 100, timeout: 1, extractData: false },
        [{ role: 'user', content: 'Synthetic request' }], null);
    assert.equal(options.extractData, false);
    assert.equal(result.text, '{"ok":true}');
    assert.equal(result.reasoning, 'Synthetic thinking');
});
test('summary connection test budget allows reasoning without exceeding the configured cap', async () => {
    const { summaryTestTokens } = await import('../profile-connection.js');
    assert.equal(typeof summaryTestTokens, 'function');
    assert.equal(summaryTestTokens(40960), 512);
    assert.equal(summaryTestTokens(64), 64);
    assert.throws(() => summaryTestTokens(0), /output tokens/);
});
test('outer cancellation normalizes provider errors without exposing their text', async () => {
    const controller = new AbortController();
    const service = { sendRequest: async () => { controller.abort(); throw Error('dummy-key'); } };
    await assert.rejects(requestProfile({ service, profileId: 'p1', maxTokens: 100, timeout: 1 },
        [{ role: 'user', content: 'Synthetic' }], controller.signal), error =>
        error.name === 'AbortError' && !error.message.includes('dummy-key'));
});
test('literal and JSON field encoding round-trip host parsing and reject unsupported values', () => {
    const raw = String.raw`\{x} \| {{user}}`;
    const hostDecode = value => value.replace(/\\([{}|])/g, '$1');
    assert.equal(hostDecode(encodeLiteral(raw)), raw);
    const values = ['Lena', 'A,B', String.raw`\{x}`, '["Lena"]', ' line\nbreak '];
    assert.deepEqual(JSON.parse(hostDecode(encodeValue(values))), values);
    assert.throws(() => encodeValue(['A', 7]), /Unsupported activation key/);
    assert.throws(() => encodeValue(null), /Unsupported activation value/);
    assert.throws(() => validateActivation({ characterFilter: { isExclude: false, names: ['Lena'], tags: [] } }), /Character-filtered/);
    assert.deepEqual(activationValues({ uid: 1, content: 'secret', comment: 'secret', disable: false, key: ['Lena'] }), { key: ['Lena'] });
});

test('conflicting or filtered source activation settings block compaction before writes', async () => {
    const data = fixture();
    data.entries[2].probability = 80;
    const g = group(data), built = summaryEvidence(g);
    assert.throws(() => activationTemplate(g, built.state), /Conflicting activation settings/);
    await assert.rejects(createSummaryBatch({ book: 'Book' }, g, built.state, block(stamp(2)),
        { uid: 2, entry: data.entries[2] }), /Conflicting activation settings/);
    const filtered = fixture();
    filtered.entries[1].characterFilter = { isExclude: false, names: ['Lena'], tags: [] };
    const filteredGroup = group(filtered), filteredEvidence = summaryEvidence(filteredGroup);
    assert.throws(() => activationTemplate(filteredGroup, filteredEvidence.state), /Character-filtered/);
});

const parseArray = value => {
    try {
        const parsed = JSON.parse(value);
        if (Array.isArray(parsed)) return parsed.map(String);
    } catch {}
    return value.split(',').map(item => item.trim()).filter(Boolean);
};
function fakeIO(data, createdDefaults = {}) {
    const stored = structuredClone(data), calls = [];
    const io = {
        stored, calls, failWhen: null,
        async check(expected, name = 'setentryfield') {
            assert.equal(canonical(stored), canonical(expected));
            calls.push(['check', name]);
        },
        beforeDispatch() {}, guard() {}, persist() {},
        async create(before, allocated) {
            const uid = Math.max(0, ...Object.keys(stored.entries).map(Number)) + 1;
            stored.entries[uid] = { uid, content: '', disable: false, key: [], comment: '', ...createdDefaults };
            calls.push(['create', uid]);
            await allocated?.(uid);
            return { uid, data: structuredClone(stored) };
        },
        async set(uid, field, value) {
            calls.push(['set', uid, field, String(value)]);
            if (io.failWhen?.(uid, field, String(value))) throw Error('Injected write failure');
            const target = stored.entries[uid], decoded = String(value).replace(/\\([{}|])/g, '$1');
            if (field === 'disable') target.disable = decoded === 'true';
            else if (Array.isArray(target[field])) target[field] = parseArray(decoded);
            else if (typeof target[field] === 'number') target[field] = Number(decoded);
            else target[field] = decoded;
        },
        async verify(expected) { assert.equal(canonical(stored), canonical(expected)); },
    };
    return io;
}
async function preparation(data) {
    const g = group(data), built = summaryEvidence(g);
    assert.ok(built.state, built.reason);
    const template = activationTemplate(g, built.state);
    const content = block(built.state.output.timestamp, relationships('high') + '\n- Beliefs= Preserved qualification');
    const batch = await createSummaryBatch({ book: 'Book' }, g, built.state, content, template);
    return { state: built.state, template, content, batch };
}

test('configured complete placement overrides new summaries and is journaled', async () => {
    const data = fixture();
    data.entries[1].order = 10;
    data.entries[1].depth = 2;
    data.entries[1].position = 0;
    data.entries[1].role = 0;
    data.entries[2].order = 20;
    data.entries[2].depth = 3;
    data.entries[2].position = 1;
    data.entries[2].role = 1;
    const g = group(data), built = summaryEvidence(g), placement = { order: 42, depth: 7, position: 4, role: 2 };
    const template = activationTemplate(g, built.state, null, placement);
    assert.equal(template.entry.order, 42);
    assert.equal(template.entry.depth, 7);
    assert.equal(template.entry.position, 4);
    assert.equal(template.entry.role, 2);
    assert.deepEqual(template.placement, placement);
    assert.deepEqual(activationConflictFields(g, placement), []);
    assert.equal(data.entries[1].order, 10);
    assert.equal(data.entries[2].order, 20);
    const content = block(built.state.output.timestamp, relationships('high') + '\n- Beliefs= Preserved qualification');
    const batch = await createSummaryBatch({ book: 'Book' }, g, built.state, content, template);
    assert.deepEqual(batch.placement, placement);
    const io = fakeIO(data, { order: 100, depth: 4, position: 0, role: 0, outletName: '' });
    const { uid } = await applySummary({ batch, name: 'Lena', state: built.state,
        content, template, data, io });
    assert.equal(io.stored.entries[uid].order, 42);
    assert.equal(io.stored.entries[uid].depth, 7);
    assert.equal(io.stored.entries[uid].position, 4);
    assert.equal(io.stored.entries[uid].role, 2);
    assert.equal(io.stored.entries[1].order, 10);
    assert.equal(io.stored.entries[1].depth, 2);
    assert.equal(io.stored.entries[2].order, 20);
    assert.equal(io.stored.entries[2].depth, 3);
    assert.equal(io.stored.entries[1].position, 0);
    assert.equal(io.stored.entries[2].position, 1);
    assert.equal(io.stored.entries[1].role, 0);
    assert.equal(io.stored.entries[2].role, 1);
    assert.ok(io.calls.some(call => call[0] === 'set' && call[1] === uid && call[2] === 'order' && call[3] === '42'));
    assert.ok(io.calls.some(call => call[0] === 'set' && call[1] === uid && call[2] === 'depth' && call[3] === '7'));
    assert.ok(io.calls.some(call => call[0] === 'set' && call[1] === uid && call[2] === 'position' && call[3] === '4'));
    assert.ok(io.calls.some(call => call[0] === 'set' && call[1] === uid && call[2] === 'role' && call[3] === '2'));
    batch.status = 'interrupted';
    const continuation = await summaryContinuation(batch, io.stored, content);
    assert.equal(continuation.values.order, 42);
    assert.equal(continuation.values.depth, 7);
    assert.equal(continuation.values.position, 4);
    assert.equal(continuation.values.role, 2);
    const outletTemplate = activationTemplate(g, built.state, null,
        { order: 42, depth: 7, position: 7, outletName: 'npc' });
    assert.equal(outletTemplate.entry.position, 7);
    assert.equal(outletTemplate.entry.outletName, 'npc');
    assert.equal(Object.hasOwn(outletTemplate.placement, 'role'), false);
    data.entries[2].probability = 80;
    assert.deepEqual(activationConflictFields(g, placement), ['probability']);
    assert.throws(() => activationTemplate(g, built.state, null, placement), /Conflicting activation settings/);
});

test('copy-on-write creates and activates a summary before disabling sources and uses ordered undo', async () => {
    const data = fixture(), io = fakeIO(data), prepared = await preparation(data);
    const originalProfile = structuredClone(data.entries[0]), unrelated = structuredClone(data.entries[4]);
    const { uid } = await applySummary({ batch: prepared.batch, name: 'Lena', state: prepared.state,
        content: prepared.content, template: prepared.template, data, io });
    assert.equal(prepared.batch.status, 'complete');
    assert.equal(io.stored.entries[uid].disable, false);
    assert.equal(io.stored.entries[uid].comment, summaryComment('Lena'));
    assert.match(io.stored.entries[uid].content, /^<npc_update /);
    assert.equal(io.stored.entries[1].disable, true);
    assert.equal(io.stored.entries[2].disable, true);
    assert.deepEqual(io.stored.entries[0], originalProfile);
    assert.deepEqual(io.stored.entries[4], unrelated);
    assert.equal(io.calls.find(call => call[0] === 'create')[1], uid);
    const writes = io.calls.filter(call => call[0] === 'set');
    assert.deepEqual(writes.slice(0, 5).map(call => [call[1], call[2]]), [
        [uid, 'disable'], [uid, 'content'], [uid, 'comment'], [uid, 'key'], [uid, 'disable'],
    ]);
    assert.equal(writes[0][3], 'true');
    assert.equal(writes[4][3], 'false');
    assert.ok(writes.slice(5).every(call => call[2] === 'disable' && call[3] === 'true'));
    assert.doesNotMatch(canonical(prepared.batch), /Lena|Marcus|trust|npc_update|Original profile/);
    assert.equal(group(io.stored).summaries[0].entry.uid, uid);
    assert.equal(group(io.stored).rows.length, 0);
    const items = await restorableSummary(prepared.batch, io.stored, [prepared.batch]);
    assert.equal(items.length, prepared.batch.items.length);
    await undoSummary({ batch: prepared.batch, items, data: io.stored, io });
    assert.equal(io.stored.entries[uid].disable, true);
    assert.equal(io.stored.entries[1].disable, false);
    assert.equal(io.stored.entries[2].disable, false);
    assert.equal(group(io.stored).summaries.length, 0);
});
test('a later compaction replaces the previous summary and restores only the latest batch', async () => {
    const data = fixture(), io = fakeIO(data), first = await preparation(data);
    await applySummary({ batch: first.batch, name: 'Lena', state: first.state, content: first.content,
        template: first.template, data, io });
    const firstUid = first.batch.summaryUid, firstSource = structuredClone(io.stored.entries[1]);
    io.stored.entries[6] = entry(6, block(stamp(3), relationships('stable')));
    const second = await preparation(io.stored);
    await applySummary({ batch: second.batch, name: 'Lena', state: second.state, content: second.content,
        template: second.template, data: io.stored, io });
    const secondUid = second.batch.summaryUid;
    assert.notEqual(secondUid, firstUid);
    assert.equal(io.stored.entries[firstUid].disable, true);
    assert.equal(io.stored.entries[6].disable, true);
    assert.equal(io.stored.entries[secondUid].disable, false);
    assert.deepEqual(io.stored.entries[1], firstSource);
    assert.equal(group(io.stored).summaries.length, 1);
    assert.equal(group(io.stored).summaries[0].entry.uid, secondUid);
    const log = { history: [first.batch, second.batch], persist() {} };
    await invalidateEdited(log, 'Book', io.stored);
    assert.equal(first.batch.items[0].status, 'superseded');
    assert.equal(unresolvedSummaryBatches(log.history, 'Book').length, 0);
    assert.equal((await restorableSummary(first.batch, io.stored, [first.batch, second.batch])).length, 0);
    const migrated = structuredClone(io.stored);
    const editedLog = { history: structuredClone(log.history), persist() {} };
    for (const row of Object.values(migrated.entries)) row.depth = 7;
    await invalidateEdited(editedLog, 'Book', migrated);
    assert.deepEqual(unresolvedSummaryBatches(editedLog.history, 'Book', migrated), []);
    migrated.entries[secondUid].disable = true;
    assert.equal(unresolvedSummaryBatches(editedLog.history, 'Book', migrated).length, 1);
    const items = await restorableSummary(second.batch, io.stored, [first.batch, second.batch]);
    assert.equal(items.length, second.batch.items.length);
    await undoSummary({ batch: second.batch, items, data: io.stored, io });
    assert.equal(io.stored.entries[secondUid].disable, true);
    assert.equal(io.stored.entries[firstUid].disable, false);
    assert.equal(io.stored.entries[6].disable, false);
    assert.deepEqual(io.stored.entries[1], firstSource);
});
test('resume can allocate once only if creation was never dispatched', async () => {
    for (const dispatched of [true, false]) {
        const data = fixture(), io = fakeIO(data), prepared = await preparation(data);
        const method = dispatched ? 'create' : 'check', original = io[method];
        io[method] = async () => { throw Error('Offline'); };
        await assert.rejects(applySummary({ ...prepared, name: 'Lena', data, io }), /Offline/);
        io[method] = original;
        const attempt = resumeSummary({ batch: prepared.batch, draft: prepared.content, data, io });
        if (dispatched) await assert.rejects(attempt);
        else await attempt;
        assert.equal(io.calls.filter(call => call[0] === 'create').length, dispatched ? 0 : 1);
    }
});

test('boolean recursion settings use numeric destination levels without NaN', async () => {
    for (const enabled of [false, true]) {
        const data = fixture();
        for (const uid of [1, 2]) data.entries[uid].delayUntilRecursion = enabled;
        const prepared = await preparation(data), io = fakeIO(data), create = io.create;
        io.create = async (...args) => {
            const result = await create(...args);
            result.data.entries[result.uid].delayUntilRecursion = io.stored.entries[result.uid].delayUntilRecursion = 0;
            return result;
        };
        const { uid } = await applySummary({ ...prepared, name: 'Lena', data, io });
        assert.equal(io.stored.entries[uid].delayUntilRecursion, Number(enabled));
        assert.equal(io.stored.entries[1].delayUntilRecursion, enabled);
    }
});

test('recover a persisted null only for an exact interrupted zero to false conversion', async () => {
    const data = fixture();
    for (const uid of [1, 2]) data.entries[uid].delayUntilRecursion = false;
    const prepared = await preparation(data), io = fakeIO(data);
    io.failWhen = (_, field) => field === 'delayUntilRecursion';
    await assert.rejects(applySummary({ ...prepared, name: 'Lena', data, io }), /Injected/);
    const { batch } = prepared, item = batch.items[0], entry = io.stored.entries[item.uid];
    entry.delayUntilRecursion = null;
    item.beforeWrite = await hash({ ...entry, delayUntilRecursion: 0 });
    item.afterWrite = await hash({ ...entry, delayUntilRecursion: false });
    const changed = structuredClone(io.stored);
    changed.entries[item.uid].comment += 'edited';
    await assert.rejects(summaryContinuation(batch, changed));
    await resumeSummary({ batch, data: io.stored, io });
    assert.equal(batch.status, 'complete');
    assert.equal(entry.disable, false);
    assert.equal(entry.delayUntilRecursion, null);
    assert.equal(io.calls.filter(call => call[0] === 'create').length, 1);
});

test('recover numeric timers stored as text and keep zero timers off', async () => {
    for (const sticky of [0, 7]) {
        const data = fixture();
        for (const uid of [1, 2]) Object.assign(data.entries[uid], { sticky, cooldown: 0, delay: 3 });
        const prepared = await preparation(data), io = fakeIO(data);
        io.failWhen = (_, field) => field === 'sticky';
        await assert.rejects(applySummary({ ...prepared, name: 'Lena', data, io }), /Injected/);
        const { batch } = prepared, item = batch.items[0], entry = io.stored.entries[item.uid];
        Object.assign(entry, { sticky: String(sticky), cooldown: null, delay: null });
        item.beforeWrite = await hash({ ...entry, sticky: null });
        item.afterWrite = await hash({ ...entry, sticky });
        const changed = structuredClone(io.stored);
        changed.entries[item.uid].key.push('unapproved');
        await assert.rejects(summaryContinuation(batch, changed));
        io.failWhen = null;
        await resumeSummary({ batch, data: io.stored, io });
        assert.equal(entry.sticky, sticky ? '7' : '');
        assert.equal(entry.cooldown, null);
        assert.equal(entry.delay, '3');
        assert.equal(entry.disable, false);
        assert.equal(io.stored.entries[1].sticky, sticky);
    }
});

test('a separately approved copy preserves the inactive entry and rejects changed sources', async () => {
    const data = fixture();
    for (const uid of [1, 2]) data.entries[uid].sticky = 4;
    const prepared = await preparation(data), io = fakeIO(data);
    io.failWhen = (_, field) => field === 'sticky';
    await assert.rejects(applySummary({ ...prepared, name: 'Lena', data, io }));
    const prior = prepared.batch, entry = io.stored.entries[prior.summaryUid];
    entry.sticky = 'unexpected';
    const original = structuredClone(entry);
    const changed = structuredClone(io.stored);
    changed.entries[1].comment += 'edit';
    await assert.rejects(replacementPlan(prior, changed));
    const plan = await replacementPlan(prior, io.stored);
    const next = await createSummaryBatch({ book: 'Book' }, plan.group, plan.state, plan.content, plan.template);
    io.failWhen = null;
    const create = io.create;
    io.create = async (...args) => {
        const result = await create(...args);
        result.data.entries[result.uid].sticky = io.stored.entries[result.uid].sticky = null;
        return result;
    };
    await applySummary({ ...plan, batch: next, data: io.stored, io });
    assert.deepEqual(io.stored.entries[prior.summaryUid], original);
    assert.equal(io.stored.entries[next.summaryUid].content, prepared.content);
    assert.equal(io.stored.entries[next.summaryUid].disable, false);
});

test('resume every field boundary before dispatch or after an unacknowledged save without duplicating writes', async () => {
    for (const landed of [true, false]) for (let stop = 1; stop <= 7; stop++) {
        const data = fixture(), io = fakeIO(data), prepared = await preparation(data);
        const set = io.set;
        let writes = 0;
        io.set = async (...args) => {
            const interrupt = ++writes === stop;
            if (!interrupt || landed) await set(...args);
            if (interrupt) throw Error('Disconnected');
        };
        await assert.rejects(applySummary({ ...prepared, name: 'Lena', data, io }), /Disconnected/);
        const batch = JSON.parse(JSON.stringify(prepared.batch));
        const draft = io.stored.entries[batch.summaryUid].content ? null : prepared.content;
        await resumeSummary({ batch, data: structuredClone(io.stored), draft, io });
        assert.equal(io.calls.filter(call => call[0] === 'create').length, 1);
        assert.equal(io.calls.filter(call => call[0] === 'set').length, 7);
        assert.equal(batch.status, 'complete');
        assert.equal((await restorableSummary(batch, io.stored, [batch])).length, 3);
        assert.equal(io.stored.entries[batch.summaryUid].content, prepared.content);
        assert.doesNotMatch(canonical(batch), /Lena|Marcus|trust|npc_update/);
    }
});

test('resume refuses modified checkpoints, unrelated edits and interrupted undo', async () => {
    const data = fixture(), io = fakeIO(data), prepared = await preparation(data);
    io.failWhen = (_, field) => field === 'content';
    await assert.rejects(applySummary({ ...prepared, name: 'Lena', data, io }));
    const { batch, content } = prepared;
    const before = io.calls.length;
    for (const edit of [book => book.entries[0].comment += 'x', book => book.entries[1].disable = true,
        book => book.entries[batch.summaryUid].key.push('External'), book => delete book.entries[batch.summaryUid]]) {
        const changed = structuredClone(io.stored);
        edit(changed);
        await assert.rejects(resumeSummary({ batch, data: changed, draft: content, io }));
    }
    await assert.rejects(resumeSummary({ batch, data: io.stored, draft: content + 'changed', io }));
    await assert.rejects(resumeSummary({ batch: { ...batch, undoStarted: true }, data: io.stored, draft: content, io }));
    assert.equal(io.calls.length, before);
});

test('older interrupted saves can reuse exact validated text already present on disk', async () => {
    const data = fixture(), io = fakeIO(data), prepared = await preparation(data);
    io.failWhen = (_, field) => field === 'comment';
    await assert.rejects(applySummary({ ...prepared, name: 'Lena', data, io }));
    const { batch } = prepared;
    delete batch.baseline;
    delete batch.winnerIds;
    delete batch.items[0].beforeWrite;
    delete batch.items[0].afterWrite;
    const changed = structuredClone(io.stored);
    changed.entries[batch.summaryUid].content += 'edited';
    await assert.rejects(summaryContinuation(batch, changed));
    io.failWhen = null;
    await resumeSummary({ batch, data: io.stored, io });
    assert.equal(batch.status, 'complete');
    assert.equal(io.calls.filter(call => call[2] === 'content').length, 1);
});

test('an unfinished summary can be left inactive only with intact originals', async () => {
    const data = fixture(), io = fakeIO(data), { batch, state, content, template } = await preparation(data);
    io.failWhen = (_, field) => field === 'content';
    await assert.rejects(applySummary({ batch, name: 'Lena', state, content, template, data, io }), /Injected/);
    const inspect = () => inspectSummaryBatch(batch, io.stored);
    assert.equal(batch.items[0].field, 'content');
    assert.equal((await inspect()).canKeep, true);
    const entry = io.stored.entries[batch.summaryUid];
    entry.disable = false;
    assert.equal((await inspect()).canKeep, false);
    entry.disable = true;
    io.stored.entries[1].comment += ' edited';
    assert.deepEqual((await inspect()).changed, [1]);
    assert.equal((await inspect()).canKeep, false);
    delete io.stored.entries[batch.summaryUid];
    assert.equal((await inspect()).state, 'missing');
});

test('interruption after activation never auto-restores a partial summary batch', async () => {
    const data = fixture(), io = fakeIO(data), prepared = await preparation(data);
    io.failWhen = (uid, field, value) => uid === 2 && field === 'disable' && value === 'true';
    await assert.rejects(applySummary({ batch: prepared.batch, name: 'Lena', state: prepared.state,
        content: prepared.content, template: prepared.template, data, io }), /Injected/);
    const uid = prepared.batch.summaryUid;
    assert.equal(prepared.batch.status, 'interrupted');
    assert.equal(io.stored.entries[uid].disable, false);
    assert.equal(io.stored.entries[1].disable, true);
    assert.equal(io.stored.entries[2].disable, false);
    assert.equal((await restorableSummary(prepared.batch, io.stored, [prepared.batch])).length, 0);
});
test('interrupted ordered undo keeps an active baseline and blocks writes until manual resolution', async () => {
    const data = fixture(), io = fakeIO(data), prepared = await preparation(data);
    await applySummary({ batch: prepared.batch, name: 'Lena', state: prepared.state, content: prepared.content,
        template: prepared.template, data, io });
    const uid = prepared.batch.summaryUid;
    const items = await restorableSummary(prepared.batch, io.stored, [prepared.batch]);
    assert.equal(items.length, prepared.batch.items.length);
    io.failWhen = (target, field, value) => target === 2 && field === 'disable' && value === 'false';
    await assert.rejects(undoSummary({ batch: prepared.batch, items, data: io.stored, io }), /Injected/);
    assert.equal(io.stored.entries[uid].disable, false);
    assert.equal(io.stored.entries[1].disable, false);
    assert.equal(io.stored.entries[2].disable, true);
    assert.equal(prepared.batch.status, 'interrupted');
    assert.equal(unresolvedSummaryBatches([prepared.batch], 'Book').length, 1);
    assert.equal((await restorableSummary(prepared.batch, io.stored, [prepared.batch])).length, 0);
    resolveSummaryBatch(prepared.batch, { history: [prepared.batch], persist() {} });
    assert.equal(unresolvedSummaryBatches([prepared.batch], 'Book').length, 0);
    assert.equal((await restorableSummary(prepared.batch, io.stored, [prepared.batch])).length, 0);
});
test('history ownership accepts verified summary state and revokes it after manual edits', async () => {
    const data = fixture(), io = fakeIO(data), prepared = await preparation(data);
    await applySummary({ batch: prepared.batch, name: 'Lena', state: prepared.state, content: prepared.content,
        template: prepared.template, data, io });
    const log = { history: [prepared.batch], persist() {} };
    await invalidateEdited(log, 'Book', io.stored);
    assert.ok(prepared.batch.items.every(item => item.status === 'verified'));
    io.stored.entries[prepared.batch.summaryUid].content += '\nManual edit';
    await invalidateEdited(log, 'Book', io.stored);
    assert.equal(prepared.batch.items[0].status, 'changed externally');
    assert.equal((await restorableSummary(prepared.batch, io.stored, [prepared.batch])).length, 0);
});
test('a host UID mismatch is recorded and stopped before field writes', async () => {
    const data = fixture(), io = fakeIO(data), prepared = await preparation(data);
    const create = io.create;
    io.create = async (before, allocated) => {
        const created = await create(before, allocated);
        created.data.entries[created.uid].uid = 999;
        io.stored.entries[created.uid].uid = 999;
        return created;
    };
    await assert.rejects(applySummary({ batch: prepared.batch, name: 'Lena', state: prepared.state,
        content: prepared.content, template: prepared.template, data, io }), /defaults or UID/);
    assert.equal(prepared.batch.summaryUid, 5);
    assert.equal(prepared.batch.status, 'interrupted');
    assert.equal(io.calls.filter(call => call[0] === 'set').length, 0);
});
test('post-write verification rejects a stale host cache', async () => {
    const data = fixture(), expected = structuredClone(data), stale = structuredClone(data);
    stale.entries[1].comment = 'Stale cache';
    const io = hostIO({ context: () => ({ loadWorldInfo: async () => stale }), scope: { book: 'Book' },
        guard() {}, persist() {}, progress() {}, read: async () => structuredClone(expected), wait: async () => {} });
    await assert.rejects(io.verify(expected), /cache differs/);
});
test('allocated UID is journaled before create verification can fail', async () => {
    const data = fixture(), stored = structuredClone(data), prepared = await preparation(data), writes = [];
    const context = () => ({ loadWorldInfo: async () => structuredClone(stored), SlashCommandParser: { commands: {
        createentry: { callback: async () => {
            stored.entries[5] = { uid: 5, content: '', disable: false, key: [], comment: '' };
            writes.push('create');
            return '5';
        } },
        setentryfield: { callback: async () => { writes.push('set'); } },
    } } });
    const io = hostIO({ context, scope: { book: 'Book' }, guard() {}, persist() {}, progress() {},
        read: async () => structuredClone(stored), wait: async () => { throw Error('verification stopped'); } });
    await assert.rejects(applySummary({ batch: prepared.batch, name: 'Lena', state: prepared.state,
        content: prepared.content, template: prepared.template, data, io }), /verification stopped/);
    assert.equal(prepared.batch.summaryUid, 5);
    assert.equal(prepared.batch.items[0].status, 'creating');
    assert.equal(prepared.batch.status, 'interrupted');
    assert.deepEqual(writes, ['create']);
});
test('host creation honors the configured verification window', async () => {
    const data = fixture(), stored = structuredClone(data);
    const context = () => ({ loadWorldInfo: async () => structuredClone(stored), SlashCommandParser: { commands: {
        createentry: { callback: async () => '5' },
    } } });
    const io = hostIO({ context, scope: { book: 'Book' }, guard() {}, persist() {}, progress() {},
        read: async () => structuredClone(stored), wait: async () => {}, verifyTimeout: .01 });
    await io.check(stored, 'createentry');
    await assert.rejects(io.create(stored), /could not be verified/);
});
test('host creation verifies one new UID and rejects concurrent changes', async () => {
    for (const concurrent of [false, true]) {
        const data = fixture(), stored = structuredClone(data);
        const context = () => ({ loadWorldInfo: async () => structuredClone(stored), SlashCommandParser: { commands: {
            createentry: { callback: async () => {
                if (concurrent) stored.entries[0].comment = 'External edit';
                stored.entries[5] = { uid: 5, content: '', disable: false, key: [], comment: '' };
                return '5';
            } },
            setentryfield: { callback: async () => {} },
        } } });
        const io = hostIO({ context, scope: { book: 'Book' }, guard() {}, persist() {}, progress() {},
            read: async () => structuredClone(stored), wait: async () => {} });
        await io.check(stored, 'createentry');
        if (concurrent) await assert.rejects(io.create(stored), /changed during summary creation/);
        else {
            const created = await io.create(stored);
            assert.equal(created.uid, 5);
            assert.deepEqual(created.data.entries[0], data.entries[0]);
            assert.equal(Object.keys(created.data.entries).length, Object.keys(data.entries).length + 1);
        }
    }
});

test('profile streaming consumes cumulative snapshots and keeps display data separate', async () => {
    const snapshots = [];
    const service = { sendRequest: async () => async function* () {
        const state = { reasoning: 'Synthetic' };
        yield { state, text: '' };
        state.reasoning += ' thoughts';
        yield { state, text: 'a' };
        yield { state, text: 'abc' };
    } };
    const config = { service, profileId: 'p1', maxTokens: 100, timeout: 1 };
    const messages = [{ role: 'user', content: 'Synthetic' }];
    const response = await requestProfile(config, messages, null, event => snapshots.push(event));
    assert.equal(response.text, 'abc');
    assert.deepEqual(snapshots, [
        { reasoning: 'Synthetic', characters: 0 },
        { reasoning: 'Synthetic thoughts', characters: 1 },
        { reasoning: 'Synthetic thoughts', characters: 3 },
    ]);
    service.sendRequest = async () => async function* () { yield { text: 'abc' }; };
    await requestProfile(config, messages, null, event => snapshots.push(event));
    assert.deepEqual(snapshots.at(-1), { reasoning: '', characters: 3 });
});

test('failed or cancelled streams never accept partial output or retry', async () => {
    let calls = 0;
    const service = { sendRequest: async () => {
        calls++;
        return async function* () {
            yield { text: '{"valid":true}' };
            throw Error('Synthetic private data');
        };
    } };
    const config = { service, profileId: 'p1', maxTokens: 100, timeout: 1 };
    const messages = [{ role: 'user', content: 'Synthetic' }];
    await assert.rejects(requestProfile(config, messages, null, () => {}),
        { message: 'Summary connection or response failure' });
    const controller = new AbortController();
    await assert.rejects(requestProfile(config, messages, controller.signal, () => controller.abort()),
        { name: 'AbortError' });
    assert.equal(calls, 2);
});

test('incomplete coverage and malformed JSON require revision before validation', async () => {
    const state = summaryEvidence(group(fixture())).state;
    const complete = proposal(state);
    const missing = JSON.stringify({ ...complete, coverage: complete.coverage.slice(1) });
    assert.throws(() => parseSummaryProposal(missing, state), error =>
        error.message.includes(complete.coverage[0].id));
    for (const draft of [missing, '{"content":"partial']) {
        let retry;
        await assert.rejects(generateSummary(state, {}, null, async () => ({ text: draft })), error => {
            retry = error.retry;
            return retry.action === 'revise' && retry.draft === draft;
        });
        const tasks = [];
        await assert.rejects(retrySummary(state, retry, {}, null, async (_, messages) => {
            const input = JSON.parse(messages[1].content);
            tasks.push(input.task);
            if (tasks.length === 1) {
                assert.equal(input.draft, draft);
                assert.deepEqual(input.state, state);
                return { text: JSON.stringify(complete) };
            }
            return { text: '{"valid":false,"issues":["Still missing"]}' };
        }), error => error.retry.action === 'revise' && error.retry.issues[0] === 'Still missing');
        assert.deepEqual(tasks, ['revise_summary', 'validate_summary']);
    }
});

test('explicit length stop blocks even parseable output and keeps the draft for revision', async () => {
    const state = summaryEvidence(group(fixture())).state;
    const content = JSON.stringify(proposal(state));
    const service = { sendRequest: async () => ({ choices: [{ finish_reason: 'length', message: { content } }] }) };
    await assert.rejects(generateSummary(state, { service, profileId: 'p1', maxTokens: 100, timeout: 1 }, null),
        error => error.retry.action === 'revise' && error.retry.draft === content && /token limit/.test(error.message));
});

test('uncertainty remains blocking and the independent validator sees all review questions', async () => {
    const state = summaryEvidence(group(fixture())).state;
    const questions = ['Synthetic disagreement', 'Missing explanation'];
    let retry;
    await assert.rejects(generateSummary(state, {}, null, async () => ({
        text: JSON.stringify({ ...proposal(state), warnings: questions }),
    })), error => {
        retry = error.retry;
        return retry.action === 'clarify' && error.code === 'SUMMARY_UNCERTAINTY';
    });
    assert.deepEqual(retry.issues, questions);
    retry.reviewQuestions.highlighted = ['update:999'];
    await assert.rejects(retrySummary(state, retry, {}, null, async () => assert.fail()), /no longer available/);
    retry.reviewQuestions.highlighted = ['update:1'];
    const tasks = [];
    await assert.rejects(retrySummary(state, retry, {}, null, async (_, messages) => {
        const input = JSON.parse(messages[1].content);
        tasks.push(input.task);
        assert.deepEqual(input.state, state);
        assert.deepEqual(input.reviewQuestions, { questions, highlighted: ['update:1'] });
        return { text: JSON.stringify(tasks.length === 1 ? proposal(state)
            : { valid: false, issues: ['Still ambiguous'] }) };
    }), error => error.code === 'SUMMARY_VALIDATION_FAILED'
        && error.retry.reviewQuestions.questions.join() === 'Still ambiguous');
    assert.deepEqual(tasks, ['revise_summary', 'validate_summary']);
});

test('only exact current winners must be representable before generation', () => {
    const data = fixture();
    data.entries[1].content = block(stamp(1), relationships('foo;bar'));
    data.entries[2].content = block(stamp(1), relationships('high'));
    const g = group(data);
    const tieId = summaryEvidence(g).state.tieGroups[0].id;
    const choice = { tieId, counterpart: 'Marcus', property: 'trust', uid: 1 };
    const blocked = summaryEvidence(g, undefined, [], [choice]);
    assert.equal(blocked.state, undefined);
    assert.match(blocked.reason, /Update 1.*semicolon/);
    assert.ok(summaryEvidence(g, undefined, [], [{ ...choice, uid: 2 }]).state);
    data.entries[5] = entry(5, block(stamp(2), relationships('changed')));
    assert.equal(summaryEvidence(group(data), undefined, [], [choice]).state.winners[0].later, true);
});

test('manual winners are scoped to a tied field, preserve evidence and reject an incorrect draft', () => {
    const data = fixture();
    data.entries[1].content = block(stamp(1), '- Relationships=\n  - Marcus= trust=low; role=friend\n- Beliefs= Keep one');
    data.entries[2].content = block(stamp(1), '- Relationships=\n  - Marcus= trust=high; role=partner\n- Beliefs= Keep two');
    data.entries[5] = entry(5, block(stamp(1), relationships('medium')));
    const g = group(data);
    const original = summaryEvidence(g).state;
    const choice = { tieId: original.tieGroups[0].id, counterpart: 'Marcus', property: 'trust', uid: 5 };
    const choices = [choice, { ...choice, property: 'role', uid: 1 }];
    const { state } = summaryEvidence(g, undefined, [], choices);
    assert.deepEqual(state.winners.map(w => [w.property, w.uid, w.value, w.later]),
        [['role', 1, 'friend', false], ['trust', 5, 'medium', false]]);
    assert.deepEqual(state.updates, original.updates);
    assert.deepEqual(state.coverageIds, original.coverageIds);
    assert.deepEqual(summaryEvidence(g).state, original);
    assert.deepEqual(summaryEvidence(g, undefined, [], state.winners).state, state);
    assert.throws(() => parseSummaryProposal(JSON.stringify(proposal(state)), state), /selected value/);
    const valid = proposal(state);
    valid.content = block(stamp(1), '- Relationships=\n  - Marcus= trust=medium; role=friend\n- Beliefs= Keep both');
    assert.doesNotThrow(() => parseSummaryProposal(JSON.stringify(valid), state));
    for (const invalid of [[choice, choice], [{ ...choice, uid: 3 }], [{ ...choice, uid: '5' }],
        [{ ...choice, property: 'missing' }], [{ ...choice, tieId: 'stale' }]]) {
        assert.match(summaryEvidence(g, undefined, [], invalid).reason, /winning update/);
    }
    data.entries[6] = entry(6, block(stamp(2), '- Relationships=\n  - Marcus= trust=changed'));
    const later = summaryEvidence(group(data), undefined, [], choices).state;
    assert.deepEqual(later.winners.map(w => w.later), [false, true]);
    valid.coverage = proposal(later).coverage;
    valid.content = block(stamp(2), '- Relationships=\n  - Marcus= trust=changed; role=friend');
    assert.doesNotThrow(() => parseSummaryProposal(JSON.stringify(valid), later));
});

test('one UID with two conflicting values cannot resolve its own tie', () => {
    const data = fixture();
    data.entries[1].content = block(stamp(1), relationships('low')) + '\n' + block(stamp(1), relationships('high'));
    const g = group(data);
    const choice = { tieId: g.tieGroups[0].id, counterpart: 'Marcus', property: 'trust', uid: 1 };
    assert.match(summaryEvidence(g, undefined, [], [choice]).reason, /winning update/);
});

test('open outcomes need individual evidence in the approved validation request', async () => {
    const data = fixture();
    data.entries[1].content = block(stamp(1), relationships('low') + '\n- Goals= Enter the regatta');
    data.entries[2].content = block(stamp(2), relationships('high') + '\n- Background= Requested a berth');
    const state = summaryEvidence(group(data)).state;
    const draft = { ...proposal(state),
        content: block(stamp(2), relationships('high') + '\n- Goals= Enter the regatta\n- Background= Requested a berth'),
        warnings: ['update:1: Race outcome unknown', 'update:2: Berth availability unknown'] };
    draft.coverage[0].disposition = 'preserved';
    const checks = ['Enter the regatta', 'Requested a berth'].map((quote, index) => ({ index, kind: 'open_story', quote }));
    const run = async answer => {
        let calls = 0;
        try {
            return await generateSummary(state, {}, null, async (_, messages) => {
                calls++;
                if (calls === 1) return JSON.stringify(draft);
                const input = JSON.parse(messages[1].content);
                assert.equal(input.task, 'validate_summary');
                assert.deepEqual(input.proposal, draft);
                assert.match(messages[0].content, /Missing closure alone/);
                return JSON.stringify(answer);
            });
        } finally { assert.equal(calls, 2); }
    };
    const accepted = await run({ valid: true, issues: [], openThreads: checks });
    assert.equal(accepted.content, draft.content);
    assert.deepEqual(accepted.warnings, []);
    assert.deepEqual(accepted.openThreads.map(item => item.question), draft.warnings);
    for (const openThreads of [undefined, [], [checks[0]], [checks[0], checks[0]],
        [checks[0], { ...checks[1], quote: 'Invented passage' }],
        [checks[0], { ...checks[1], kind: 'conflict' }]]) {
        await assert.rejects(run({ valid: true, issues: [], openThreads }),
            error => error.retry.action === 'validate' && error.message.includes('every open story question'));
    }
    await assert.rejects(run({ valid: false, issues: ['Unsupported outcome'], openThreads: [] }),
        error => error.retry.action === 'clarify' && error.retry.issues[0] === 'Unsupported outcome');
});

test('open story review cannot override an unresolved tie, missing coverage or invalid source', async () => {
    const data = fixture();
    data.entries[2].content = block(stamp(1), relationships('high'));
    const tied = summaryEvidence(group(data)).state;
    const regular = summaryEvidence(group(fixture())).state;
    for (const [state, draft] of [
        [tied, { ...proposal(tied), warnings: ['update:1: unresolved'] }],
        [regular, { ...proposal(regular), warnings: ['update:999: unknown'] }],
        [regular, { ...proposal(regular), warnings: ['update:1: open'], coverage: [] }],
    ]) {
        let calls = 0;
        await assert.rejects(generateSummary(state, {}, null, async () => {
            calls++;
            return JSON.stringify(draft);
        }));
        assert.equal(calls, 1);
    }
});

test('history distinguishes exact active copies from divergent summaries and edited inactive originals', async () => {
    const data = fixture(), io = fakeIO(data), prepared = await preparation(data);
    const { batch, state, content, template } = prepared;
    await applySummary({ batch, name: 'Lena', state, content, template, data, io });
    const saved = io.stored, created = saved.entries[batch.summaryUid];
    saved.entries[999] = { ...created, uid: 999 };
    created.disable = true;
    batch.status = 'interrupted';
    for (const item of batch.items) item.status = item.operation === 'create' ? 'writing' : 'pending';
    const before = structuredClone(saved);
    const report = await inspectSummaryBatch(batch, saved);
    assert.deepEqual(report.comparison.summaries, [{ uid: 999, exact: true }]);
    assert.equal(report.comparison.unchanged, 2);
    assert.ok(report.comparison.draftMatches && !report.canKeep && !report.canReview);
    assert.deepEqual(saved, before);
    saved.entries[999].content += '\n';
    saved.entries[1].comment += ' edited';
    const changed = await inspectSummaryBatch(batch, saved);
    assert.equal(changed.comparison.unchanged, 1);
    assert.deepEqual(changed.comparison.summaries, [{ uid: 999, exact: false }]);
});

test('post-save edits revoke undo without reopening a structurally intact completed summary', async () => {
    const data = fixture(), io = fakeIO(data), prepared = await preparation(data);
    const { batch, state, content, template } = prepared;
    await applySummary({ batch, name: 'Lena', state, content, template, data, io });
    const saved = io.stored, summary = saved.entries[batch.summaryUid];
    const log = { history: [batch], persist() {} };
    const pending = () => unresolvedSummaryBatches(structuredClone(log.history), 'Book', saved).length;
    summary.order = 321;
    await invalidateEdited(log, 'Book', saved);
    assert.deepEqual(batch.items.map(i => i.status), ['changed externally', 'verified', 'verified']);
    assert.equal(pending(), 0);
    assert.equal(unresolvedSummaryBatches(log.history, 'Book').length, 1);
    summary.content = block(stamp(2), relationships('manually revised'));
    saved.entries[1].depth = 8;
    await invalidateEdited(log, 'Book', saved);
    assert.equal(pending(), 0);
    assert.deepEqual(await restorableSummary(batch, saved, log.history), []);
    for (const status of ['interrupted', 'creating', 'activated', 'restoring']) {
        batch.status = status;
        assert.equal(pending(), 1);
    }
    batch.status = 'complete';
    for (const change of [{ disable: true }, { uid: 42 }, { content: 'invalid' },
        { comment: 'unrelated' }, { comment: summaryComment('Other'), content: block(stamp(2), relationships(), 'Other') }]) {
        saved.entries[batch.summaryUid] = { ...summary, ...change };
        assert.equal(pending(), 1);
    }
    saved.entries[batch.summaryUid] = summary;
    saved.entries[1].disable = false;
    assert.equal(pending(), 1);
    saved.entries[1].disable = true;
    saved.entries[99] = { ...summary, uid: 99 };
    assert.equal(pending(), 1);
    delete saved.entries[99];
    delete saved.entries[2];
    assert.equal(pending(), 1);
});
