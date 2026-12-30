import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { questions } from '../decision.js';

class Element {
    constructor(tag) {
        this.tag = tag;
        this.children = [];
        this.value = this.textContent = '';
        this.inert = this.disabled = false;
        this.attributes = {};
    }
    append(child) { this.children.push(child); child.parent = this; }
    add(child) { this.append(child); }
    replaceChildren() { this.children = []; }
    remove() { this.parent.children = this.parent.children.filter(c => c !== this); }
    addEventListener() {}
    setAttribute(key, value) { this.attributes[key] = String(value); }
    showModal() { this.open = true; }
    get tree() { return [this,...this.children.flatMap(n=>n.tree)]; }
}
const body = new Element('body'), form = new Element('form'), input = new Element('textarea');
body.append(form); form.append(input);
const find = text => body.tree.find(e=>e.textContent===text);
const modal = () => body.tree.find(e=>e.open);
const ui = {body, createElement:t=>new Element(t),querySelector:s=>s==='#send_textarea'?input:body,
    querySelectorAll:()=>[form,input],addEventListener(){},removeEventListener(){}};
const events = {};
const eventSource = {
    on(k,f) { (events[k]??=[]).push(f); },
    makeFirst(k,f) { (events[k]??=[]).unshift(f); },
    makeLast(k,f) { this.on(k,f); },
    async emit(k,...args) { for(const f of events[k]) await f(...args); },
};
const entry = (uid, content) => ({uid,content,disable:false});
const data = {entries:{0:entry(0,'<npc name="Lena">Bio</npc>')}};
for(let i=1;i<=3;i++) data.entries[i]=entry(i,'<npc_update name="Lena" timestamp="2025-01-01T10:0'+i+'">\n- Relationships=\n  - M= trust='+i+'\n</npc_update>');
const storage = new Map(), warnings=[], writes=[];
const c = {
    extensionSettings:{npcReconcile:{savedKey:'dummy'}}, chatMetadata:{characterSaverWorld:'Example'}, characters:[],
    eventSource, eventTypes:new Proxy({},{get:(_,k)=>k}),getCurrentChatId:()=> 'Chat',
    getWorldInfoNames:()=>['Example'],getRequestHeaders:()=>({}),loadWorldInfo:async()=>structuredClone(data),
    saveSettingsDebounced(){},
    accountStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},
    SlashCommandParser:{commands:{setentryfield:{callback:async ({uid,field},value)=>{
        assert.ok(input.disabled && modal());
        writes.push([uid,field,value]);
        if (field === 'disable') data.entries[uid][field] = value === 'true';
        else if (typeof data.entries[uid][field] === 'number') data.entries[uid][field] = Number(value);
        else data.entries[uid][field] = value;
        await eventSource.emit('WORLDINFO_UPDATED','Example',data);
    }}}},
};
async function until(predicate) {
    for(let i=0;i<200;i++) {
        if(predicate()) return;
        await sleep(5);
    }
    assert.fail('Timed out waiting for UI. '+warnings.join(', '));
}
test('full modal lifecycle, importer wait, assessment approval, apply, undo, change and cancel',async()=>{
    registerHooks({resolve(specifier,ctx,next) {
        if(specifier==='../../../../script.js') return {shortCircuit:true,url:'data:text/javascript,export const isGenerating=()=>false'};
        return next(specifier,ctx);
    }});
    Object.assign(globalThis,{
        document:ui,Option:class extends Element { constructor(name,value){super('option');this.textContent=name;this.value=value;} },
        SillyTavern:{getContext:()=>c},confirm:()=>true,toastr:{info(){},warning:t=>warnings.push(t)},
        localStorage:{...c.accountStorage,getItem:k=>storage.get(k)??null},
        fetch:async(url,params)=>{
            if(url==='/api/worldinfo/get') return {ok:true,json:async()=>structuredClone(data)};
            assert.ok(input.disabled && modal());
            assert.equal(JSON.parse(params.body).state.candidateUid,1);
            return {ok:true,json:async()=>({answers:Object.fromEntries(Object.keys(questions).map(k=>
                [k,{type:'noul',noul:k==='fullySuperseded'?1:0}]))})};
        },
    });
    Object.defineProperty(navigator,'locks',{value:{request:(_,__,fn)=>fn({})},configurable:true});
    await import('../index.js');
    await eventSource.emit('APP_READY');
    events.MESSAGE_RECEIVED[0]();
    const run=find('Review memories').onclick();
    assert.ok(find('Cancel wait')); assert.equal(input.disabled,false);
    events.MESSAGE_RECEIVED.at(-1)();
    await until(()=>find('Review updates'));
    find('Review updates').onclick();
    await until(()=>find('Check for redundant memories'));
    assert.ok(input.disabled && form.inert);
    find('Check for redundant memories').onclick();
    await until(()=>find('Clear selection')?.hidden===false);
    assert.equal(find('Deactivate selected').disabled,false);
    assert.ok(modal().tree.some(e=>e.type==='checkbox' && e.checked));
    find('Deactivate selected').onclick();
    await run;
    assert.deepEqual(warnings,[]);
    assert.deepEqual(writes,[['1','disable','true']]);
    assert.ok(!input.disabled && !form.inert && !modal());
    const undo=find('Memory history').onclick();
    await until(()=>find('Undo last reconciliation'));
    find('Undo last reconciliation').onclick();
    await undo;
    assert.equal(data.entries[1].disable,false);
    assert.equal(writes.length,2);
    for(const action of ['cancel','CHAT_CHANGED','GENERATION_STARTED']) {
        const scan=find('Review memories').onclick();
        await until(()=>find('Close'));
        if(action==='cancel') find('Close').onclick();
        else await eventSource.emit(action);
        await scan;
        assert.ok(!input.disabled && !modal());
        assert.equal(writes.length,2);
    }
    await eventSource.emit('GENERATION_ENDED');
    for (const uid of [1, 2, 3]) {
        data.entries[uid].comment = 'Update #' + uid + ' for Lena';
        data.entries[uid].order = 100;
        data.entries[uid].depth = 4;
        data.entries[uid].position = 0;
    }
    const placementControl = (label, tag = 'input') => body.tree.find(element => element.tag === 'span'
        && element.textContent === label).parent.children.find(element => element.tag === tag);
    const order = placementControl('Lorebook order'), depth = placementControl('In-chat depth');
    order.value = '42'; order.valueAsNumber = 42; order.onchange();
    depth.value = '7'; depth.valueAsNumber = 7; depth.onchange();
    const position = placementControl('Prompt position', 'select');
    position.value = '1'; position.onchange();
    const migration = find('Review memories').onclick();
    await until(() => find('Migrate all update entries'));
    const bar = modal().tree.find(element => element.tag === 'progress');
    find('Migrate all update entries').onclick();
    await until(() => bar.className === 'nr-migration-progress' && bar.hidden === false);
    assert.equal(bar.max, 9);
    assert.equal(bar.attributes['aria-label'], 'Update entry migration progress');
    await migration;
    assert.equal(bar.value, 9);
    assert.equal(bar.hidden, false);
    assert.equal(bar.attributes['aria-valuetext'], '9 of 9 fields verified');
    for (const uid of [1, 2, 3]) {
        assert.equal(data.entries[uid].order, 42);
        assert.equal(data.entries[uid].depth, 7);
        assert.equal(data.entries[uid].position, 1);
    }
    assert.equal(data.entries[0].order, undefined);
    assert.equal(data.entries[0].depth, undefined);
    assert.equal(data.entries[0].position, undefined);
    assert.equal(writes.filter(write => write[1] === 'order').length, 3);
    assert.equal(writes.filter(write => write[1] === 'depth').length, 3);
    assert.equal(writes.filter(write => write[1] === 'position').length, 3);
    for (const uid of [1, 2, 3]) {
        data.entries[uid].comment = '';
        delete data.entries[uid].order;
        delete data.entries[uid].depth;
        delete data.entries[uid].position;
    }
    const settings = c.extensionSettings.npcReconcile, persisted = settings.assessedCache;
    assert.ok(persisted);
    const password = body.tree.find(element=>element.type==='password');
    password.value = 'next-dummy';
    password.oninput();
    assert.equal(settings.assessedCache,persisted);
    const model = body.tree.find(element=>element.type==='text');
    model.value = 'other-model';
    model.onchange();
    assert.equal(settings.assessedCache,null);
    settings.assessedCache = persisted;
    const endpoint = body.tree.find(element=>element.type==='url');
    endpoint.value = 'https://other.invalid/api';
    endpoint.onchange();
    assert.equal(settings.assessedCache,null);
});

import { renderReview } from '../review.js';
import { analyze } from '../analysis.js';
import { needsAssessment, selectionRequestLimit, selectionSets, settleSelection } from '../workflow.js';

function reviewFixture(configured = true) {
    const main = new Element('main'), footer = new Element('footer'), label = new Element('div');
    const scan = analyze(structuredClone(data), 1);
    const selected = new Set(), choices = [];
    const render = () => {
        main.replaceChildren();
        footer.replaceChildren();
        renderReview({scan,main,footer,label,selected,writable:true,configured,usage:()=>'',choose:v=>choices.push(v)});
    };
    const tab = name => main.tree.find(e=>e.tag==='small' && e.textContent===name).parent;
    const action = text => footer.tree.find(e=>e.textContent===text);
    const boxes = () => main.tree.filter(e=>e.type==='checkbox');
    return {scan,main,footer,label,selected,choices,render,tab,action,boxes};
}
test('missing connection explains setup, pending and protected rows have no checkbox',()=>{
    const ui = reviewFixture(false);
    ui.render();
    assert.match(ui.label.textContent,/Set up assessment/);
    assert.equal(ui.boxes().length,0);
    assert.equal(ui.tab('To assess').children[1].textContent,'2');
    const rows = ui.main.tree.filter(element=>element.tag==='summary');
    assert.equal(rows.length,2);
    assert.ok(rows[0].tree.some(element=>element.textContent.includes('1 → 3')));
    assert.ok(rows.every(row=>row.tree.every(element=>!/(UID|tokens|%)/.test(element.textContent))));
    ui.action('Set up assessment').onclick();
    assert.deepEqual(ui.choices,['setup']);
    ui.tab('Protected').onclick();
    assert.equal(ui.main.tree.filter(e=>e.tag==='details').length,1);
    assert.ok(ui.main.tree.some(e=>e.textContent.includes('Inside the protected recent window')));
    assert.equal(ui.action('Deactivate selected').hidden,true);
});
test('pending rows disclose assessment state and incomplete evidence',()=>{
    const ui = reviewFixture(false);
    ui.render();
    assert.ok(ui.main.tree.some(element=>element.textContent.includes('Assessment pending')));
    ui.scan.groups[0].parseComplete = false;
    ui.render();
    assert.ok(ui.main.tree.some(element=>element.textContent.includes('Assessment pending · incomplete evidence')));
});

test('filters preserve explicit selection, distinguish subset checks and explain historical risk',()=>{
    const ui = reviewFixture();
    const [a,b] = ui.scan.groups[0].candidates;
    const scores = Object.fromEntries(Object.keys(questions).map(k=>[k,k==='fullySuperseded'?1:0]));
    a.decision = {scores,removals:[1,2]};
    b.decision = {scores:{...scores,historicalSignificance:.8},reason:'historicalSignificance',removals:[1,2]};
    ui.render();
    assert.equal(ui.boxes().length,1);
    assert.equal(ui.main.tree.filter(element=>element.tag==='summary' && element.className==='nr-filtered').length,1);
    const diagnostics = ui.main.tree.find(element=>element.textContent==='Assessment details');
    assert.equal(diagnostics.parent.tag, 'details');
    assert.ok(!diagnostics.parent.open);
    assert.equal(ui.boxes()[0].checked,false);
    ui.action('Select eligible').onclick();
    assert.equal(ui.action('Auto-check selection').disabled,false);
    assert.equal(ui.action('Recheck memories').hidden,true);
    ui.tab('Protected').onclick();
    assert.equal(ui.boxes().length,0);
    assert.ok(ui.main.tree.some(e=>e.textContent.includes('May document a turning point')));
    ui.tab('Eligible').onclick();
    assert.equal(ui.boxes()[0].checked,true);
    a.decision.removals=[1];
    ui.render();
    assert.equal(ui.action('Deactivate selected').disabled,false);
    ui.action('Clear selection').onclick();
    assert.equal(ui.action('Deactivate selected').disabled,true);
});

test('expanded rows list every failed assessment threshold and concurrent local protections',()=>{
    const ui = reviewFixture();
    const [row] = ui.scan.groups[0].candidates;
    row.decision = {reason:'fullySuperseded',scores:{
        fullySuperseded:.8184,uniqueInformation:.3349,historicalSignificance:.0235,
        relationshipDevelopment:.1207,unresolvedConsequences:.0492,continuityRisk:.0246,
    }};
    ui.render();
    ui.tab('Protected').onclick();
    const summaries = ui.main.tree.filter(e=>e.tag==='details');
    const lines = node => node.tree.filter(e=>e.className==='nr-reason').map(e=>e.textContent);
    assert.equal(lines(summaries[0]).length,3);
    assert.match(lines(summaries[0]).join(' '),/81.84%.*≥90%.*33.49%.*≤10%.*12.07%.*≤10%/);
    assert.match(lines(summaries.at(-1)).join(' '),/recent window.*current relationship value/);
    row.decision.scores = {fullySuperseded:.89999999, uniqueInformation:.10000001};
    ui.render();
    ui.tab('Protected').onclick();
    const failed = lines(ui.main.tree.find(e=>e.tag==='details'));
    assert.equal(failed.length,6);
    assert.match(failed[0],/<90%/);
    assert.match(failed[1],/>10%/);
    assert.equal(failed.filter(l=>l.includes('Missing or invalid')).length,4);
});

test('repeated dependency sources are aggregated with full details inside the expanded row',()=>{
    const ui = reviewFixture(), row = ui.scan.groups[0].rows[0];
    row.reason = 'Synthetic protection';
    row.evidenceComplete = false;
    row.decision = null;
    row.protections = [
        ...[274,273,270].map(uid=>({kind:'evidence',message:'Ambiguous property boundary',scope:'dependency',
            sourceUid:uid,sourceBlock:`${uid}:0`,blocksAssessment:true,category:'content-boundary',
            carryable:true,summaryDisposition:'carry-raw'})),
        {kind:'evidence',message:'Ambiguous property boundary',scope:'entry',sourceUid:30,sourceBlock:'30:0',
            blocksAssessment:true,category:'content-boundary',carryable:true,summaryDisposition:'carry-raw'},
    ];
    ui.render();
    ui.tab('Protected').onclick();
    const details = ui.main.tree.find(element=>element.tag==='details').tree;
    const lines = details.filter(element=>element.className==='nr-reason').map(element=>element.textContent);
    assert.equal(lines.length,2);
    assert.match(lines[0],/^• 3 × Unresolved evidence · Ambiguous property boundary · dependent evidence$/);
    assert.match(lines[1],/UID 30.*entry scope/);

    const fullLines = details.filter(element=>element.className==='nr-reason nr-protection-detail')
        .map(element=>element.textContent);
    assert.equal(fullLines.length,4);
    assert.ok(fullLines.some(line=>line.includes('UID 274')));
    assert.ok(fullLines.some(line=>line.includes('UID 30')));
    assert.ok(details.some(element=>element.textContent==='Protection sources · full list'));
    assert.equal(row.protections.length,4);
    assert.equal(row.evidenceComplete,false);
});

test('unresolved entries name their UIDs and explain the book-wide protection',()=>{
    const main = new Element('main'), footer = new Element('footer'), label = new Element('div');
    const broken = structuredClone(data);
    broken.entries[9] = { uid: 9, disable: false, key: ['example'], comment: 'Update #9 for Lena',
        content: '<npc_update name="Lena" timestamp="2025-01-01T10:09">\n- Relationships=\n  - M= trust=9\n</npc_update>\ntrailing text' };
    const scan = analyze(broken, 1);
    assert.equal(scan.invalid.length, 1);
    renderReview({ scan, main, footer, label, selected: new Set(), writable: true, configured: true, usage: () => '', choose() {} });
    const notice = main.tree.find(e => e.textContent.includes('Unresolved entries (UID 9)'));
    assert.ok(notice);
    assert.match(notice.textContent, /protect every NPC in this book/);
    assert.ok(main.tree.some(e => e.textContent.includes('Unresolved entries elsewhere in this book protect every NPC')));
});

test('identified invalid entries show NPC scope without a book-wide notice',()=>{
    const scoped = structuredClone(data);
    scoped.entries[9] = entry(9,'<npc_update name="Lena" timestamp="2025-01-01T10:09">\n'
        + '- Relationships=\n  - M= trust=9\n</npc_update>');
    scoped.entries[9].uid = 99;
    for (let uid = 10; uid <= 12; uid++) scoped.entries[uid] = entry(uid,
        '<npc_update name="Other" timestamp="2025-01-01T10:' + String(uid).padStart(2,'0') + '">\n'
        + '- Relationships=\n  - M= trust=' + uid + '\n</npc_update>');
    const scan = analyze(scoped,1);
    assert.equal(scan.invalid.length,1);
    assert.equal(scan.invalid[0].identityName,'Lena');
    assert.equal(scan.groups.find(group=>group.name==='Other').problem,'');
    const main = new Element('main'), footer = new Element('footer'), label = new Element('div');
    renderReview({scan,main,footer,label,selected:new Set(),writable:true,configured:true,usage:()=>'',choose(){}});
    assert.ok(main.tree.some(element=>element.textContent.includes('UID 99')
        && element.textContent.includes('protect only their identified NPC groups')));
    assert.ok(!main.tree.some(element=>element.textContent.includes('protect every NPC in this book')));
    main.tree.find(e=>e.tag==='small' && e.textContent==='Protected').parent.onclick();
    assert.ok(main.tree.some(element=>element.textContent==='Lena · unresolved entries'));
});

test('automatic assessment checks shrink affected sets, keep stable NPC sets and stop at an exact approval',async()=>{
    const ui = reviewFixture();
    const [a,b] = ui.scan.groups[0].candidates;
    const c = {...b,entry:{...b.entry,uid:7}};
    const groups = [{candidates:[a,b]},{candidates:[c]}];
    const scores = Object.fromEntries(Object.keys(questions).map(k=>[k,k==='fullySuperseded'?1:0]));
    for (const row of [a,b,c]) {
        ui.selected.add(row);
        row.decision={scores,removals:[1,2,7]};
    }
    const calls = [];
    assert.equal(selectionRequestLimit(selectionSets(groups,ui.selected)),4);
    const rounds = await settleSelection(groups,ui.selected,async (_,rows,round)=>{
        const ids = rows.map(r=>r.entry.uid);
        calls.push([round,ids]);
        for (const row of rows) row.decision={scores,removals:ids};
        if (rows.includes(b)) b.decision={reason:'Connection or response failure',removals:ids};
    });
    assert.equal(rounds,2);
    assert.deepEqual(calls,[[1,[1,2]],[1,[7]],[2,[1]]]);
    assert.deepEqual([...ui.selected],[a,c]);
    assert.equal(needsAssessment([a]),false);
    assert.equal(needsAssessment([c]),false);
    assert.equal(selectionSets(groups,ui.selected).length,0);
});

test('summary actions stay disabled for book-wide identity and activation validation errors',()=>{
    const renderSummary = scan => {
        const main = new Element('main'), footer = new Element('footer'), label = new Element('div');
        globalThis.document = ui;
        renderReview({scan,main,footer,label,selected:new Set(),writable:false,configured:false,
            usage:()=>'',choose(){},summaryEnabled:true,summaryMode:true,summaryConfigured:true,summaryWritable:true});
        return main;
    };
    const invalid = structuredClone(data);
    invalid.entries[1].content = invalid.entries[1].content.replace('  - M= trust=1',
        '  - M= trust=1\n  - broken row');
    invalid.entries[9] = entry(9,'<npc_update name="Other" timestamp="2025-01-01T10:09">\n'
        + '- Relationships=\n  - M= trust=high\n</npc_update>\noutside');
    const identity = renderSummary(analyze(invalid,1));
    assert.ok(identity.tree.some(element=>element.textContent==='Unresolved update identity in this book'));
    assert.equal(identity.tree.find(element=>element.textContent==='Create summary').disabled,true);
    const raw = identity.tree.find(element=>element.textContent==='Create summary');
    const box = identity.tree.find(element=>element.rawTarget?.blockId==='1:0');
    assert.ok(raw && box);
    box.checked = true;
    box.onchange();
    assert.equal(identity.tree.find(element=>element.textContent==='Draft with selected settings').disabled,true);
    const unsupported = structuredClone(data);
    unsupported.entries[1].order = {};
    const activation = renderSummary(analyze(unsupported,1));
    assert.ok(activation.tree.some(element=>element.textContent==='Unsupported activation value'));
    assert.equal(activation.tree.find(element=>element.textContent==='Create summary').disabled,true);
});

test('key union and latest role leave the normal summary action enabled',()=>{
    const automatic = structuredClone(data);
    automatic.entries[1].key = ['Alpha'];
    automatic.entries[1].role = 1;
    automatic.entries[2].key = ['Beta'];
    automatic.entries[2].role = 2;
    automatic.entries[3].key = ['Alpha', 'Beta'];
    automatic.entries[3].role = 2;
    const main = new Element('main'), footer = new Element('footer'), label = new Element('div');
    globalThis.document = ui;
    renderReview({scan:analyze(automatic,1),main,footer,label,selected:new Set(),writable:false,
        configured:false,usage:()=>'',choose(){},summaryEnabled:true,summaryMode:true,summaryConfigured:true,summaryWritable:true});
    assert.equal(main.tree.find(element=>element.textContent==='Create summary').disabled,false);
    assert.ok(main.tree.some(element=>element.textContent.includes('Keys merged · Role from newest update')));
    assert.ok(main.tree.some(element=>element.textContent==='Settings that differ: key, role'));
});

test('previous summary role label matches the automatic policy',()=>{
    const previous = structuredClone(data);
    previous.entries[1].key = ['Alpha'];
    previous.entries[1].role = 1;
    previous.entries[2].key = ['Beta'];
    previous.entries[2].role = 2;
    previous.entries[3].key = ['Alpha', 'Beta'];
    previous.entries[3].role = 2;
    previous.entries[4] = entry(4,'<npc_update name="Lena" timestamp="2025-01-01T10:00">\n'
        + '- Relationships=\n  - M= trust=high\n</npc_update>');
    previous.entries[4].comment = 'Update Lena Summary';
    previous.entries[4].key = ['Alpha'];
    previous.entries[4].role = 0;
    const main = new Element('main'), footer = new Element('footer'), label = new Element('div');
    globalThis.document = ui;
    renderReview({scan:analyze(previous,1),main,footer,label,selected:new Set(),writable:false,
        configured:false,usage:()=>'',choose(){},summaryEnabled:true,summaryMode:true,summaryConfigured:true,summaryWritable:true});
    assert.equal(main.tree.find(element=>element.textContent==='Update summary').disabled,false);
    assert.ok(main.tree.some(element=>element.textContent.includes('Role from previous summary')));
    assert.ok(!main.tree.some(element=>element.textContent.includes('Role from newest update')));
});
