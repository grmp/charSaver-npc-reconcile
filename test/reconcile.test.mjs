import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { analyze, resolveBook, canonical } from '../analysis.js';
import { EVIDENCE_VERSION, assess, evidence, questions, connection, settled } from '../decision.js';
import { exportHistory, hostIO, observe } from '../host.js';
import { apply, assessmentMark, carryDecisions, createBatch, eligible, emptyAssessment, evaluate, Gate, lockChat, needsAssessment, needsAutomaticAssessment, parseAssessment, recordAssessment, restorable, serializeAssessment, chatScanDecision } from '../workflow.js';

const entry = (uid, content, disable = false) => ({ uid, content, disable, key: ['example'], comment: 'Entry ' + uid });
const block = (n, fields = 'trust=high', name = 'Lena') =>
    '<npc_update name="' + name + '" timestamp="2025-07-12T10:' + String(n).padStart(2,'0') +
    '">\n- Relationships=\n  - Marcus= ' + fields + '\n</npc_update>';
const book = (...updates) => ({ entries: Object.fromEntries([entry(0, '<npc name="Lena">Original</npc>'),
    ...updates.map((u,i) => typeof u === 'string' ? entry(i+1,u) : u)].map(e => [e.uid,e])) });
const group = (data, recent = 0) => analyze(data, recent).groups[0];
const candidates = data => group(data).candidates.map(r => r.entry.uid);
const config = { endpoint: 'https://test.invalid/api', key: 'dummy-key', model: 'jev-latest', timeout: 1 };
const answer = (overrides = {}) => ({ ok: true, json: async () => ({ answers: {
    ...Object.fromEntries(Object.keys(questions).map(k => [k,{type:'noul', noul:k === 'fullySuperseded' ? .9 : .1}])),
    ...overrides }, usage: {input_tokens:111, output_tokens:6} }) });
const ok = async () => answer();
const clean = () => book(block(1),block(2),block(3),block(4));

test('selection respects scope, native fallback and unique legacy names', () => {
    const cards = [{name:'A', avatar:'a.png'}], metadata = {characterSaverWorld:'C',world_info:'N'};
    const settings = {lorebookScope:'character',characterLorebooks:{A:'L'}};
    assert.equal(resolveBook({},metadata).book,'C');
    assert.equal(resolveBook({},{world_info:'N'}).book,'N');
    assert.equal(resolveBook(settings,metadata,cards,0).book,'L');
    cards.push({...cards[0]});
    assert.equal(resolveBook(settings,metadata,cards,0).book,'');
    settings.characterLorebooks['avatar:a.png'] = 'X';
    assert.equal(resolveBook(settings,metadata,cards,0).book,'X');
    assert.equal(resolveBook(settings,metadata,cards,0,'M').book,'M');
});
test('newest active blocks and disabled updates', () => {
    const data = clean();
    assert.deepEqual(group(data,2).candidates.map(r=>r.entry.uid),[1,2]);
    data.entries[4].disable = true;
    data.entries[2].disable = true;
    assert.deepEqual(group(data,2).candidates,[]);
    assert.deepEqual(candidates(data),[1]);
    assert.deepEqual(candidates(book(block(1),entry(4,block(2),true))),[]);
});
test('properties, counterparts, mixed attributes and nonchronological UIDs', () => {
    const first = block(1,'role=friend; trust=low\n  - Alex= trust=medium');
    assert.deepEqual(candidates(book(first,block(2))),[]);
    assert.deepEqual(candidates(book(first,block(2,'role=partner; trust=high'))),[]);
    assert.deepEqual(candidates(book(block(3,'role=partner; trust=high\n  - Alex= trust=low'),first)),[2]);
    assert.deepEqual(candidates(book(block(1,'trust=low\n- Goals= survive'),block(2))),[]);
    assert.deepEqual(candidates(book(block(1),block(2,'trust=low','Other'))),[]);
});
test('appended entries are indivisible and naming variants preserve block identity', () => {
    const data = book(block(1)+'\n'+block(2,'role=friend'),block(3));
    data.entries[1].comment = 'Update for Lena';
    data.entries[2].comment = 'Update #3 for Lena';
    assert.deepEqual(candidates(data),[]);
    data.entries[2].content = block(3,'trust=high; role=partner');
    assert.deepEqual(candidates(data),[1]);
    assert.deepEqual(group(data,2).candidates,[]);
});
test('reject invalid dates, missing names, conflicting identities, malformed content', () => {
    for (const bad of [block(1).replace('07-12','02-30'),block(1).replace('10:01','24:01'),
        block(1,'trust=x',''),block(1)+'extra',block(1)+block(3,'trust=x','Other'),block(1,'trust=x; trust=y'),
        block(1).replace('</npc_update>',''),block(1,'trust=x; trust=')])
        assert.equal(analyze(book(bad,block(2)),0).groups.flatMap(g=>g.candidates).length,0);
});
test('assess only relevant active data and validate complete, unrounded noul scores', async () => {
    const g = group(book(block(1),block(2),entry(3,block(3,'trust=hidden'),true),block(4,'trust=secret','Other')));
    const state = evidence(g,g.rows[0],[1]);
    assert.doesNotMatch(JSON.stringify(state), /hidden|secret|Original/);
    assert.equal(Object.hasOwn(state, 'profile'), false);
    const good = await assess(config,state,null,async (_,opts) => {
        assert.doesNotMatch(opts.body,/dummy-key/);
        assert.equal(opts.redirect,'error');
        assert.equal(Object.keys(JSON.parse(opts.body).questions).length,6);
        return answer();
    });
    assert.equal(good.reason,undefined);
    assert.deepEqual(good.usage,[111,6]);
    for (const [k,v] of [['historicalSignificance',.101],['fullySuperseded',.8999999],['continuityRisk',NaN],
        ['relationshipDevelopment',Infinity],['uniqueInformation',-1],['unresolvedConsequences','0.01']])
        assert.ok((await assess(config,state,null,async()=>answer({[k]:{type:'noul',noul:v}}))).reason);
    assert.ok((await assess(config,state,null,async()=>answer({uniqueInformation:undefined}))).reason);
    assert.ok((await assess(config,null,null,ok)).reason);
});
test('failed connections and timeouts protect candidates', async () => {
    assert.throws(()=>connection({...config,endpoint:'http://nonlocal.invalid'}));
    for (const fetcher of [async()=>({ok:false,status:503}),async()=>{throw Error('dummy-key');},
        (_,o)=>new Promise((_,reject)=>o.signal.addEventListener('abort',()=>reject(Error())))]) {
        const d = await assess({...config,timeout:.01},{},null,fetcher);
        assert.ok(d.reason);
        assert.doesNotMatch(JSON.stringify(d),/dummy-key/);
    }
});
test('Assessment receives each active XML block once in story order across interleaved UIDs', async () => {
    const early = block(1,'trust=low').replaceAll('\n','\r\n');
    const middle = block(1,'trust=growing').replace('10:01','10:01:30');
    const late = block(3,'trust=high');
    const current = block(4,'trust=stable');
    const g = group(book(entry(1,current), entry(7,middle), entry(42,late+'\n'+early),
        entry(43,block(2,'trust=disabled'),true), entry(44,block(5,'trust=unrelated','Other'))));
    const requests = [];
    const capture = async (_,opts) => { requests.push(JSON.parse(opts.body)); return answer(); };
    await evaluate(g,g.candidates,config,null,()=>{},()=>{},capture);
    await evaluate(g,g.candidates.filter(r=>r.entry.uid===42),config,null,()=>{},()=>{},capture);
    assert.equal(requests.length,3);
    for (const {state,questions} of requests) {
        assert.deepEqual(state.timeline.map(b=>b.uid),[42,7,42,1]);
        assert.deepEqual(state.timeline.map(b=>b.content),[early,middle,late,current]);
        assert.deepEqual(state.timeline.map(b=>b.timestamp),['10:01','10:01:30','10:03','10:04'].map(t=>'2025-07-12T'+t));
        assert.equal(JSON.stringify(state).match(/<npc_update /g).length,4);
        assert.doesNotMatch(JSON.stringify(state), /disabled|unrelated/);
        for (const q of Object.values(questions)) {
            assert.match(q.instructions,/oldest to newest/);
            assert.match(q.instructions,/candidateUid/);
            assert.match(q.instructions,/proposed_removal/);
            assert.doesNotMatch(q.instructions,/original profile/);
        }
    }
    assert.deepEqual(requests[1].state.timeline.map(b=>b.status),['candidate','proposed_removal','candidate','retain']);
    assert.deepEqual(requests[2].state.timeline.map(b=>b.status),['candidate','retain','candidate','retain']);
    assert.equal(g.blocks[0].content,current);
});
test('invalid story times prevent any assessment request', async () => {
    for (const bad of [block(2).replace('07-12','02-30'),block(2).replace('10:02','24:02')]) {
        const g = group(book(block(1),bad,block(3)));
        let calls = 0;
        await evaluate(g,g.candidates,config,null,()=>{},()=>{},async()=>{ calls++; return answer(); });
        assert.equal(calls,0);
        assert.equal(evidence(g,g.rows[0],[1]),null);
    }
});
test('compatible tied story times retain raw timeline without arbitrary replacement winners', async () => {
    const g = group(book(block(1,'trust=low'),block(2,'trust=high'),
        block(3,'role=partner'),block(3,'background=shared')));
    assert.equal(g.tieGroups.length,1);
    assert.equal(g.tieGroups[0].status,'compatible');
    assert.equal(EVIDENCE_VERSION,4);
    const candidate = g.rows.find(row=>row.entry.uid===1);
    assert.deepEqual(candidate.replacements.map(replacement=>replacement.to.uid),[2]);
    assert.ok(g.candidates.includes(candidate));
    const requests = [];
    await evaluate(g,[candidate],config,null,()=>{},()=>{},async(_,opts)=>{
        requests.push(JSON.parse(opts.body));
        return answer();
    });
    assert.equal(requests.length,1);
    const { state, questions } = requests[0];
    assert.deepEqual(state.timeline.map(block=>block.uid),[1,2,3,4]);
    assert.equal(state.tieGroups.length,1);
    assert.deepEqual(state.timeline.filter(block=>block.tieId)
        .map(block=>block.presentationPosition),[0,1]);
    assert.deepEqual(state.tieGroups[0].conflicts,[]);
    for (const question of Object.values(questions))
        assert.match(question.instructions,/strictly greater parsed timestamp/);
});
test('strictly newer independent evidence resolves an older tie conflict', () => {
    const g = group(book(block(1,'trust=low'),block(2,'trust=medium'),block(2,'trust=high'),
        block(3,'trust=stable'),block(4,'trust=final')));
    const current = g.current.find(fact=>fact.property==='trust');
    assert.equal(current.value,'final');
    assert.equal(current.uid,5);
    const candidate = g.rows.find(row=>row.entry.uid===4);
    assert.ok(!candidate.protections.some(protection=>protection.code==='timestamp-value-conflict'));
    assert.deepEqual(candidate.replacements.map(replacement=>replacement.to.uid),[5]);
    assert.ok(g.candidates.includes(candidate));
    const state = evidence(g,candidate,[4]);
    assert.ok(state);
    assert.equal(state.survivingProperties.find(fact=>fact.property==='trust').value,'final');
    assert.equal(state.tieGroups[0].status,'value-conflict');
    assert.ok(state.timeline.some(block=>block.uid===2 && block.content.includes('trust=medium')));
    assert.ok(state.timeline.some(block=>block.uid===3 && block.content.includes('trust=high')));
});
test('same-entry newer evidence never bypasses whole-entry conflict protection', () => {
    const combined = block(2,'trust=medium') + '\n' + block(2,'trust=high') + '\n' + block(3,'trust=stable');
    const g = group(book(combined,block(1,'trust=low')));
    const current = g.current.find(fact=>fact.property==='trust');
    assert.equal(current.value,'stable');
    assert.equal(current.uid,1);
    assert.equal(g.candidates.length,0);
    for (const row of g.rows) {
        assert.ok(row.protections.some(protection=>protection.code==='timestamp-value-conflict'));
        assert.equal(evidence(g,row,[row.entry.uid]),null);
    }
    const own = g.rows.find(row=>row.entry.uid===1);
    assert.ok(own.protections.some(protection=>protection.code==='current-information'));
});
test('tied value conflicts protect assessment without choosing a winner', async () => {
    const g = group(book(block(1,'trust=low'),block(1,'trust=high')));
    assert.equal(g.tieGroups[0].status,'value-conflict');
    assert.ok(g.current.every(fact=>fact.property!=='trust'));
    assert.ok(g.rows.every(row=>row.protections.some(protection=>protection.code==='timestamp-value-conflict')));
    assert.ok(g.rows.every(row=>row.replacements.length===0));
    let calls = 0;
    await evaluate(g,g.candidates,config,null,()=>{},()=>{},async()=>{ calls++; return answer(); });
    assert.equal(calls,0);
    for (const row of g.rows) assert.equal(evidence(g,row,[row.entry.uid]),null);
});
test('combined removals exclude each other from retained evidence, changed set requires reassessment', async () => {
    const g = group(clean(),2);
    const states = [];
    await evaluate(g,g.candidates,config,null,()=>{},()=>{},async(_,opts)=>{
        states.push(JSON.parse(opts.body).state);
        return answer({uniqueInformation:{type:'noul',noul:.7}});
    });
    assert.deepEqual(states.map(s=>s.candidateUid),[1,2]);
    for (const state of states) {
        assert.deepEqual(state.timeline.filter(b=>b.status==='retain').map(b=>b.uid),[3,4]);
        assert.deepEqual(state.timeline.filter(b=>b.status==='candidate').map(b=>b.uid),[state.candidateUid]);
        assert.equal(state.timeline.filter(b=>b.status==='proposed_removal').length,1);
    }
    assert.ok(g.candidates.every(r=>!eligible(r)));
    // A concluded protection is final: automatic re-evaluation must not re-roll it.
    await evaluate(g,g.candidates,config,null,()=>{},()=>{},ok);
    assert.ok(g.candidates.every(r=>!eligible(r)));
    // Explicit reassessment forces a fresh check of the same set.
    await evaluate(g,g.candidates,config,null,()=>{},()=>{},ok,{force:true});
    assert.equal(needsAssessment(g.candidates),false);
    assert.equal(needsAssessment(g.candidates.slice(1)),true);
});
test('changed chat or source while the assessment runs it invalidates the result', async()=>{
    const g = group(clean(),2);
    let valid = true;
    await assert.rejects(evaluate(g,g.candidates,config,null,()=>assert.ok(valid),()=>{},async()=>{valid=false;return answer();}));
    assert.ok(g.candidates.every(r=>!eligible(r)));
});
test('a change during evidence hashing prevents the assessment request',async()=>{
    const g = group(clean(),2);
    let checks = 0, calls = 0;
    await assert.rejects(evaluate(g,g.candidates.slice(0,1),config,null,()=>{
        if (++checks === 2) throw Error('changed');
    },()=>{},async()=>{ calls++; return ok(); }),/changed/);
    assert.equal(calls,0);
});
test('automatic scan uses new chat messages and resets after deletions', () => {
    const messages = count => Array.from({length:count}, (_,i) => ({is_user:i%2===0}));
    assert.deepEqual(chatScanDecision(messages(20), undefined, 10), {count:20,due:false,reset:true});
    assert.equal(chatScanDecision(messages(29),20,10).due,false);
    assert.equal(chatScanDecision([...messages(29),{is_system:true}],20,10).due,false);
    assert.equal(chatScanDecision(messages(30),20,10).due,true);
    assert.equal(chatScanDecision(messages(30),30,10).due,false);
    assert.deepEqual(chatScanDecision(messages(19),30,10), {count:19,due:false,reset:true});
});
test('automatic scans reuse assessment decisions only for unchanged NPC groups', async () => {
    const data = clean();
    let calls = 0;
    const first = analyze(data, 2);
    await evaluate(first.groups[0], first.groups[0].candidates, config, null, () => {}, () => {},
        async () => { calls++; return ok(); });
    assert.equal(calls, 2);
    const previous = { book: 'B', groups: new Map([[first.groups[0].name, await assessmentMark(first.groups[0])]]) };
    const reused = analyze(structuredClone(data), 2);
    assert.equal(await carryDecisions(previous, reused), 2);
    assert.ok(reused.groups[0].candidates.every(r => eligible(r)));
    assert.equal(await carryDecisions(null, reused), 0);
    const grown = analyze(book(block(1), block(2), block(3), block(4), block(5)), 2);
    assert.equal(await carryDecisions(previous, grown), 0);
    const edited = structuredClone(data);
    edited.entries[3].key = ['changed'];
    assert.equal(await carryDecisions(previous, analyze(edited, 2)), 0);
});
test('event monitoring brackets asynchronous importer work, serializes tasks and restores controls',async()=>{
    const gate = new Gate(), events = {};
    const source = {on:(k,f)=>(events[k]??=[]).push(f),makeFirst:(k,f)=>(events[k]??=[]).unshift(f)};
    source.makeLast=source.on;
    const types = Object.fromEntries(['MESSAGE_RECEIVED','GENERATION_STARTED','GENERATION_ENDED','WORLDINFO_UPDATED','CHAT_CHANGED'].map(k=>[k,k]));
    source.on('MESSAGE_RECEIVED',async()=>assert.equal(gate.imports,1));
    assert.ok(observe({eventSource:source,eventTypes:types},gate,()=>{},()=>{}));
    const [begin,importer,end] = events.MESSAGE_RECEIVED;
    begin(); await importer();
    const waiting = gate.wait(()=>true,new AbortController().signal);
    end(); await waiting;
    const controls = [{inert:false,disabled:false},{inert:true,disabled:true}], original=structuredClone(controls);
    const doc = {querySelectorAll:()=>controls,addEventListener(){},removeEventListener(){}};
    for (const outcome of ['done','failed','timeout','cancel']) {
        await gate.run(async()=>{
            const release=lockChat(doc);
            try {
                assert.ok(controls.every(el=>el.inert && el.disabled));
                await assert.rejects(gate.run(()=>{}));
                if (outcome!=='done') throw Error(outcome);
            } finally {release();}
        }).catch(e=>assert.equal(e.message,outcome));
        assert.deepEqual(controls,original);
        assert.equal(gate.busy,false);
    }
});
async function fixture() {
    const data=clean(), rows=group(data,2).candidates;
    await evaluate(group(data,2),rows,config,null,()=>{},()=>{},ok);
    const scope={book:'A | {{unsafe}}'}, batch=await createBatch(scope,rows), stored=structuredClone(data), calls=[];
    const context=()=>({loadWorldInfo:async()=>stored,SlashCommandParser:{commands:{setentryfield:{
        callback:async(args,value)=>{
            assert.equal(args.file,scope.book);
            assert.equal(args.field,'disable');
            calls.push([args.uid,value]); stored.entries[args.uid].disable=value==='true';
        },
    }}}});
    const io=hostIO({context,scope,read:async()=>stored,guard(){},persist(){},progress(){}});
    return {data,stored,batch,items:batch.items,rows,recent:2,io,calls};
}
test('only approved UID flags change, history omits text, subsequent scan is empty',async()=>{
    const f=await fixture();
    await apply(f);
    assert.deepEqual(f.calls,[['1','true'],['2','true']]);
    assert.doesNotMatch(canonical(f.batch),/Lena|trust|npc_update/);
    assert.equal(group(f.stored,2).candidates.length,0);
    f.stored.entries[1].comment='Manual edit';
    const items=await restorable(f.batch,f.stored,[f.batch]);
    assert.deepEqual(items.map(i=>i.uid),[2]);
    await apply({...f,items,data:f.stored,undo:true});
    assert.deepEqual(f.stored.entries[2],f.data.entries[2]);
    assert.equal(f.stored.entries[1].disable,true);
    assert.deepEqual(f.stored.entries[0],f.data.entries[0]);
});
test('concurrent changes abort and ambiguous interrupted saves cannot be undone',async()=>{
    const f=await fixture();
    f.stored.entries[4].key.push('changed');
    await assert.rejects(apply(f));
    assert.equal(f.calls.length,0);
    const p=await fixture();
    const verify=p.io.verify;
    p.io.verify=async expected=>{
        if(p.calls.length===2) throw Error('interrupted');
        await verify(expected);
    };
    await assert.rejects(apply(p));
    assert.equal(p.batch.status,'interrupted');
    assert.deepEqual((await restorable(p.batch,p.stored,[p.batch])).map(i=>i.uid),[1]);
});
test('no full-book save interface in extension',async()=>{
    for (const path of ['host','index','workflow','analysis','decision','parser','profile-connection','summary','summary-workflow'])
        assert.doesNotMatch(await readFile(new URL('../'+path+'.js', import.meta.url),'utf8'),/saveWorldInfo|worldinfo\/edit/);
});
test('no dispatch on missing scores, cache mismatch or changed selection',async()=>{
    for (const change of ['missing','subset','cache']) {
        const f=await fixture();
        if(change==='missing') delete f.rows[0].decision.scores.historicalSignificance;
        if(change==='subset') { f.rows=f.rows.slice(1); f.items=f.items.slice(1); }
        if(change==='cache') f.io=hostIO({context:()=>({loadWorldInfo:async()=>book(block(2))}),scope:{book:'A'},
            read:async()=>f.data,guard(){},persist(){},progress(){}});
        await assert.rejects(apply(f));
        assert.equal(f.calls.length,0);
    }
});
test('observed manual reactivation permanently revokes undo ownership',async()=>{
    const { invalidateEdited }=await import('../host.js');
    const f=await fixture();
    f.items[0].status='verified';
    const log={history:[f.batch],persist(){}};
    await invalidateEdited(log,f.batch.book,f.stored);
    f.stored.entries[1].disable=true;
    assert.deepEqual(await restorable(f.batch,f.stored,log.history),[]);
});
test('cancel between UIDs keeps verified ownership and never dispatches the next UID',async()=>{
    const f=await fixture();
    f.io.beforeDispatch=()=>{if(f.calls.length) throw Error('cancel');};
    await assert.rejects(apply(f),/cancel/);
    assert.deepEqual(f.calls,[['1','true']]);
    assert.deepEqual(f.items.map(i=>i.status),['verified','pending']);
});
test('concluded decisions skip paid re-assessment, changed sets and force still check',async()=>{
    const g = group(clean(),2);
    let calls = 0;
    const counting = async () => { calls++; return ok(); };
    await evaluate(g,g.candidates,config,null,()=>{},()=>{},counting);
    assert.equal(calls,2);
    // Same removal set: concluded decisions are reused, no new paid requests.
    await evaluate(g,g.candidates,config,null,()=>{},()=>{},counting);
    assert.equal(calls,2);
    // A changed set is a new question and must be assessed again.
    await evaluate(g,g.candidates.slice(1),config,null,()=>{},()=>{},counting);
    assert.equal(calls,3);
    // Inconclusive results (transport failure) are retried.
    const h = group(clean(),2);
    await evaluate(h,h.candidates,config,null,()=>{},()=>{},async()=>({ok:false,status:503}));
    assert.ok(h.candidates.every(r=>r.decision.reason && !settled(r.decision.scores)));
    await evaluate(h,h.candidates,config,null,()=>{},()=>{},counting);
    assert.equal(calls,5);
    // A concluded protection is final and never automatically re-rolled.
    const f = group(clean(),2);
    await evaluate(f,f.candidates,config,null,()=>{},()=>{},async()=>answer({uniqueInformation:{type:'noul',noul:.7}}));
    await evaluate(f,f.candidates,config,null,()=>{},()=>{},counting);
    assert.equal(calls,5);
    await evaluate(f,f.candidates,config,null,()=>{},()=>{},counting,{force:true});
    assert.equal(calls,7);
});
test('automatic pending retries inconclusive and wrong removal sets but not concluded protections',async()=>{
    const g = group(clean(),2);
    let calls = 0;
    const counting = async () => { calls++; return ok(); };
    await evaluate(g,g.candidates.slice(0,1),config,null,()=>{},()=>{},counting);
    await evaluate(g,g.candidates.slice(1),config,null,()=>{},()=>{},counting);
    assert.ok(g.candidates.every(row=>row.decision));
    assert.equal(needsAutomaticAssessment(g),true);
    await evaluate(g,g.candidates,config,null,()=>{},()=>{},counting);
    assert.equal(calls,4);
    assert.equal(needsAutomaticAssessment(g),false);

    const flaky = group(clean(),2), store = emptyAssessment('B');
    await evaluate(flaky,flaky.candidates,config,null,()=>{},()=>{},
        async()=>({ok:false,status:503}),{record:async group=>recordAssessment(store,'B',group)});
    assert.equal(needsAutomaticAssessment(flaky),true);
    assert.deepEqual(Object.keys(parseAssessment(JSON.parse(JSON.stringify(serializeAssessment(store))))
        .groups.get(flaky.name).decisions),[]);
    assert.equal(await carryDecisions(store,analyze(clean(),2)),0);

    const concluded = group(clean(),2);
    await evaluate(concluded,concluded.candidates,config,null,()=>{},()=>{},
        async()=>answer({uniqueInformation:{type:'noul',noul:.7}}));
    assert.ok(concluded.candidates.every(row=>!eligible(row)));
    assert.equal(needsAutomaticAssessment(concluded),false);
});
test('legacy and stale evidence marks cannot skip paid assessment',async()=>{
    const first = group(clean(),2);
    let calls = 0;
    const counting = async () => { calls++; return ok(); };
    await evaluate(first,first.candidates,config,null,()=>{},()=>{},counting);
    assert.equal(calls,2);
    const mark = await assessmentMark(first);
    const legacy = structuredClone(mark.decisions[1]);
    delete legacy.evidenceMark;
    const previous = { book:'B', groups:new Map([[first.name,{...mark,
        decisions:{...mark.decisions,1:legacy}}]]) };
    const restored = parseAssessment(JSON.parse(JSON.stringify(serializeAssessment(previous))));
    assert.deepEqual(Object.keys(restored.groups.get(first.name).decisions),['2']);
    const carried = analyze(clean(),2);
    assert.equal(await carryDecisions(restored,carried),1);
    assert.equal(carried.groups[0].candidates[0].decision,undefined);
    await evaluate(carried.groups[0],carried.groups[0].candidates,config,null,()=>{},()=>{},counting);
    assert.equal(calls,3);

    const stale = group(clean(),2);
    await evaluate(stale,stale.candidates,config,null,()=>{},()=>{},counting);
    assert.equal(calls,5);
    stale.candidates[0].decision.evidenceMark = 'stale';
    await evaluate(stale,stale.candidates,config,null,()=>{},()=>{},counting);
    assert.equal(calls,6);
});
test('carry validates evidence hashes before automatic reuse',async()=>{
    const data = clean(), first = analyze(data,2);
    await evaluate(first.groups[0],first.groups[0].candidates,config,null,()=>{},()=>{},ok);
    const mark = await assessmentMark(first.groups[0]);
    mark.decisions[1].evidenceMark = 'stale';
    const store = {book:'B',groups:new Map([[first.groups[0].name,mark]])};
    const restored = parseAssessment(JSON.parse(JSON.stringify(serializeAssessment(store))));
    const carried = analyze(structuredClone(data),2);
    assert.equal(await carryDecisions(restored,carried),1);
    assert.equal(carried.groups[0].candidates[0].decision,undefined);
    assert.equal(needsAutomaticAssessment(carried.groups[0]),true);
    let calls = 0;
    await evaluate(carried.groups[0],carried.groups[0].candidates,config,null,()=>{},()=>{},
        async()=>{ calls++; return ok(); });
    assert.equal(calls,1);
    assert.equal(needsAutomaticAssessment(carried.groups[0]),false);
});
test('incremental recording keeps finished decisions across an aborted pass',async()=>{
    const data = clean();
    const store = emptyAssessment('B');
    const first = analyze(data,2);
    let calls = 0, checks = 0;
    await assert.rejects(evaluate(first.groups[0],first.groups[0].candidates,config,null,
        () => { if (++checks > 3) throw Error('aborted'); }, () => {},
        async () => { calls++; return ok(); },
        { record: async group => { await recordAssessment(store,'B',group); } }),/aborted/);
    assert.equal(calls,1);
    const again = analyze(structuredClone(data),2);
    assert.equal(await carryDecisions(store,again),1);
    assert.ok(again.groups[0].candidates[0].reused);
    // The carried row is skipped; only the missing row costs a request.
    await evaluate(again.groups[0],again.groups[0].candidates,config,null,()=>{},()=>{},
        async () => { calls++; return ok(); });
    assert.equal(calls,2);
});
test('assessment store survives a settings roundtrip and persists only concluded decisions',async()=>{
    const data = clean();
    const store = emptyAssessment('B');
    const scan = analyze(data,2);
    await evaluate(scan.groups[0],scan.groups[0].candidates,config,null,()=>{},()=>{},ok,
        { record: async group => { await recordAssessment(store,'B',group); } });
    const restored = parseAssessment(JSON.parse(JSON.stringify(serializeAssessment(store))));
    const restoredScan = analyze(structuredClone(data),2);
    assert.equal(await carryDecisions(restored,restoredScan),2);
    const rows = restoredScan.groups[0].candidates, batch = await createBatch({book:'B'},rows);
    const stored = structuredClone(data), writes = [];
    const context = () => ({ loadWorldInfo: async () => structuredClone(stored), SlashCommandParser: { commands: {
        setentryfield: { callback: async (args,value) => {
            writes.push([args.uid,value]);
            stored.entries[args.uid].disable = value === 'true';
        } },
    } } });
    const io = hostIO({context,scope:{book:'B'},read:async()=>structuredClone(stored),
        guard(){},persist(){},progress(){},wait:async()=>{}});
    await apply({batch,items:batch.items,rows,data,recent:2,io});
    assert.deepEqual(writes,[['1','true'],['2','true']]);
    const flaky = analyze(data,2);
    await evaluate(flaky.groups[0],flaky.groups[0].candidates,config,null,()=>{},()=>{},
        async()=>({ok:false,status:503}),{ record: async group => { await recordAssessment(store,'B',group); } });
    const persisted = parseAssessment(JSON.parse(JSON.stringify(serializeAssessment(store))));
    assert.deepEqual(Object.keys(persisted.groups.get('Lena').decisions),[]);
    assert.equal(serializeAssessment(null),null);
    assert.equal(parseAssessment(null),null);
    assert.equal(parseAssessment({book:7,groups:[]}),null);
    assert.equal(parseAssessment({book:'B',groups:'x'}),null);
    assert.equal(parseAssessment({book:'B',groups:[['Lena',{mark:4}]]}).groups.size,0);
});
test('save verification honors the configured window',async()=>{
    const data = clean();
    const stored = structuredClone(data);
    const context = () => ({ loadWorldInfo: async () => stored,
        SlashCommandParser: { commands: { setentryfield: { callback: async () => {} } } } });
    const scope = { book: 'B' };
    const changed = structuredClone(data);
    changed.entries[1].comment = 'changed';
    const impatient = hostIO({ context, scope, read: async () => stored, guard() {}, persist() {}, progress() {}, verifyTimeout: .01 });
    await assert.rejects(impatient.verify(changed),/could not be verified/);
    const patient = hostIO({ context, scope, read: async () => stored, guard() {}, persist() {}, progress() {} });
    await patient.verify(structuredClone(data));
});
test('history export contains only the selected book journal data',()=>{
    const log = { history: [
        { id: 'a', book: 'A', status: 'complete', items: [{ uid: 1, status: 'verified' }] },
        { id: 'b', book: 'B', status: 'complete', items: [{ uid: 2, status: 'verified' }] }] };
    const selected = JSON.parse(exportHistory(log,'A'));
    assert.equal(selected.book,'A');
    assert.deepEqual(selected.batches.map(b=>b.id),['a']);
    assert.equal(JSON.parse(exportHistory(log)).batches.length,2);
});
