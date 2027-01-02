// Status contract v1. Legacy integer feed values are NOT considered relay state.
export const HEARTBEAT_MS = 15000;
export const FRESH_MS = 30000;
export const STALE_MS = 60000;
export const FETCH_FRESH_MS = 12000;
export const ACK_TIMEOUT_MS = 15000;

const OTA_STATES=new Set(['IDLE','SCHEDULED','WAITING_FOR_IDLE','WAITING_FOR_NETWORK','CHECKING',
  'UP_TO_DATE','DOWNLOADING','VERIFYING','PENDING_REBOOT','TRIAL_BOOT','CONFIRMED',
  'ROLLED_BACK','FAILED','INTERRUPTED']);
const OTA_ID=/^[A-Za-z0-9_-]{1,64}$/;

function validOtaVersion(value) {
  if(typeof value!=='string'||!/^(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,4})$/.test(value))return false;
  const [major,minor,patch]=value.split('.').map(Number);
  return major<=255&&minor<=255&&patch<=65535;
}

export function parseOtaStatus(value) {
  let d;
  try { d=typeof value==='string'?JSON.parse(value):value; }
  catch { return null; }
  if(!d||typeof d!=='object'||Array.isArray(d)||d.v!==1||
      typeof d.boot_id!=='string'||!OTA_ID.test(d.boot_id)||
      typeof d.session_id!=='string'||!OTA_ID.test(d.session_id)||
      typeof d.request_id!=='string'||(d.request_id!==''&&!OTA_ID.test(d.request_id))||
      !validOtaVersion(d.current_version)||
      !(d.target_version===''||validOtaVersion(d.target_version))||
      !OTA_STATES.has(d.state)||!Number.isInteger(d.progress)||d.progress<0||d.progress>100||
      typeof d.error!=='string'||typeof d.confirmed!=='boolean')return null;
  return {bootId:d.boot_id,sessionId:d.session_id,requestId:d.request_id,
    currentVersion:d.current_version,targetVersion:d.target_version,state:d.state,
    progress:d.progress,error:d.error,confirmed:d.confirmed};
}

export function parseStatus(value) {
  let d;
  try { d=typeof value==='string' ? JSON.parse(value) : value; }
  catch { return null; }
  if (!d || typeof d !== 'object' || d.v!==1 ||
      typeof d.boot_id !== 'string' || !d.boot_id || d.boot_id.length>80 ||
      (d.boot_time!==undefined&&(!Number.isSafeInteger(d.boot_time)||d.boot_time<0)) ||
      !Number.isSafeInteger(d.ack_seq) || d.ack_seq<0 ||
      !Array.isArray(d.relays) || d.relays.length!==4 ||
      !d.relays.every(x=>x===0||x===1) ||
      !Number.isSafeInteger(d.fault) || d.fault<0 ||
      !Number.isSafeInteger(d.remaining_seconds) || d.remaining_seconds<0 ||
      typeof d.last_command!=='string' ||
      !['NONE','OK','REJECTED'].includes(d.ack_result)) return null;
  if (d.ack_seq===0 && (d.last_command!=='' || d.ack_result!=='NONE')) return null;
  if (d.ack_seq>0 && (d.last_command==='' || d.ack_result==='NONE')) return null;
  if (d.relays[0]===0 && d.remaining_seconds!==0) return null;
  return {v:1,bootId:d.boot_id,bootTime:d.boot_time??null,ackSeq:d.ack_seq,relays:d.relays.slice(),fault:d.fault,
    remainingSeconds:d.remaining_seconds,lastCommand:d.last_command,ackResult:d.ack_result};
}

export function timestampMs(date) {
  const time = typeof date==='string' ? Date.parse(date) : NaN;
  return Number.isFinite(time) ? time : null;
}

export function availability(record, now=Date.now()) {
  const time=timestampMs(record?.recordedAt);
  if (time===null || time>now+5000) return {code:'unknown',ageMs:null};
  const ageMs=Math.max(0,now-time);
  return {code:ageMs<=FRESH_MS?'recent':ageMs<=STALE_MS?'stale':'offline',ageMs};
}

export function canStart({configured, key, enabled, status, record, fetchedAt, fetchOk, busy, pending, now=Date.now()}) {
  return Boolean(configured && key && enabled && !busy && !pending && fetchOk &&
    fetchedAt!==null && fetchedAt<=now && now-fetchedAt<=FETCH_FRESH_MS &&
    availability(record,now).code==='recent' && status &&
    status.relays[0]===0 && status.fault===0);
}

export function makePending(command, record, status, now=Date.now()) {
  return {command, startedAt:now, deadline:now+ACK_TIMEOUT_MS, postState:'sending',
    bootId:status?.bootId??null, priorAckSeq:status?.ackSeq??null,
    priorRecordId:record?.id??null, priorRecordedAt:record?.recordedAt??null,
    cloudRecordedAt:null};
}

// No exact command ID in legacy payload. Matching one new ACK is evidence, not
// cryptographic or exactly-once proof. A different boot/sequence is ambiguous.
export function matchAck(pending, record, status) {
  if (!pending || !status || !record || pending.bootId===null) return null;
  if (status.bootId!==pending.bootId) return {kind:'unknown',message:'Device rebooted; command outcome is unknown.'};
  if (status.ackSeq<=pending.priorAckSeq) return null;
  if (status.ackSeq!==pending.priorAckSeq+1)
    return {kind:'unknown',message:'Multiple commands were reported; this command cannot be attributed reliably.'};
  if (status.lastCommand!==pending.command)
    return {kind:'unknown',message:'A different command was reported; outcome is ambiguous.'};
  const actual=timestampMs(record.recordedAt), prior=timestampMs(pending.priorRecordedAt),
    cloud=timestampMs(pending.cloudRecordedAt);
  if (actual===null || (record.id && pending.priorRecordId && record.id===pending.priorRecordId) ||
      (prior!==null && actual<prior) || (cloud!==null && actual<cloud)) return null;
  if (status.ackResult==='REJECTED') return {kind:'rejected',message:'Device reported the matching command was rejected.'};
  if (status.ackResult==='OK') return {kind:'matched',message:'Device reported the matching command was executed. Relay state below is the latest report.'};
  return null;
}

export function pendingMessage(pending, now=Date.now()) {
  if (!pending) return null;
  if (now>=pending.deadline) return {kind:'timeout',message:'No matching acknowledgement before timeout. Outcome unknown; do not assume the pump is OFF.'};
  return null;
}
