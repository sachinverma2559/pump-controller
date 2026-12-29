// Integration test of real event handlers using fake DOM/storage/fetch.
// No network requests and no actual pump commands are issued.
import test from 'node:test';
import assert from 'node:assert/strict';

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
  let seq=0, raw={v:1,boot_id:'boot-A',ack_seq:0,relays:[0,0,0,0],remaining_seconds:0,fault:0,last_command:'',ack_result:'NONE'};
  let currentRecord=()=>({id:'status-'+seq,value:JSON.stringify(raw),created_at:new Date().toISOString()});
  globalThis.document={getElementById:fakeElement,visibilityState:'visible',addEventListener(){}};
  globalThis.window={confirm:()=>true,addEventListener(){}};
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)}});
  globalThis.fetch=async(url,options)=>{
    requests.push({url,method:options.method,body:options.body});
    if(options.method==='GET')return {ok:true,json:async()=>currentRecord()};
    const command=JSON.parse(options.body).value, seconds=Number(command.slice(2));
    seq++;
    raw={...raw,ack_seq:seq,last_command:command,ack_result:'OK',relays:[seconds?1:0,0,0,0],remaining_seconds:seconds};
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
    await fakeElement('start').handlers.click();
    await settle();
    assert.equal(requests.filter(x=>x.method==='POST').length,1);
    assert.equal(requests.find(x=>x.method==='POST').body,'{"value":"1-60"}');
    assert.equal(fakeElement('pump-state').textContent,'Pump ON');
    assert.equal(fakeElement('ack-badge').textContent,'Device ACK');
    assert.equal(fakeElement('start').disabled,true);
    await fakeElement('stop').handlers.click();
    await settle();
    assert.equal(requests.filter(x=>x.method==='POST').at(-1).body,'{"value":"1-0"}');
    assert.equal(fakeElement('pump-state').textContent,'Pump OFF');
    currentRecord=()=>({id:'legacy',value:'1',created_at:new Date().toISOString()});
    await fakeElement('refresh').handlers.click();
    await settle();
    assert.equal(fakeElement('pump-state').textContent,'Unknown');
    assert.equal(fakeElement('start').disabled,true);
    assert.equal(fakeElement('stop').disabled,false);
    assert.equal(requests.filter(x=>x.method==='POST').length,2,'refresh must not send a command');
  } finally {globalThis.setInterval=oldInterval;}
});
