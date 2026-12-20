import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, canonical } from '../analysis.js';
import { evidence } from '../decision.js';
import { activationTemplate, applySummary, createSummaryBatch, summaryGroup, summaryIdentityProblem,
    summaryScanProblem } from '../summary-workflow.js';
import { generationMessages, malformedRawTargets, parseSummaryProposal, summaryEvidence,
    validateSummaryContent, validationMessages } from '../summary.js';

const stamp = minute => '2025-07-12T10:' + String(minute).padStart(2, '0');
const malformedBody = '- Relationships=\n  - Marcus= role=partner; trust=low\n  - broken row\n'
    + '- Beliefs= Keep this qualification';
const cleanBody = trust => '- Relationships=\n  - Marcus= role=partner; trust=' + trust
    + '\n- Beliefs= Preserved qualification';
const block = (timestamp, body = cleanBody('high')) =>
    '<npc_update name="Lena" timestamp="' + timestamp + '">\n' + body + '\n</npc_update>';
const entry = (uid, content) => ({ uid, content, disable: false, key: ['Lena'],
    comment: uid ? 'Update #' + uid + ' for Lena' : 'Profile' });
const fixture = () => ({ entries: {
    0: entry(0, '<npc name="Lena">Synthetic profile</npc>'),
    1: entry(1, block(stamp(1), malformedBody)),
    2: entry(2, block(stamp(2))),
} });
const group = data => analyze(data, 0).groups.find(candidate => candidate.name === 'Lena');
const row = (group, uid) => group.rows.find(candidate => candidate.entry.uid === uid);
const approval = (target, extra = {}) => ({ kind: 'malformed-raw', uid: target.uid,
    blockId: target.blockId, confirmed: true, issues: structuredClone(target.issues), ...extra });
const outputBlock = state => block(state.output.timestamp, cleanBody('high'));
const proposal = state => ({ content: outputBlock(state), warnings: [],
    coverage: state.coverageIds.map(id => ({ id, disposition: 'preserved', reason: 'Synthetic evidence' })) });
const overrideFor = (group, uid = 1, blockId = uid + ':0') => {
    const target = malformedRawTargets(group).find(candidate => candidate.uid === uid
        && candidate.blockId === blockId);
    assert.ok(target, 'Missing synthetic malformed target ' + blockId);
    return approval(target);
};

test('malformed raw targets are deterministic and remain fatal without explicit approval', () => {
    const data = fixture(), scan = analyze(data, 0), g = scan.groups.find(candidate => candidate.name === 'Lena');
    const targets = malformedRawTargets(g);
    assert.equal(targets.length, 1);
    assert.equal(targets[0].uid, 1);
    assert.equal(targets[0].blockId, '1:0');
    assert.ok(targets[0].issues.length > 0);
    assert.ok(targets[0].issues.every(issue => issue.code === 'malformed-relationship'));
    assert.deepEqual(malformedRawTargets(g), targets);
    assert.match(summaryEvidence(g).reason, /Malformed relationship/);
    assert.match(summaryScanProblem(scan), /Malformed relationship/);
    assert.equal(evidence(g, row(g, 1), [1]), null);
    assert.ok(row(g, 1).protections.some(protection => protection.code === 'malformed-relationship'
        && protection.blocksAssessment && protection.blocksWrite));
});

test('an approved malformed block is carried whole and raw without mutating normal analysis', () => {
    const data = fixture(), scan = analyze(data, 0), g = scan.groups.find(candidate => candidate.name === 'Lena');
    const source = g.blocks.find(candidate => candidate.blockId === '1:0');
    const originalFacts = source.facts.size, originalProtections = canonical(row(g, 1).protections);
    assert.ok(originalFacts > 0, 'The fixture must contain clear properties beside the malformed row');
    const built = summaryEvidence(g, Infinity, [overrideFor(g)]);
    assert.ok(built.state, built.reason);
    assert.equal(built.rawOverrides.length, 1);
    assert.deepEqual(built.state.approvedRawOverrides,
        [{ kind: 'malformed-raw', uid: 1, blockId: '1:0', confirmed: true }]);
    assert.equal(Object.hasOwn(built.state.approvedRawOverrides[0], 'issues'), false);
    assert.ok(built.rawOverrides[0].issues.length > 0);
    assert.equal(built.rawOverrides[0].kind, 'malformed-raw');
    assert.equal(built.rawOverrides[0].confirmed, true);
    const flagged = built.state.updates.find(update => update.uid === 1);
    assert.equal(flagged.content, data.entries[1].content);
    assert.equal(flagged.unparsed, true);
    const issue = flagged.issues.find(candidate => candidate.code === 'malformed-relationship');
    assert.equal(issue.category, 'content-boundary');
    assert.equal(issue.carryable, true);
    assert.equal(issue.summaryDisposition, 'carry-raw');
    assert.equal(issue.originalCategory, 'structure');
    assert.equal(issue.originalDisposition, 'block');
    assert.deepEqual(issue.rawOverride, { kind: 'malformed-raw', uid: 1, blockId: '1:0', confirmed: true });
    assert.equal(flagged.content.slice(issue.start, issue.end),
        source.segments[issue.segmentIndex].raw);
    assert.ok(!Object.hasOwn(built.state, 'current'));
    assert.equal(source.facts.size, originalFacts);
    assert.equal(source.issues.find(candidate => candidate.code === 'malformed-relationship').category, 'structure');
    assert.equal(canonical(row(g, 1).protections), originalProtections);
    assert.match(summaryEvidence(g).reason, /Malformed relationship/);
    assert.match(summaryScanProblem(scan), /Malformed relationship/);
    assert.equal(evidence(g, row(g, 1), [1]), null);
    const rebuilt = summaryEvidence(g, Infinity, built.rawOverrides);
    assert.ok(rebuilt.state, rebuilt.reason);
    assert.equal(canonical(rebuilt.state), canonical(built.state));
});

test('raw issue offsets and content remain exact for one block in a multi-block entry', () => {
    const data = fixture();
    data.entries[1].content = block(stamp(1), malformedBody) + '\n' + block(stamp(2), cleanBody('medium'));
    data.entries[2].content = block(stamp(3));
    const g = group(data), built = summaryEvidence(g, Infinity, [overrideFor(g)]);
    assert.ok(built.state, built.reason);
    const source = g.blocks.find(candidate => candidate.blockId === '1:0');
    const sourceIssue = source.issues.find(candidate => candidate.code === 'malformed-relationship');
    const flagged = built.state.updates.find(update => update.issues?.some(issue => issue.rawOverride));
    const packet = flagged.issues.find(issue => issue.rawOverride);
    assert.equal(flagged.content, source.content);
    assert.notEqual(flagged.content, data.entries[1].content);
    assert.equal(packet.blockId, '1:0');
    assert.equal(packet.offsetBase, 'block');
    assert.equal(packet.start, sourceIssue.start - source.start);
    assert.equal(packet.end, sourceIssue.end - source.start);
    assert.equal(flagged.content.slice(packet.start, packet.end), source.segments[sourceIssue.segmentIndex].raw);
    assert.equal(source.segments.map(segment => segment.raw).join(''), source.content);
    assert.deepEqual(built.state.coverageIds, ['profile', 'update:1', 'update:2']);
    assert.deepEqual(Object.keys(built.state.approvedRawOverrides[0]).sort(),
        ['blockId', 'confirmed', 'kind', 'uid']);
    assert.doesNotThrow(() => parseSummaryProposal(JSON.stringify(proposal(built.state)), built.state));
});

test('each malformed block needs its own approval and multiple blocks can be approved together', () => {
    const data = fixture();
    data.entries[1].content = block(stamp(1), malformedBody) + '\n'
        + block(stamp(2), malformedBody.replace('trust=low', 'trust=medium'));
    data.entries[2].content = block(stamp(3));
    const g = group(data), targets = malformedRawTargets(g);
    assert.deepEqual(targets.map(target => target.blockId), ['1:0', '1:1']);
    const partial = summaryEvidence(g, Infinity, [approval(targets[0])]);
    assert.match(partial.reason, /Malformed relationship/);
    const built = summaryEvidence(g, Infinity, targets.map(approval));
    assert.ok(built.state, built.reason);
    assert.equal(built.rawOverrides.length, 2);
    assert.equal(built.state.updates.filter(update => update.unparsed === true).length, 2);
    assert.deepEqual(built.state.coverageIds, ['profile', 'update:1', 'update:2']);
    assert.doesNotThrow(() => parseSummaryProposal(JSON.stringify(proposal(built.state)), built.state));
});

test('other fatal issues remain blockers after a malformed relationship override', () => {
    const data = fixture();
    data.entries[1].content = block(stamp(1), '- Relationships=\n  - Marcus= role=partner\n'
        + '  - broken row\n  - Alex= trust=\n- Beliefs= Keep this qualification');
    const g = group(data), built = summaryEvidence(g, Infinity, [overrideFor(g)]);
    assert.match(built.reason, /Malformed property/);
    const invalid = fixture();
    invalid.entries[2].content = block('2025-07-12T25:02');
    const invalidGroup = group(invalid);
    assert.match(summaryEvidence(invalidGroup, Infinity, [overrideFor(invalidGroup)]).reason,
        /Invalid timestamp/);
});

test('unknown, duplicate, unconfirmed, stale and pre-marked raw approvals fail closed', () => {
    const g = group(fixture()), target = malformedRawTargets(g)[0], valid = approval(target);
    for (const overrides of [
        [null], [{}], [{ ...valid, confirmed: false }], [{ ...valid, uid: 999 }],
        [{ ...valid, blockId: '999:0' }], [{ ...valid, extra: true }], [valid, valid],
    ]) assert.equal(summaryEvidence(g, Infinity, overrides).reason, 'Invalid raw summary override');
    for (const overrides of [null, {}, 'invalid'])
        assert.equal(summaryEvidence(g, Infinity, overrides).reason, 'Invalid raw summary override');
    const staleMessage = approval(target);
    staleMessage.issues[0].message = 'Stale synthetic message';
    assert.match(summaryEvidence(g, Infinity, [staleMessage]).reason,
        /Summary raw override changed\. Generate and approve again\./);
    const staleOffset = approval(target);
    staleOffset.issues[0].start++;
    assert.match(summaryEvidence(g, Infinity, [staleOffset]).reason,
        /Summary raw override changed\. Generate and approve again\./);
    const { issues, ...withoutSignatures } = valid;
    const normalized = summaryEvidence(g, Infinity, [withoutSignatures]);
    assert.ok(normalized.state, normalized.reason);
    assert.deepEqual(normalized.rawOverrides[0].issues, target.issues);
    const marked = group(fixture());
    marked.issues.find(issue => issue.code === 'malformed-relationship').rawOverride = {
        kind: 'malformed-raw', uid: 1, blockId: '1:0', confirmed: true,
    };
    assert.equal(summaryEvidence(marked).reason, 'Invalid raw summary override');
});

test('unmarked or inconsistent raw override metadata is rejected', () => {
    const missing = group(fixture()), target = malformedRawTargets(missing)[0];
    missing.issues = missing.issues.filter(issue => issue.code !== 'malformed-relationship');
    assert.match(summaryEvidence(missing, Infinity, [approval(target)]).reason,
        /Invalid raw summary override|Inconsistent summary issue metadata/);
    const tampered = group(fixture());
    tampered.issues.find(issue => issue.code === 'malformed-relationship').message = 'Tampered synthetic issue';
    const tamperedTarget = malformedRawTargets(tampered)[0];
    assert.match(summaryEvidence(tampered, Infinity, [approval(tamperedTarget)]).reason,
        /Invalid raw summary override|Inconsistent summary issue metadata/);
});

test('raw overrides preserve fatal problem metadata and reject copied pre-markings', () => {
    const problem = group(fixture());
    problem.problem += ' · Invalid timestamp';
    assert.match(summaryEvidence(problem).reason, /Invalid timestamp/);
    assert.match(summaryEvidence(problem, Infinity, [overrideFor(problem)]).reason, /Invalid timestamp/);
    const extra = group(fixture()), original = extra.issues.find(issue => issue.code === 'malformed-relationship');
    extra.summaryBlockers.push({ ...original, code: 'invalid-timestamp', message: 'Invalid timestamp',
        category: 'timestamp', carryable: false, summaryDisposition: 'block' });
    assert.match(summaryEvidence(extra, Infinity, [overrideFor(extra)]).reason,
        /Inconsistent summary issue metadata|Invalid timestamp/);
    const copied = group(fixture());
    copied.rows.find(candidate => candidate.entry.uid === 1).evidenceIssues
        .find(issue => issue.code === 'malformed-relationship').rawOverride = {
            kind: 'malformed-raw', uid: 1, blockId: '1:0', confirmed: true,
        };
    assert.equal(summaryEvidence(copied).reason, 'Invalid raw summary override');
    assert.equal(summaryEvidence(copied, Infinity, [overrideFor(copied)]).reason,
        'Invalid raw summary override');
});

test('book-wide identity problems block an otherwise valid selected summary group', () => {
    const data = fixture();
    data.entries[3] = entry(3, block(stamp(3)).replace('name="Lena"', 'name="Other"'));
    data.entries[3].uid = 99;
    data.entries[4] = entry(4, block(stamp(4)).replace('name="Lena"', 'name="Other"'));
    const scan = analyze(data, 0), selected = scan.groups.find(candidate => candidate.name === 'Lena');
    assert.equal(summaryIdentityProblem(scan), 'Unresolved update identity in this book');
    assert.equal(summaryScanProblem(scan, 'Lena'), 'Unresolved update identity in this book');
    assert.throws(() => summaryGroup(scan, 'Lena'), /Unresolved update identity in this book/);
    const built = summaryEvidence(selected, Infinity, [overrideFor(selected)]);
    assert.ok(built.state, built.reason);
    const clean = analyze(fixture(), 0);
    assert.equal(summaryIdentityProblem(clean), '');
    assert.equal(summaryGroup(clean, 'Lena').name, 'Lena');
});

test('summary scan scope ignores only unrelated NPC evidence', () => {
    const data = fixture();
    data.entries[1].content = block(stamp(1), cleanBody('low'));
    data.entries[3] = entry(3, block(stamp(3), malformedBody).replace('name="Lena"', 'name="Other"'));
    data.entries[4] = entry(4, block(stamp(4)).replace('name="Lena"', 'name="Other"'));
    const scan = analyze(data, 0);
    assert.match(summaryScanProblem(scan), /Malformed relationship/);
    assert.equal(summaryScanProblem(scan, 'Lena'), '');
    assert.equal(summaryScanProblem(scan, 'Other'), 'Other (block 3:0): Malformed relationship');
    assert.equal(summaryScanProblem(scan, 'Missing'), 'Summary evidence unavailable');
});

test('raw overrides require coverage reasons, preserve strict output and reach both prompts', () => {
    const g = group(fixture()), built = summaryEvidence(g, Infinity, [overrideFor(g)]);
    assert.ok(built.state, built.reason);
    const state = built.state, value = proposal(state);
    assert.doesNotThrow(() => parseSummaryProposal(JSON.stringify(value), state));
    for (const disposition of ['preserved', 'superseded']) {
        const missingReason = structuredClone(value);
        const coverage = missingReason.coverage.find(item => item.id === 'update:1');
        coverage.disposition = disposition;
        coverage.reason = '';
        assert.throws(() => parseSummaryProposal(JSON.stringify(missingReason), state), /coverage/);
    }
    const stripped = structuredClone(state), flagged = stripped.updates.find(update => update.uid === 1);
    delete flagged.unparsed;
    flagged.issues = [];
    const strippedValue = proposal(stripped);
    strippedValue.coverage.find(item => item.id === 'update:1').reason = '';
    assert.throws(() => parseSummaryProposal(JSON.stringify(strippedValue), stripped), /coverage/);
    assert.throws(() => validateSummaryContent(block(state.output.timestamp, malformedBody), state.output),
        /Malformed relationship/);
    assert.match(generationMessages(state)[0].content, /approvedRawOverrides/);
    assert.match(generationMessages(state)[0].content, /without guessing/);
    assert.match(validationMessages(state, value)[0].content, /approvedRawOverrides/);
    assert.match(validationMessages(state, value)[0].content, /without treating the override as parsed facts/);
});

test('tied malformed blocks retain raw references and presentation-only tie metadata', () => {
    const data = fixture();
    data.entries[1].content = block(stamp(1), malformedBody);
    data.entries[2].content = block(stamp(1), '- Relationships=\n  - Alex= role=partner');
    const scan = analyze(data, 0), g = scan.groups.find(candidate => candidate.name === 'Lena');
    assert.equal(g.tieGroups.length, 1);
    assert.equal(g.tieGroups[0].status, 'unresolved');
    const built = summaryEvidence(g, Infinity, [overrideFor(g)]);
    assert.ok(built.state, built.reason);
    const tie = built.state.tieGroups[0], member = tie.members.find(candidate => candidate.uid === 1);
    assert.equal(member.complete, false);
    assert.equal(member.unparsed, true);
    const flagged = built.state.updates.find(update => update.uid === 1);
    assert.equal(flagged.blockId, member.blockId);
    assert.equal(flagged.tieId, tie.id);
    assert.equal(flagged.presentationPosition, member.presentationPosition);
    assert.equal(flagged.content, data.entries[1].content);
    for (const tied of tie.members) {
        const update = built.state.updates.find(candidate => candidate.blockId === tied.blockId);
        assert.ok(update);
        assert.equal(update.tieId, tie.id);
        assert.equal(update.presentationPosition, tied.presentationPosition);
        assert.equal(typeof update.content, 'string');
    }
    assert.match(summaryScanProblem(scan), /Malformed relationship/);
    assert.doesNotThrow(() => parseSummaryProposal(JSON.stringify(proposal(built.state)), built.state));
});

test('summary batches journal only sanitized raw approvals and Apply rejects mismatches before I/O', async () => {
    const data = fixture(), g = group(data), built = summaryEvidence(g, Infinity, [overrideFor(g)]);
    assert.ok(built.state, built.reason);
    const state = built.state, content = outputBlock(state), template = activationTemplate(g, state);
    const batch = await createSummaryBatch({ book: 'Synthetic' }, g, state, content, template);
    assert.deepEqual(batch.rawOverrides, [{ kind: 'malformed-raw', uid: 1, blockId: '1:0', confirmed: true }]);
    assert.doesNotMatch(JSON.stringify(batch), /broken row|Keep this qualification|role=partner/);
    const io = new Proxy({}, { get: () => { throw Error('Unexpected write I/O'); } });
    const mismatched = structuredClone(batch);
    mismatched.rawOverrides = [];
    await assert.rejects(applySummary({ batch: mismatched, name: 'Lena', state, content, template, data, io }),
        /Summary raw override changed\. Generate and approve again\./);
    const stripped = structuredClone(state);
    delete stripped.approvedRawOverrides;
    await assert.rejects(applySummary({ batch, name: 'Lena', state: stripped, content, template, data, io }),
        /Summary raw override changed\. Generate and approve again\./);
    const clean = fixture();
    clean.entries[1].content = block(stamp(1), cleanBody('low'));
    const cleanGroup = group(clean), cleanBuilt = summaryEvidence(cleanGroup);
    const cleanTemplate = activationTemplate(cleanGroup, cleanBuilt.state);
    const cleanBatch = await createSummaryBatch({ book: 'Synthetic' }, cleanGroup, cleanBuilt.state,
        outputBlock(cleanBuilt.state), cleanTemplate);
    assert.equal(Object.hasOwn(cleanBatch, 'rawOverrides'), false);
});
