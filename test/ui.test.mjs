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
    }
    append(child) { this.children.push(child); child.parent = this; }
    add(child) { this.append(child); }
    replaceChildren() { this.children = []; }
    remove() { this.parent.children = this.parent.children.filter(c => c !== this); }
    addEventListener() {}
    setAttribute() {}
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
    accountStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},
    SlashCommandParser:{commands:{setentryfield:{callback:async ({uid,field},value)=>{
        assert.ok(input.disabled && modal());
        writes.push([uid,field,value]);
        data.entries[uid][field]=value==='true';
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
test('full modal lifecycle, importer wait, Jev approval, apply, undo, change and cancel',async()=>{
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
            assert.equal(JSON.parse(params.body).state.candidate.uid,1);
            return {ok:true,json:async()=>({answers:Object.fromEntries(Object.keys(questions).map(k=>
                [k,{type:'noul',noul:k==='fullySuperseded'?1:0}]))})};
        },
    });
    Object.defineProperty(navigator,'locks',{value:{request:(_,__,fn)=>fn({})},configurable:true});
    await import('../index.js');
    await eventSource.emit('APP_READY');
    events.MESSAGE_RECEIVED[0]();
    const run=find('Scan now').onclick();
    assert.ok(find('Cancel wait')); assert.equal(input.disabled,false);
    events.MESSAGE_RECEIVED.at(-1)();
    await until(()=>find('Assess with Jev'));
    assert.ok(input.disabled && form.inert);
    find('Assess with Jev').onclick();
    await until(()=>find('Deactivate selected')?.disabled===false);
    assert.ok(modal().tree.filter(e=>e.type==='checkbox').every(e=>!e.checked));
    find('Select eligible').onclick();
    find('Deactivate selected').onclick();
    await run;
    assert.deepEqual(warnings,[]);
    assert.deepEqual(writes,[['1','disable','true']]);
    assert.ok(!input.disabled && !form.inert && !modal());
    const undo=find('Reconciliation history').onclick();
    await until(()=>find('Undo last reconciliation'));
    find('Undo last reconciliation').onclick();
    await undo;
    assert.equal(data.entries[1].disable,false);
    assert.equal(writes.length,2);
    for(const action of ['cancel','CHAT_CHANGED','GENERATION_STARTED']) {
        const scan=find('Scan now').onclick();
        await until(()=>find('Close / cancel'));
        if(action==='cancel') find('Close / cancel').onclick();
        else await eventSource.emit(action);
        await scan;
        assert.ok(!input.disabled && !modal());
        assert.equal(writes.length,2);
    }
});
