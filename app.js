import { feedUrl, getLatest, postCommand, buildCommand, getOtaManifest, checkOtaArtifact,
  buildOtaCommand, compareOtaVersions, postOtaCommand, MAX_RUN_SECONDS, ApiError } from './api.js?v=5';
import { parseStatus, parseOtaStatus, availability, canStart, makePending, matchAck,
  pendingMessage, ACK_TIMEOUT_MS } from './protocol.js?v=5';

const $ = id => document.getElementById(id);
const SETTINGS = 'pump-controller-v2-settings';
const COMMAND_STATE = 'pump-controller-v2-command';
const OTA_REQUEST_STATE = 'pump-controller-v2-ota-request';
const DEFAULT = {username:'', statusFeed:'pump-input', commandFeed:'pump-command',
  otaStatusFeed:'pump-ota-status', otaCommandFeed:'pump-ota-command', key:'', remember:false, enabled:false};
let config={...DEFAULT}, record=null, status=null, fetchedAt=null, fetchOk=false, fetchError='', 
  activeRead=null, sending=false, sendingCommand=null, pending=null, outcome=null,
  nextReadAt=0, rateLimitUntil=0, otaDevice=null, otaManifest=null, otaCheckedAt=null,
  otaBusy=false, otaMessage='', otaMessageMode='neutral', otaRequest=null, otaCommandPreview='';
const readStorage = key => {try{return JSON.parse(localStorage.getItem(key)||'null');}catch{return null;}};
const writeStorage = (key,value) => {try{localStorage.setItem(key,JSON.stringify(value));return true;}catch{return false;}};
const removeStorage = key => {try{localStorage.removeItem(key);}catch{}};
const scope = () => [config.username,config.statusFeed,config.commandFeed].join('/');
const configured = () => Boolean(config.username && config.statusFeed && config.commandFeed);
const otaConfigured = () => Boolean(config.username && config.otaStatusFeed && config.otaCommandFeed);
const otaScope = () => [config.username,config.otaStatusFeed,config.otaCommandFeed].join('/');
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
function saveOtaRequest() {
  if(otaRequest) writeStorage(OTA_REQUEST_STATE,{scope:otaScope(),command:otaRequest,startedAt:Date.now()});
  else removeStorage(OTA_REQUEST_STATE);
}
function restoreOtaRequest() {
  const saved=readStorage(OTA_REQUEST_STATE), command=saved?.command;
  if(saved?.scope!==otaScope()||!command||command.v!==1||command.action!=='update'||
      typeof command.request_id!=='string'||typeof command.boot_id!=='string'||
      typeof command.session_id!=='string'||!Number.isSafeInteger(command.expires_at)) {
    removeStorage(OTA_REQUEST_STATE);return;
  }
  if(Date.now()>command.expires_at*1000+30000) {removeStorage(OTA_REQUEST_STATE);return;}
  otaRequest=command;
  otaCommandPreview=JSON.stringify(command,null,2);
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
function finish(kind,message,command=pending?.command) {
  outcome={kind,message,command:command??'',at:Date.now()};
  pending=null;
  saveCommand();
}
function renderOta() {
  const state=otaDevice?.state??'NOT CHECKED';
  const mode=otaDevice?.state==='FAILED'||otaDevice?.state==='ROLLED_BACK'||otaDevice?.state==='INTERRUPTED'?'error':
    otaDevice?.confirmed?'success':otaDevice?'pending':'neutral';
  badge('ota-state-badge',state,mode);
  $('ota-current-version').textContent=otaDevice?.currentVersion??'—';
  $('ota-available-version').textContent=otaManifest?.version??'—';
  $('ota-progress').textContent=otaDevice?otaDevice.progress+'%':'—';
  $('ota-device-session').textContent=otaDevice?.sessionId??'—';
  $('ota-checked').textContent=formatDate(otaCheckedAt);
  $('ota-command-feed-label').textContent=config.otaCommandFeed||'—';
  $('ota-status-feed-label').textContent=config.otaStatusFeed||'—';
  $('ota-check').disabled=!otaConfigured()||!config.key||!config.enabled||otaBusy||sending||Boolean(pending);
  $('ota-check').textContent=otaBusy?'Checking…':otaRequest?'Refresh OTA status':'Check & install update';
  $('ota-check').classList.toggle('is-loading',otaBusy);
  $('ota-message').textContent=otaMessage||'Check the release manifest and current device session before requesting an update.';
  $('ota-message').className='message ota-message '+otaMessageMode;
  $('ota-command-preview').textContent=otaCommandPreview||'—';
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
  for(let i=1;i<=4;i++) {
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

const OTA_ACTIVE_STATES=new Set(['CHECKING','DOWNLOADING','VERIFYING','PENDING_REBOOT','TRIAL_BOOT']);
const OTA_TERMINAL_STATES=new Set(['CONFIRMED','FAILED','ROLLED_BACK','INTERRUPTED']);
function finishOtaRequest(device) {
  if(!otaRequest)return false;
  if(device.requestId===otaRequest.request_id&&OTA_TERMINAL_STATES.has(device.state)) {
    const success=device.state==='CONFIRMED'&&device.confirmed;
    const detail=device.error?` (${device.error})`:'';
    otaMessage=success?`Device confirmed version ${device.currentVersion}.`:
      `OTA finished in state ${device.state}${detail}.`;
    otaMessageMode=success?'success':'error';
    otaRequest=null;saveOtaRequest();
    return true;
  }
  if(Date.now()>otaRequest.expires_at*1000+30000) {
    otaMessage='No matching OTA result arrived before the request expired. Check device status before trying again.';
    otaMessageMode='pending';
    otaRequest=null;saveOtaRequest();
    return true;
  }
  otaMessage=device.requestId===otaRequest.request_id?
    `Device reports ${device.state}${device.state==='DOWNLOADING'?` (${device.progress}%)`:''}; check again for the result.`:
    'Request was sent once. Waiting for the device to report the matching request; it will not be resent.';
  otaMessageMode='pending';
  return true;
}

async function checkOtaAndRequest() {
  if(otaBusy||!otaConfigured()||!config.key||!config.enabled||sending||pending)return;
  otaBusy=true;otaMessage='Refreshing pump status, OTA status, and the release manifest…';otaMessageMode='pending';render();
  const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),12000);
  let commandPosted=false;
  try {
    if(otaRequest) {
      const otaRecord=await getLatest({username:config.username,feed:config.otaStatusFeed,key:config.key},fetch,controller.signal);
      const device=parseOtaStatus(otaRecord.value);
      if(!device)throw new Error('OTA status feed does not contain a valid firmware status record.');
      otaDevice=device;otaCheckedAt=Date.now();render();
      finishOtaRequest(device);
      return;
    }

    const pumpFresh=await fetchLatest();
    if(!pumpFresh||!status||availability(record).code!=='recent')
      throw new Error('A recent pump status is required before an OTA request.');
    const manifestUrl=new URL('./firmware/manifest.json',document.baseURI).href;
    const [manifest,otaRecord]=await Promise.all([
      getOtaManifest(manifestUrl,fetch,controller.signal),
      getLatest({username:config.username,feed:config.otaStatusFeed,key:config.key},fetch,controller.signal)
    ]);
    const device=parseOtaStatus(otaRecord.value);
    if(!device)throw new Error('OTA status feed does not contain a valid firmware status record.');
    otaManifest=manifest;otaDevice=device;otaCheckedAt=Date.now();
    render();
    await checkOtaArtifact(new URL('./firmware/'+manifest.filename,document.baseURI).href,
      manifest.size,fetch,controller.signal);

    if(device.bootId!==status.bootId)
      throw new Error('Pump and OTA status have different boot IDs. Refresh after the device publishes current OTA status.');
    if(!device.confirmed)
      throw new Error('The running image is not confirmed yet. Wait for its OTA trial to finish.');
    if(OTA_ACTIVE_STATES.has(device.state))
      throw new Error(`The device is already busy with OTA state ${device.state}.`);
    if(status.fault!==0||status.remainingSeconds!==0||status.relays.some(Boolean))
      throw new Error('OTA is blocked while a relay is ON, a timer is active, or a device fault is reported.');

    const comparison=compareOtaVersions(manifest.version,device.currentVersion);
    if(comparison===0) {
      otaMessage=`Device is already running ${device.currentVersion}; no OTA command was sent.`;
      otaMessageMode='success';return;
    }
    if(comparison<0) {
      otaMessage=`Manifest version ${manifest.version} is older than installed ${device.currentVersion}; firmware policy does not allow downgrade requests.`;
      otaMessageMode='error';return;
    }
    if(!window.confirm(`Install pump firmware ${manifest.version}? The current version is ${device.currentVersion}. The pump must remain idle while the device checks and installs it.`)) {
      otaMessage='Update cancelled. No command was sent.';otaMessageMode='neutral';return;
    }

    const command=buildOtaCommand({version:manifest.version,bootId:device.bootId,sessionId:device.sessionId});
    otaCommandPreview=JSON.stringify(command,null,2);
    otaRequest=command;saveOtaRequest();commandPosted=true;render();
    const receipt=await postOtaCommand({username:config.username,feed:config.otaCommandFeed,key:config.key},
      command,fetch,controller.signal);
    otaMessage=`Adafruit accepted request ${command.request_id}. Device acceptance and installation are not confirmed yet; refresh OTA status to follow it.`;
    otaMessageMode='pending';
    if(receipt.recordedAt)otaCheckedAt=Date.now();
  } catch(error) {
    if(commandPosted&&error instanceof ApiError&&[400,401,403,404,422,429].includes(error.status)) {
      otaRequest=null;saveOtaRequest();
    }
    otaMessage=controller.signal.aborted?'OTA check timed out. No automatic retry was made.':
      commandPosted?'OTA POST outcome is uncertain. Refresh OTA status; the command will not be resent.':error.message;
    otaMessageMode='error';
  } finally {
    clearTimeout(timer);otaBusy=false;render();
  }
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
$('minutes').addEventListener('input',render);
$('ack-dismiss').addEventListener('click',()=>{outcome=null;saveCommand();render();});
$('refresh').addEventListener('click',()=>fetchLatest());
$('ota-check').addEventListener('click',checkOtaAndRequest);
$('settings-toggle').addEventListener('click',()=>showSettings($('settings').hidden));
$('config-form').addEventListener('submit',event=>{
  event.preventDefault();$('settings-error').textContent='';
  if(sending||pending||otaBusy||otaRequest){$('settings-error').textContent='Wait for the current command or OTA request outcome before changing settings.';return;}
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
  if(sending||pending||otaBusy||otaRequest){$('settings-error').textContent='Wait for the current command or OTA request outcome before clearing settings.';return;}
  resetRead();config={...DEFAULT};pending=null;outcome=null;
  otaDevice=null;otaManifest=null;otaCheckedAt=null;otaCommandPreview='';otaMessage='';
  removeStorage(SETTINGS);removeStorage(COMMAND_STATE);removeStorage(OTA_REQUEST_STATE);removeStorage('adafruit-feed-reader-v1');
  fillSettings();$('settings-error').textContent='';showSettings(true);render();
});
readConfig();restoreCommand();restoreOtaRequest();fillSettings();render();
if(!configured()||!config.key)showSettings(true);
if(configured())fetchLatest();

// Poll only in the foreground; fetch immediately when the app is reopened.
// A pending ACK uses 1 s GET polling; normal status uses 5 s GET polling.
setInterval(()=>{
  if(document.visibilityState!=='visible')return;
  if(!activeRead && fetchedAt!==null)checkPending();
  if(configured()&&!activeRead&&Date.now()>=Math.max(nextReadAt,rateLimitUntil))fetchLatest();
  render();
},1000);
document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState==='visible'&&configured())fetchLatest();
});
window.addEventListener('pageshow',event=>{if(event.persisted&&configured())fetchLatest();});
if('serviceWorker' in navigator && location.protocol==='https:')navigator.serviceWorker.register('./sw.js').catch(()=>{});
