// Integration test of real event handlers using fake DOM/storage/fetch.
// No network requests and no actual pump commands are issued.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('app DOM bindings exist in the deployed page shell',()=>{
  const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');
  const script=readFileSync(new URL('./app.js',import.meta.url),'utf8');
  const ids=[...script.matchAll(/\$\('([^']+)'\)/g)].map(match=>match[1]);
  for(const id of ids) assert.ok(html.includes(`id="${id}"`),`Missing #${id} in index.html`);
  assert.match(html,/src="\.\/app\.js\?v=5"/);
});

test('open, refresh, timed START, matching ACK, STOP, and legacy status guard',async()=>{
  const elements=new Map();
  const fakeElement=id=>{
    if(!elements.has(id))elements.set(id,{id,value:id==='minutes'?'1':'',hidden:false,checked:false,disabled:false,
      textContent:'',className:'',handlers:{},classList:{toggle(){},remove(){}},setAttribute(){},addEventListener(type,handler){this.handlers[type]=handler;}});
    return elements.get(id);
  };
  const storage=new Map([['pump-controller-v2-settings',JSON.stringify({
    username:'test-user',statusFeed:'pump-input',commandFeed:'pump-command',remember:true,enabled:true,key:'test-key'
  })]]);
  const requests=[];
  let seq=0, postFailure=false, raw={v:1,boot_id:'boot-A',boot_time:1798693200,ack_seq:0,relays:[0,0,0,0],remaining_seconds:0,fault:0,last_command:'',ack_result:'NONE'};
  let currentRecord=()=>({id:'status-'+seq,value:JSON.stringify(raw),created_at:new Date().toISOString()});
  globalThis.document={getElementById:fakeElement,visibilityState:'visible',addEventListener(){}};
  globalThis.window={confirm:()=>true,addEventListener(){}};
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)}});
  globalThis.fetch=async(url,options)=>{
    requests.push({url,method:options.method,body:options.body});
    if(options.method==='GET')return {ok:true,json:async()=>currentRecord()};
    if(postFailure)return {ok:false,status:403};
    const command=JSON.parse(options.body).value, relay=Number(command[0]), value=Number(command.slice(2));
    seq++;
    const relays=raw.relays.slice();
    if(relay===1)relays[0]=value?1:0;else relays[relay-1]=value;
    raw={...raw,ack_seq:seq,last_command:command,ack_result:'OK',relays,remaining_seconds:relay===1?value:raw.remaining_seconds};
    return {ok:true,json:async()=>({id:'command-'+seq,value:command,created_at:new Date().toISOString()})};
  };
  const oldInterval=globalThis.setInterval;
  globalThis.setInterval=()=>0;
  try {
    await import('./app.js');
    const settle=()=>new Promise(resolve=>setImmediate(resolve));
    await settle();
    assert.equal(requests.filter(x=>x.method==='POST').length,0,'opening must not send a command');
    assert.equal(fakeElement('start').disabled,false);
    assert.equal(fakeElement('pump-state').textContent,'Pump OFF');
    assert.equal(fakeElement('unknown-cover').hidden,true);
    assert.match(fakeElement('connection-time').textContent,/^Last report: /);
    await fakeElement('start').handlers.click();
    await settle();
    assert.equal(requests.filter(x=>x.method==='POST').length,1);
    assert.equal(requests.find(x=>x.method==='POST').body,'{"value":"1-60"}');
    assert.equal(fakeElement('pump-state').textContent,'Pump ON');
    assert.equal(fakeElement('pump-on-symbol').hidden,false);
    assert.equal(fakeElement('ack-badge').textContent,'Device ACK');
    assert.equal(fakeElement('start').disabled,true);
    await fakeElement('stop').handlers.click();
    await settle();
    assert.equal(requests.filter(x=>x.method==='POST').at(-1).body,'{"value":"1-0"}');
    assert.equal(fakeElement('pump-state').textContent,'Pump OFF');
    await fakeElement('relay-3-on').handlers.click();
    await settle();
    assert.equal(requests.filter(x=>x.method==='POST').at(-1).body,'{"value":"3-1"}');
    assert.equal(fakeElement('relay-3-status').textContent,'ON');
    await fakeElement('relay-4-on').handlers.click();
    await settle();
    assert.equal(requests.filter(x=>x.method==='POST').at(-1).body,'{"value":"4-1"}');
    currentRecord=()=>({id:'legacy',value:'1',created_at:new Date().toISOString()});
    await fakeElement('refresh').handlers.click();
    await settle();
    assert.equal(fakeElement('pump-state').textContent,'Unknown');
    assert.equal(fakeElement('start').disabled,true);
    assert.equal(fakeElement('stop').disabled,true);
    assert.equal(fakeElement('minutes').disabled,true);
    assert.equal(fakeElement('unknown-cover').hidden,false);
    assert.equal(fakeElement('pump-on-symbol').hidden,true);
    assert.equal(requests.filter(x=>x.method==='POST').length,2,'refresh must not send a command');
    currentRecord=()=>({id:'stale',value:JSON.stringify(raw),created_at:new Date(Date.now()-70000).toISOString()});
    await fakeElement('refresh').handlers.click();
    await settle();
    assert.equal(fakeElement('connection-label').textContent,'Offline');
    assert.match(fakeElement('connection-time').textContent,/^Last report: /);
    assert.equal(fakeElement('stop').disabled,true);
    assert.equal(fakeElement('minutes').disabled,true);
    currentRecord=()=>({id:'online',value:JSON.stringify(raw),created_at:new Date().toISOString()});
    await fakeElement('refresh').handlers.click();
    await settle();
    raw={...raw,fault:1};
    await fakeElement('refresh').handlers.click();
    await settle();
    assert.equal(fakeElement('start').disabled,true);
    assert.equal(fakeElement('stop').disabled,false,'STOP stays available during a reported fault');
    raw={...raw,fault:0};
    await fakeElement('refresh').handlers.click();
    await settle();
    postFailure=true;
    await fakeElement('stop').handlers.click();
    await settle();
    assert.equal(fakeElement('ack-badge').textContent,'Failed');
    assert.equal(fakeElement('command-symbol').hidden,false);
  } finally {globalThis.setInterval=oldInterval;}
});
