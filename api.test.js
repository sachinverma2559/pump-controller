import test from 'node:test';
import assert from 'node:assert/strict';
import {feedUrl,getLatest,postCommand,postOtaUpdate,buildCommand,MAX_RUN_SECONDS,ApiError} from './api.js';

const config={username:'sample',feed:'pump-input',key:'fake-test-key'};
test('GET endpoint and data shape',async()=>{
  const r=await getLatest(config,async(url,opts)=>{
    assert.equal(url,'https://io.adafruit.com/api/v2/sample/feeds/pump-input/data/last');
    assert.equal(opts.method,'GET');assert.equal(opts.headers['X-AIO-Key'],'fake-test-key');
    assert.equal(opts.cache,'no-store');return {ok:true,json:async()=>({id:'r1',value:'0',created_at:'2026-01-01T00:00:00Z'})};
  });assert.deepEqual(r,{id:'r1',value:'0',recordedAt:'2026-01-01T00:00:00Z'});
});
test('public GET does not send API key',async()=>{
  await getLatest({username:'sample',feed:'test'},async(_,o)=>{
    assert.equal(o.headers['X-AIO-Key'],undefined);return {ok:true,json:async()=>({value:1})};
  });
});
test('invalid feed paths and usernames rejected',()=>{
  assert.throws(()=>feedUrl('', 'f'));assert.throws(()=>feedUrl('x','../f'));
});
test('pump and auxiliary relay command formats implemented; relay 2 is reserved',()=>{
  assert.equal(buildCommand(1,20),'1-20');assert.equal(buildCommand(1,0),'1-0');
  for(const n of [3,4]){assert.equal(buildCommand(n,1),n+'-1');assert.equal(buildCommand(n,0),n+'-0');}
  assert.throws(()=>buildCommand(2,1));
});
test('invalid command values rejected',()=>{
	assert.equal(MAX_RUN_SECONDS,3600);
  assert.equal(buildCommand(1,3600),'1-3600');
  for(const v of [-1,1.5,MAX_RUN_SECONDS+1,NaN])assert.throws(()=>buildCommand(1,v));
  assert.throws(()=>buildCommand(2,20)); assert.throws(()=>buildCommand(5,1));
});
test('POST uses exact legacy command, header key, no secret URL',async()=>{
  let count=0;
  const r=await postCommand({...config,feed:'pump-command'},'1-20',async(url,opts)=>{
    count++;assert.equal(url,'https://io.adafruit.com/api/v2/sample/feeds/pump-command/data');
    assert.equal(opts.method,'POST');assert.equal(opts.headers['X-AIO-Key'],'fake-test-key');
    assert.equal(opts.headers['Content-Type'],'application/json');assert.equal(opts.body,'{"value":"1-20"}');
    return {ok:true,json:async()=>({id:'c1',value:'1-20',created_at:'2026-01-01T00:00:00Z'})};
  });
  assert.equal(r.id,'c1');assert.equal(count,1);
});
test('OTA update writes only UPDATE to the Adafruit command feed once',async()=>{
  let count=0;
  const r=await postOtaUpdate({...config,feed:'pump-ota-command'},async(url,opts)=>{
    count++;assert.equal(url,'https://io.adafruit.com/api/v2/sample/feeds/pump-ota-command/data');
    assert.equal(opts.method,'POST');assert.equal(opts.headers['X-AIO-Key'],'fake-test-key');
    assert.equal(opts.headers['Content-Type'],'application/json');assert.equal(opts.body,'{"value":"UPDATE"}');
    return {ok:true,json:async()=>({id:'ota1',value:'UPDATE'})};
  });
  assert.equal(r.value,'UPDATE');assert.equal(count,1);
});
test('STOP and relay 3/4 writes are sent; relay 2 is reserved',async()=>{
  await postCommand(config,'1-0',async(_,opts)=>{
    assert.equal(opts.body,'{"value":"1-0"}');return {ok:true,json:async()=>({value:'1-0'})};
  });
  for(const command of ['2-1','1-9999','1-01','1--1'])
    await assert.rejects(postCommand(config,command,()=>assert.fail('must not send')));
  for(const command of ['3-1','3-0','4-1','4-0'])
    await postCommand(config,command,async(_,opts)=>({ok:true,json:async()=>({value:command})}));
});
test('no POST without a key',async()=>{await assert.rejects(postCommand({...config,key:''},'1-20',()=>assert.fail('must not send')));});
test('HTTP errors and network failure never retry',async()=>{
  let count=0;
  await assert.rejects(postCommand(config,'1-20',async()=>{count++;throw new TypeError('network');}));
  assert.equal(count,1);
  await assert.rejects(getLatest(config,async()=>({ok:false,status:429})),e=>e instanceof ApiError&&e.status===429);
});
test('invalid JSON or missing value is rejected',async()=>{
  await assert.rejects(getLatest(config,async()=>({ok:true,json:async()=>({})})));
});
