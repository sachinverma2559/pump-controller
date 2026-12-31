import test from 'node:test';
import assert from 'node:assert/strict';
import {parseStatus,parseOtaStatus,availability,canStart,makePending,matchAck,pendingMessage} from './protocol.js';

const raw={v:1,boot_id:'boot-A',boot_time:1798693200,ack_seq:0,relays:[0,0,0,0],remaining_seconds:0,fault:0,last_command:'',ack_result:'NONE'};
const now=Date.parse('2026-12-30T01:00:00Z'), base={id:'r1',recordedAt:new Date(now-1000).toISOString(),value:JSON.stringify(raw)};
const status=parseStatus(base.value);
const newer={id:'r2',recordedAt:new Date(now+1000).toISOString()};
const pending=makePending('1-20',base,status,now);
const next=(changes={})=>parseStatus({...raw,ack_seq:1,last_command:'1-20',ack_result:'OK',relays:[1,0,0,0],remaining_seconds:20,...changes});
const ready={configured:true,key:'test-key',enabled:true,status,record:base,fetchedAt:now,fetchOk:true,busy:false,pending:null,now};
test('strict v1 parser, not raw 0 or 1',()=>{
  assert.equal(status.relays[0],0);assert.equal(parseStatus('0'),null);assert.equal(parseStatus('1'),null);
  assert.equal(parseStatus('{"relay1":1}'),null);
  assert.equal(parseStatus({...raw,relays:[0,2,0,0]}),null);
  assert.equal(parseStatus({...raw,ack_seq:1}),null);
  const {boot_time,...withoutBootTime}=raw;
  assert.equal(parseStatus(withoutBootTime).bootTime,null);
  assert.equal(parseStatus({...raw,boot_time:'1798693200'}),null);
  assert.equal(parseStatus({...raw,boot_time:-1}),null);
});
test('OTA status parser accepts scheduled, waiting, active and terminal states',()=>{
  const ota={v:1,boot_id:'boot-A',session_id:'session-A',request_id:'',current_version:'1.0.0',
    target_version:'',state:'IDLE',progress:0,error:'',confirmed:true};
  for(const state of ['IDLE','SCHEDULED','WAITING_FOR_IDLE','WAITING_FOR_NETWORK','CHECKING',
    'UP_TO_DATE','DOWNLOADING','VERIFYING','PENDING_REBOOT','TRIAL_BOOT','CONFIRMED',
    'ROLLED_BACK','FAILED','INTERRUPTED'])
    assert.equal(parseOtaStatus({...ota,state})?.state,state);
  assert.equal(parseOtaStatus({...ota,state:'UNKNOWN'}),null);
});
test('freshness distinguishes recently active, stale, unreachable and future timestamp',()=>{
  assert.equal(availability(base,now).code,'recent');
  assert.equal(availability(base,now+40000).code,'stale');
  assert.equal(availability(base,now+70000).code,'offline');
  assert.equal(availability({recordedAt:new Date(now+6000).toISOString()},now).code,'unknown');
});
test('START only with recent valid OFF status, no fault and no pending action',()=>{
  assert.equal(canStart(ready),true);
  for(const changes of [{enabled:false},{status:null},{key:''},{fetchOk:false},{fetchedAt:now-13000},
    {status:{...status,fault:1}},{status:{...status,relays:[1,0,0,0]}},{pending},{busy:true},{now:now+65000}])
    assert.equal(canStart({...ready,...changes}),false);
});
test('only a fresh new matching device sequence is accepted',()=>{
  assert.equal(matchAck(pending,newer,next()).kind,'matched');
  assert.equal(matchAck(pending,base,next()),null);
  assert.equal(matchAck(pending,newer,status),null);
  assert.equal(matchAck(pending,newer,next({ack_result:'REJECTED'})).kind,'rejected');
});
test('a reboot, intervening commands or different echo is ambiguous',()=>{
  assert.equal(matchAck(pending,newer,next({boot_id:'boot-B'})).kind,'unknown');
  assert.equal(matchAck(pending,newer,next({ack_seq:2})).kind,'unknown');
  assert.equal(matchAck(pending,newer,next({last_command:'1-0'})).kind,'unknown');
});
test('cannot positively acknowledge command without baseline',()=>{
  assert.equal(matchAck(makePending('1-0',null,null,now),newer,next()),null);
});
test('ACK preceding cloud command cannot match',()=>{
  assert.equal(matchAck({...pending,cloudRecordedAt:new Date(now+3000).toISOString()},newer,next()),null);
});
test('timeout means unknown, not OFF, and does not request a retry',()=>{
  assert.equal(pendingMessage(pending,now+1000),null);
  assert.equal(pendingMessage(pending,now+16000).kind,'timeout');
});
