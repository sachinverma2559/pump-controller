import { feedUrl, getLatest, postCommand, buildCommand, postOtaUpdate, MAX_RUN_SECONDS, ApiError } from './api.js?v=9';
import { parseStatus, parseOtaStatus, availability, canStart, makePending, matchAck,
  pendingMessage, ACK_TIMEOUT_MS } from './protocol.js?v=9';

const $ = id => document.getElementById(id);
const SETTINGS = 'pump-controller-v2-settings';
const COMMAND_STATE = 'pump-controller-v2-command';
const DEFAULT = {username:'', statusFeed:'pump-input', commandFeed:'pump-command',
  otaStatusFeed:'pump-ota-status', otaCommandFeed:'pump-ota-command', key:'', remember:false, enabled:false};
let config={...DEFAULT}, record=null, status=null, fetchedAt=null, fetchOk=false, fetchError='', 
  activeRead=null, sending=false, sendingCommand=null, pending=null, outcome=null,
  nextReadAt=0, rateLimitUntil=0, otaDevice=null, otaCheckedAt=null, otaBusy=false,
  otaMessage='', otaMessageMode='neutral', otaCommandPending=false, otaStateBeforeCommand=null,
  otaStatusReading=false, nextOtaReadAt=0;
const readStorage = key => {try{return JSON.parse(localStorage.getItem(key)||'null');}catch{return null;}};
const writeStorage = (key,value) => {try{localStorage.setItem(key,JSON.stringify(value));return true;}catch{return false;}};
const removeStorage = key => {try{localStorage.removeItem(key);}catch{}};
const scope = () => [config.username,config.statusFeed,config.commandFeed].join('/');
const configured = () => Boolean(config.username && config.statusFeed && config.commandFeed);
const otaConfigured = () => Boolean(config.username && config.otaStatusFeed && config.otaCommandFeed);
const readConfig = () => {
  const saved=readStorage(SETTINGS);
  if (saved) {
    for (const k of ['username','statusFeed','commandFeed','otaStatusFeed','otaCommandFeed'])
      if(typeof saved[k]==='string') config[k]=saved[k];
    config.remember=saved.remember===true; config.enabled=saved.enabled===true;
    config.key=config.remember && typeof saved.key==='string'?saved.key:'';
  } else {
    const old=readStorage('adafruit-feed-reader-v1');
    if (typeof old?.username==='string') config.username=old.username;
  }
};
function saveCommand() {
  writeStorage(COMMAND_STATE,{scope:scope(),pending,outcome});
}
function restoreCommand() {
  const saved=readStorage(COMMAND_STATE);
  if (saved?.scope!==scope()) return;
  if (saved.outcome && typeof saved.outcome.message==='string') outcome=saved.outcome;
  if (saved.pending && typeof saved.pending.command==='string' && Number.isFinite(saved.pending.deadline)) {
    pending=saved.pending;
    // A reload never resends a possibly completed POST.
    if (pending.postState==='sending') pending.postState='uncertain';
  }
}
function badge(id,text,mode='neutral') {
  $(id).textContent=text; $(id).className='badge '+mode;
}
function connectionStatus(text,mode='neutral') {
  $('connection-label').textContent=text;
  $('badge').className='connection-status '+mode;
}
function showSettings(show) {
  $('settings').hidden=!show;
  $('settings-toggle').setAttribute('aria-expanded',String(show));
}
function fillSettings() {
  $('username').value=config.username;
  $('status-feed').value=config.statusFeed;
  $('command-feed').value=config.commandFeed;
  $('ota-status-feed').value=config.otaStatusFeed;
  $('ota-command-feed').value=config.otaCommandFeed;
  $('key').value=config.key;
  $('remember').checked=config.remember;
  $('enable-control').checked=config.enabled;
}
function formatDate(value) {
  if (value===null || value===undefined || value==='') return '—';
  const date=new Date(value);
  return Number.isNaN(date.getTime())?'Unknown':date.toLocaleString();
}
function ageText(ms) {
  if (ms===null) return '';
  const seconds=Math.floor(ms/1000);
  return seconds<60 ? seconds+'s ago' : Math.floor(seconds/60)+'m ago';
}
function startAllowed(ignoreSending=false) {
  return canStart({configured:configured(),key:config.key,enabled:config.enabled,status,record,fetchedAt,fetchOk,
    busy:!ignoreSending&&sending,pending,now:Date.now()});
}
function stopAllowed() {
  return Boolean(configured() && config.key && config.enabled && !sending && fetchOk && status &&
    availability(record).code==='recent');
}
function auxiliaryAllowed() {
  const now=Date.now();
  return Boolean(configured()&&config.key&&config.enabled&&fetchOk&&status&&fetchedAt!==null&&
    now-fetchedAt<=12000&&availability(record,now).code==='recent'&&!sending&&!pending);
}
function finish(kind,message,command=pending?.command) {
  outcome={kind,message,command:command??'',at:Date.now()};
  pending=null;
  saveCommand();
}
function renderOta() {
  const state=otaDevice?.state??'NOT CHECKED';
  const mode=otaDevice?.state==='FAILED'||otaDevice?.state==='ROLLED_BACK'||otaDevice?.state==='INTERRUPTED'?'error':
    otaDevice?.confirmed||otaDevice?.state==='UP_TO_DATE'?'success':otaDevice?'pending':'neutral';
  badge('ota-state-badge',state,mode);
  $('header-fw-version').textContent='FW: '+(otaDevice?.currentVersion?'v'+otaDevice.currentVersion:'—');
  $('ota-progress').textContent=otaDevice?otaDevice.progress+'%':'—';
  $('ota-checked').textContent=formatDate(otaCheckedAt);
  $('ota-command-feed-label').textContent=config.otaCommandFeed||'—';
  $('ota-status-feed-label').textContent=config.otaStatusFeed||'—';
  const locked=Boolean(otaDevice&&['SCHEDULED','WAITING_FOR_IDLE','WAITING_FOR_NETWORK','CHECKING','DOWNLOADING','VERIFYING','PENDING_REBOOT','TRIAL_BOOT'].includes(state));
  $('ota-check').disabled=!otaConfigured()||!config.key||!config.enabled||otaBusy||otaCommandPending||locked||sending||Boolean(pending);
  $('ota-check').textContent=otaBusy?'Sending…':locked?'Update in progress':'Request firmware update';
  $('ota-check').classList.toggle('is-loading',otaBusy);
  $('ota-refresh').disabled=!otaConfigured()||!config.key||otaStatusReading;
  const messages={IDLE:'Ready for updates',SCHEDULED:'Update check scheduled in 5 minutes',
    WAITING_FOR_IDLE:'Waiting for pump to stop',WAITING_FOR_NETWORK:'Waiting for network',
    CHECKING:'Checking for firmware updates',UP_TO_DATE:'Latest firmware installed',
    DOWNLOADING:`Downloading firmware — ${otaDevice?.progress??0}%`,VERIFYING:'Verifying firmware',
    PENDING_REBOOT:'Restarting device',TRIAL_BOOT:'Validating new firmware',
    CONFIRMED:'Firmware confirmed',ROLLED_BACK:'Previous firmware restored',
    FAILED:'Firmware update failed'+(otaDevice?.error?': '+otaDevice.error:''),
    INTERRUPTED:'Update interrupted'};
  $('ota-message').textContent=otaMessage||messages[state]||'Read firmware update status from the device.';
  $('ota-message').className='message ota-message '+otaMessageMode;
}
// Always evaluate new status first; app may have been closed during the ACK.
function checkPending(permitTimeout=true) {
  if (!pending || sending) return;
  const result=matchAck(pending,record,status);
  if (result) {finish(result.kind,result.message);return;}
  if (permitTimeout) {
    const result=pendingMessage(pending);
    if(result) finish(result.kind,result.message);
  }
}
function render() {
  const a=availability(record), fresh=a.code==='recent' && fetchOk;
  const confirmed=fresh && Boolean(status);
  const age=ageText(a.ageMs);
  $('recorded').textContent=record?formatDate(record.recordedAt)+(age?' ('+age+')':''):'—';
  $('connection-time').textContent=record?.recordedAt?
    'Last report: '+formatDate(record.recordedAt)+(age?' · '+age:''):'No device report yet';
  $('device-boot-time').textContent=status?.bootTime>0?
    'Last reboot: '+formatDate(status.bootTime*1000):'Last reboot: —';
  $('fetched').textContent=formatDate(fetchedAt);
  $('status-feed-label').textContent=config.statusFeed||'—';
  $('command-feed-label').textContent=config.commandFeed||'—';
  $('raw').textContent=record?.value??'—';
  $('boot-id').textContent=status?.bootId??'—';
  $('ack-seq').textContent=status?.ackSeq??'—';
  $('fault').textContent=status?.fault??'—';
  if (!configured()) {connectionStatus('Not configured');$('message').textContent='Configure the Adafruit feeds to begin.';}
  else if(fetchError) {connectionStatus('Offline','error');$('message').textContent=fetchError+' Last recorded data may be stale.';}
  else if(activeRead&&Date.now()-activeRead.startedAt>1200) {connectionStatus('Taking longer…','pending');$('message').textContent='Still fetching status from Adafruit IO. This can take a little longer on mobile data.';}
  else if (!record) {connectionStatus(activeRead?(Date.now()-activeRead.startedAt>1200?'Taking longer…':'Connecting…'):'Offline',activeRead?'pending':'error');$('message').textContent=activeRead?'Fetching device status from Adafruit IO.':'Waiting for the latest status feed value.';}
  else if (a.code==='recent' && status) {
    connectionStatus('Online','success');
    $('message').textContent='Device status is up to date.';
  } else if (a.code==='recent') {
    connectionStatus('Unverified','pending');
    $('message').textContent='Feed has recent data, but not the required firmware status format. START is disabled.';
  } else if(a.code==='stale') {
    connectionStatus('Offline','pending');
    $('message').textContent='The last device report is old; live state is unknown.';
  } else {
    connectionStatus('Offline','error');
    $('message').textContent='No recent valid timestamp. Check the device and connection.';
  }
  for(const i of [1,3,4]) {
    const value=status?.relays[i-1];
    badge('relay-'+i+'-status',value===undefined?'Unknown':confirmed?(value?'ON':'OFF'):(value?'Last ON':'Last OFF'),
      confirmed?(value?'success':'neutral'):'neutral');
  }
  $('pump-state').textContent=confirmed?(status.relays[0]?'Pump ON':'Pump OFF'):'Unknown';
  $('pump-state').className='pump-state '+(confirmed?(status.relays[0]?'on':'off'):'unknown');
  $('pump-on-symbol').hidden=!(confirmed&&status.relays[0]===1);
  $('unknown-cover').hidden=confirmed;
  $('remaining').textContent=confirmed?(status.relays[0]?
    'Last reported remaining: '+status.remainingSeconds+' seconds.':'Pump was reported OFF.'):
    (status?'Last reported relay 1: '+(status.relays[0]?'ON':'OFF')+'. Current state unverified.':'Waiting for valid firmware status.');
  const duration=Number($('minutes').value)*60;
  const validDuration=Number.isInteger(duration)&&duration>=1&&duration<=MAX_RUN_SECONDS;
  $('minutes').disabled=!confirmed;
  $('start').disabled=!startAllowed()||!validDuration||Boolean(pending);
  $('stop').disabled=!stopAllowed();
  for(const relay of [3,4]) {
    const value=status?.relays[relay-1], allowed=auxiliaryAllowed();
    $('relay-'+relay+'-on').disabled=!allowed||value===1;
    $('relay-'+relay+'-off').disabled=!allowed||value===0;
  }
  $('refresh').disabled=!configured()||Boolean(activeRead)||Date.now()<rateLimitUntil;
  if(sending) $('control-hint').textContent='Sending request. Use physical STOP if urgent.';
  else if(!config.enabled) $('control-hint').textContent='Live control is disabled. Enable it in Settings after firmware testing.';
  else if(!config.key) $('control-hint').textContent='Enter an API key to enable control.';
  else if(!confirmed) $('control-hint').textContent='START and STOP are locked until a recent valid device status is received.';
  else if(pending) $('control-hint').textContent='Waiting for acknowledgement. STOP remains available while status is recent.';
  else if(status.fault!==0) $('control-hint').textContent='Device reported fault '+status.fault+'. START is blocked.';
  else if(status.relays[0]) $('control-hint').textContent='Pump is already reported ON. Stop it before another start.';
  else if(!validDuration) $('control-hint').textContent='Enter a whole number of minutes between 1 and 60.';
  else $('control-hint').textContent='Timed START requires confirmation; the device enforces the duration.';
  if(pending) {
    badge('ack-badge',pending.postState==='sending'?'Sending':pending.postState==='accepted'?'Cloud accepted':'Uncertain','pending');
    $('command-text').textContent='Command: '+pending.command;
    $('ack-message').textContent=pending.postState==='sending'?'Sending to Adafruit IO…':
      pending.postState==='accepted'?'Adafruit stored the command. Waiting for a matching device report.':
      'The POST outcome is uncertain. Waiting for device feedback; no automatic retry.';
  } else if(outcome) {
    const labels={matched:'Device ACK',rejected:'Failed',timeout:'Outcome unknown',unknown:'Outcome unknown',failed:'Failed'};
    badge('ack-badge',labels[outcome.kind]??'Outcome unknown',outcome.kind==='matched'?'success':outcome.kind==='rejected'||outcome.kind==='failed'?'error':'pending');
    $('command-text').textContent='Command: '+(outcome.command||'—')+' · '+formatDate(outcome.at);
    $('ack-message').textContent=outcome.message;
    $('ack-dismiss').hidden=false;
  } else {
    badge('ack-badge','None');$('command-text').textContent='No command sent.';$('ack-message').textContent='';
  }
  $('command-symbol').hidden=!(outcome && (outcome.kind==='rejected'||outcome.kind==='failed'));
  const loadingCommand=pending?.command??(sending?sendingCommand:null);
  $('start').classList.toggle('is-loading',loadingCommand!==null&&loadingCommand!=='1-0');
  $('stop').classList.toggle('is-loading',loadingCommand==='1-0');
  $('ack-dismiss').hidden=!outcome;
  renderOta();
}
function interruptRead() {
  if(activeRead){activeRead.controller.abort();activeRead=null;}
}
function resetRead() {
  interruptRead();record=null;status=null;fetchedAt=null;fetchOk=false;fetchError='';nextReadAt=0;rateLimitUntil=0;
}
function fetchLatest() {
  if(!configured() || Date.now()<rateLimitUntil) return Promise.resolve(false);
  if(activeRead) return activeRead.promise;
  const current={controller:new AbortController(),promise:null,startedAt:Date.now()}, expectedScope=scope();
  activeRead=current;
  const timeout=setTimeout(()=>current.controller.abort(),9000);
  current.promise=(async()=>{
    try {
      const result=await getLatest({username:config.username,feed:config.statusFeed,key:config.key},fetch,current.controller.signal);
      if(activeRead!==current || scope()!==expectedScope) return false;
      record=result;status=parseStatus(result.value);fetchedAt=Date.now();fetchOk=true;fetchError='';
      checkPending();
      return true;
    } catch(error) {
      if(activeRead!==current || scope()!==expectedScope) return false;
      fetchOk=false;
      fetchError=current.controller.signal.aborted?'Status request timed out.':
        error instanceof TypeError?'Could not reach Adafruit IO. Check internet access and browser permissions.':error.message;
      if(error instanceof ApiError && error.status===429) rateLimitUntil=Date.now()+30000;
      checkPending();
      return false;
    } finally {
      clearTimeout(timeout);
      if(activeRead===current){activeRead=null;nextReadAt=Date.now()+(pending?1000:5000);render();}
    }
  })();
  render();
  return current.promise;
}

async function refreshOtaStatus() {
  if(!otaConfigured()||!config.key||otaBusy||otaStatusReading)return false;
  otaStatusReading=true;
  const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),9000);
  try {
    const otaRecord=await getLatest({username:config.username,feed:config.otaStatusFeed,key:config.key},fetch,controller.signal);
    const device=parseOtaStatus(otaRecord.value);
    if(!device)throw new Error('OTA status feed does not contain a valid firmware status record.');
    otaDevice=device;otaCheckedAt=Date.now();otaMessage='';otaMessageMode='neutral';
    const active=['SCHEDULED','WAITING_FOR_IDLE','WAITING_FOR_NETWORK','CHECKING','DOWNLOADING','VERIFYING','PENDING_REBOOT','TRIAL_BOOT','UP_TO_DATE','CONFIRMED','ROLLED_BACK','FAILED','INTERRUPTED'];
    if(otaCommandPending&&active.includes(device.state)&&device.state!==otaStateBeforeCommand)otaCommandPending=false;
    render();return true;
  } catch(error) {
    otaMessage=controller.signal.aborted?'OTA status request timed out.':error.message;
    otaMessageMode='error';render();return false;
  } finally {clearTimeout(timer);otaStatusReading=false;nextOtaReadAt=Date.now()+5000;}
}

async function checkOtaAndRequest() {
  if(otaBusy||otaCommandPending||!otaConfigured()||!config.key||!config.enabled||sending||pending)return;
  const active=otaDevice&&['SCHEDULED','WAITING_FOR_IDLE','WAITING_FOR_NETWORK','CHECKING','DOWNLOADING','VERIFYING','PENDING_REBOOT','TRIAL_BOOT'].includes(otaDevice.state);
  if(active)return;
  if(!window.confirm('Send UPDATE to the pump? The device will check for firmware and schedule installation.'))return;
  otaBusy=true;otaCommandPending=true;otaStateBeforeCommand=otaDevice?.state??'IDLE';
  otaMessage='Sending update request to Adafruit IO…';otaMessageMode='pending';render();
  const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),9000);
  try {
    await postOtaUpdate({username:config.username,feed:config.otaCommandFeed,key:config.key},fetch,controller.signal);
    otaMessage='Adafruit IO accepted UPDATE. Waiting for the device status.';otaMessageMode='pending';
  } catch(error) {
    otaMessage=controller.signal.aborted?'Update request timed out. Check device status before trying again.':
      'Update request failed: '+error.message;
    otaMessageMode='error';
    // An HTTP rejection is definitive; a transport failure may follow an accepted write.
    if(error instanceof ApiError)otaCommandPending=false;
  } finally {clearTimeout(timer);otaBusy=false;render();}
}

async function execute(command) {
  // Invoked only by a manual button handler; never on load or reconnect.
  pending=makePending(command,record,status);
  outcome=null;saveCommand();render();
  const abort=new AbortController(), timer=setTimeout(()=>abort.abort(),8000);
  try {
    const receipt=await postCommand({username:config.username,feed:config.commandFeed,key:config.key},command,fetch,abort.signal);
    pending.cloudRecordedAt=receipt.recordedAt;
    pending.postState='accepted';
    pending.deadline=Date.now()+ACK_TIMEOUT_MS;
    saveCommand();
  } catch(error) {
    if(error instanceof ApiError && [400,401,403,404,422,429].includes(error.status)) {
      finish('failed','Adafruit did not accept the command: '+error.message,command);
    } else {
      pending.postState='uncertain';
      pending.deadline=Date.now()+ACK_TIMEOUT_MS;
      saveCommand();
    }
  } finally {
    clearTimeout(timer);sending=false;sendingCommand=null;
    checkPending();render();
    // A GET is safe to retry; a POST is never resent.
    nextReadAt=0;
    if(document.visibilityState==='visible') fetchLatest();
  }
}
async function setAuxRelay(relay,value) {
  if(!auxiliaryAllowed())return;
  const command=buildCommand(relay,value);
  sending=true;sendingCommand=command;render();
  await execute(command);
}
$('start').addEventListener('click',async()=>{
  const seconds=Number($('minutes').value)*60;
  if(!startAllowed()||!Number.isInteger(seconds)||seconds<1||seconds>MAX_RUN_SECONDS) return;
  if(!window.confirm('Start the pump for '+Number($('minutes').value)+' minute(s)?')) return;
  sending=true;sendingCommand='1-'+seconds;render();
  // The user explicitly requested START; re-check current status just before POST.
  const ok=await fetchLatest();
  if(!ok||!startAllowed(true)){
    sending=false;sendingCommand=null; outcome={kind:'failed',command:buildCommand(1,seconds),message:'START was not sent: fresh, safe device state could not be verified.',at:Date.now()};
    saveCommand();render();return;
  }
  await execute(buildCommand(1,seconds));
});
$('stop').addEventListener('click', async()=>{
  if(!stopAllowed()) return;
  sending=true;sendingCommand='1-0';render();
  // STOP may supersede a pending START. Never delay STOP for a status query.
  await execute(buildCommand(1,0));
});
$('relay-3-on').addEventListener('click',()=>setAuxRelay(3,1));
$('relay-3-off').addEventListener('click',()=>setAuxRelay(3,0));
$('relay-4-on').addEventListener('click',()=>setAuxRelay(4,1));
$('relay-4-off').addEventListener('click',()=>setAuxRelay(4,0));
$('minutes').addEventListener('input',render);
$('ack-dismiss').addEventListener('click',()=>{outcome=null;saveCommand();render();});
$('refresh').addEventListener('click',()=>fetchLatest());
$('ota-check').addEventListener('click',checkOtaAndRequest);
$('ota-refresh').addEventListener('click',refreshOtaStatus);
$('settings-toggle').addEventListener('click',()=>showSettings($('settings').hidden));
$('config-form').addEventListener('submit',event=>{
  event.preventDefault();$('settings-error').textContent='';
  if(sending||pending||otaBusy||otaCommandPending){$('settings-error').textContent='Wait for the current command or OTA request outcome before changing settings.';return;}
  const next={username:$('username').value.trim(),statusFeed:$('status-feed').value.trim(),commandFeed:$('command-feed').value.trim(),
    otaStatusFeed:$('ota-status-feed').value.trim(),otaCommandFeed:$('ota-command-feed').value.trim(),
    key:$('key').value.trim(),remember:$('remember').checked,enabled:$('enable-control').checked};
  try{
    feedUrl(next.username,next.statusFeed);feedUrl(next.username,next.commandFeed,false);
    feedUrl(next.username,next.otaStatusFeed);feedUrl(next.username,next.otaCommandFeed,false);
    if(new Set([next.statusFeed,next.commandFeed,next.otaStatusFeed,next.otaCommandFeed]).size!==4)
      throw new Error('Pump and OTA feeds must all be different.');
    if(next.enabled&&!next.key)throw new Error('A key is required to enable live control.');
  }catch(error){$('settings-error').textContent=error.message;return;}
  const prevScope=scope();
  config=next;resetRead();
  if(scope()!==prevScope){pending=null;outcome=null;removeStorage(COMMAND_STATE);}
  // The only way to persist the key is the user's explicit checkbox.
  const saved={...config,key:config.remember?config.key:''};
  if(!writeStorage(SETTINGS,saved)){
    removeStorage(SETTINGS);
    $('settings-error').textContent='Settings could not be saved in this browser. They will work until you close the page.';
  }else showSettings(false);
  render();fetchLatest();
});
$('clear').addEventListener('click',()=>{
  if(sending||pending||otaBusy||otaCommandPending){$('settings-error').textContent='Wait for the current command or OTA request outcome before clearing settings.';return;}
  resetRead();config={...DEFAULT};pending=null;outcome=null;
  otaDevice=null;otaCheckedAt=null;otaMessage='';otaCommandPending=false;otaStateBeforeCommand=null;
  removeStorage(SETTINGS);removeStorage(COMMAND_STATE);removeStorage('pump-controller-v2-ota-request');removeStorage('adafruit-feed-reader-v1');
  fillSettings();$('settings-error').textContent='';showSettings(true);render();
});
readConfig();restoreCommand();fillSettings();render();
if(!configured()||!config.key)showSettings(true);
if(configured())fetchLatest();
if(otaConfigured()&&config.key)refreshOtaStatus();

// Poll only in the foreground; fetch immediately when the app is reopened.
// A pending ACK uses 1 s GET polling; normal status uses 5 s GET polling.
setInterval(()=>{
  if(document.visibilityState!=='visible')return;
  if(!activeRead && fetchedAt!==null)checkPending();
  if(configured()&&!activeRead&&Date.now()>=Math.max(nextReadAt,rateLimitUntil))fetchLatest();
  const otaActive=otaDevice&&['SCHEDULED','WAITING_FOR_IDLE','WAITING_FOR_NETWORK','CHECKING','DOWNLOADING','VERIFYING','PENDING_REBOOT','TRIAL_BOOT'].includes(otaDevice.state);
  if(otaConfigured()&&config.key&&(otaCommandPending||otaActive)&&Date.now()>=nextOtaReadAt)refreshOtaStatus();
  render();
},1000);
document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState==='visible'){
    if(configured())fetchLatest();
    if(otaConfigured()&&config.key)refreshOtaStatus();
  }
});
window.addEventListener('pageshow',event=>{if(event.persisted&&configured())fetchLatest();});
if('serviceWorker' in navigator && location.protocol==='https:')navigator.serviceWorker.register('./sw.js').catch(()=>{});
