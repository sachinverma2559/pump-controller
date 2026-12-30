// Adafruit IO v2 API. All credentials are supplied at runtime.
export const API_ORIGIN = 'https://io.adafruit.com';
export const MAX_RUN_SECONDS = 3600; // 60 minutes; independently enforced in firmware.

export function feedUrl(username, feed, last = true) {
  const u = String(username ?? '').trim(), f = String(feed ?? '').trim();
  if (!/^[a-zA-Z0-9_-]+$/.test(u)) throw new Error('Enter a valid Adafruit IO username.');
  if (!/^[a-zA-Z0-9_.-]+$/.test(f)) throw new Error('Enter a valid Adafruit feed key.');
  return API_ORIGIN + '/api/v2/' + encodeURIComponent(u) + '/feeds/' +
    encodeURIComponent(f) + '/data' + (last ? '/last' : '');
}

export class ApiError extends Error {
  constructor(status) {
    const messages = {400:'Invalid request.', 401:'Authentication required. Check your Adafruit API key.',
      403:'Access denied. Check feed permissions.',404:'Feed or reading not found.',
      429:'Adafruit rate limit reached. Please wait.'};
    super(messages[status] ?? 'Adafruit returned HTTP ' + status + '.');
    this.status = status;
  }
}

function requestOptions(key, signal, method = 'GET') {
  const headers = { Accept: 'application/json' };
  if (key?.trim()) headers['X-AIO-Key'] = key.trim();
  return {method, headers, signal, cache:'no-store', credentials:'omit', redirect:'error'};
}

function record(data) {
  if (!data || !Object.hasOwn(data,'value') || data.value === null)
    throw new Error('Adafruit did not return a valid feed record.');
  return {
    id: data.id == null ? null : String(data.id),
    value: typeof data.value === 'string' ? data.value : JSON.stringify(data.value),
    recordedAt: data.created_at || null
  };
}

export async function getLatest({username, feed, key = ''}, fetchImpl = globalThis.fetch, signal) {
  const response = await fetchImpl(feedUrl(username,feed),requestOptions(key,signal));
  if (!response.ok) throw new ApiError(response.status);
  return record(await response.json());
}

function otaVersionParts(version) {
  if (typeof version !== 'string' ||
      !/^(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,4})$/.test(version))
    throw new Error('OTA version must use the firmware format major.minor.patch.');
  const parts=version.split('.').map(Number);
  if (parts[0]>255 || parts[1]>255 || parts[2]>65535)
    throw new Error('OTA version is outside the firmware-supported range.');
  return parts;
}

export function compareOtaVersions(a,b) {
  const av=otaVersionParts(a), bv=otaVersionParts(b);
  for (let i=0;i<av.length;i++) if(av[i]!==bv[i]) return av[i]>bv[i]?1:-1;
  return 0;
}

function randomRequestId() {
  const source=globalThis.crypto;
  if (source?.randomUUID) return source.randomUUID();
  if (!source?.getRandomValues) throw new Error('Secure random IDs are unavailable in this browser.');
  const bytes=new Uint8Array(16);
  source.getRandomValues(bytes);
  bytes[6]=(bytes[6]&0x0f)|0x40;
  bytes[8]=(bytes[8]&0x3f)|0x80;
  const hex=[...bytes].map(value=>value.toString(16).padStart(2,'0')).join('');
  return hex.slice(0,8)+'-'+hex.slice(8,12)+'-'+hex.slice(12,16)+'-'+hex.slice(16,20)+'-'+hex.slice(20);
}

const otaIdPattern=/^[A-Za-z0-9_-]{1,64}$/;

export function buildOtaCommand({version,bootId,sessionId,nowSeconds=Math.floor(Date.now()/1000),requestId=randomRequestId()}) {
  otaVersionParts(version);
  if (!otaIdPattern.test(bootId) || !otaIdPattern.test(sessionId) || !otaIdPattern.test(requestId))
    throw new Error('OTA status is missing a valid boot, session, or request ID.');
  if (!Number.isSafeInteger(nowSeconds) || nowSeconds<0)
    throw new Error('The browser clock cannot create a valid OTA expiry.');
  return {v:1,action:'update',version,request_id:requestId,boot_id:bootId,
    session_id:sessionId,expires_at:nowSeconds+120};
}

function validOtaManifest(manifest) {
  const keys=['schema','product','hardware','layout','version','filename','size','sha256'];
  if (!manifest || typeof manifest!=='object' || Array.isArray(manifest) ||
      Object.keys(manifest).length!==keys.length || keys.some(key=>!Object.hasOwn(manifest,key)))
    throw new Error('OTA manifest has an unexpected shape.');
  otaVersionParts(manifest.version);
  if (manifest.schema!==1 || manifest.product!=='pump-controller' ||
      manifest.hardware!=='esp32c3-supermini-r1' || manifest.layout!=='mcuboot-layout-1' ||
      manifest.filename!=='pump-v'+manifest.version+'.bin' ||
      !Number.isSafeInteger(manifest.size) || manifest.size<1 || manifest.size>0xffffffff ||
      typeof manifest.sha256!=='string' || !/^[a-f0-9]{64}$/.test(manifest.sha256))
    throw new Error('OTA manifest identity, version, filename, size, or SHA-256 is invalid.');
  return manifest;
}

export async function getOtaManifest(url, fetchImpl = globalThis.fetch, signal) {
  const response=await fetchImpl(url,{method:'GET',headers:{Accept:'application/json'},signal,
    cache:'no-store',credentials:'omit',redirect:'error'});
  if (!response.ok) throw new ApiError(response.status);
  let manifest;
  try { manifest=await response.json(); }
  catch { throw new Error('OTA manifest is not valid JSON.'); }
  return validOtaManifest(manifest);
}

export async function checkOtaArtifact(url,size,fetchImpl=globalThis.fetch,signal) {
  const response=await fetchImpl(url,{method:'HEAD',signal,cache:'no-store',credentials:'omit',redirect:'error'});
  if (!response.ok) throw new ApiError(response.status);
  const contentLength=response.headers?.get?.('content-length');
  if (contentLength!==null&&contentLength!==undefined&&contentLength!==''&&
      (!/^[0-9]+$/.test(contentLength)||Number(contentLength)!==size))
    throw new Error('Hosted firmware size does not match the release manifest.');
  return true;
}

export async function postOtaCommand({username,feed,key},command,fetchImpl=globalThis.fetch,signal) {
  if (!key?.trim()) throw new Error('An API key is required to send OTA commands.');
  const keys=['v','action','version','request_id','boot_id','session_id','expires_at'];
  if (!command || typeof command!=='object' || Array.isArray(command) ||
      Object.keys(command).length!==keys.length || keys.some(k=>!Object.hasOwn(command,k)) ||
      command.v!==1 || command.action!=='update' || !otaIdPattern.test(command.request_id) ||
      !otaIdPattern.test(command.boot_id) || !otaIdPattern.test(command.session_id) ||
      !Number.isSafeInteger(command.expires_at) || command.expires_at<1)
    throw new Error('OTA command fields are invalid.');
  otaVersionParts(command.version);
  const value=JSON.stringify(command);
  if (value.length>512) throw new Error('OTA command exceeds the firmware payload limit.');
  const options=requestOptions(key,signal,'POST');
  options.headers['Content-Type']='application/json';
  options.body=JSON.stringify({value});
  const response=await fetchImpl(feedUrl(username,feed,false),options);
  if (!response.ok) throw new ApiError(response.status);
  const receipt=record(await response.json());
  if (receipt.value!==value) throw new Error('Unexpected Adafruit OTA receipt; device acceptance is unconfirmed.');
  return receipt;
}

export function buildCommand(relay, value) {
  if (!Number.isInteger(relay) || relay < 1 || relay > 4) throw new Error('Invalid relay.');
  if (!Number.isInteger(value)) throw new Error('Enter a whole number.');
  if (relay === 1 && (value < 0 || value > MAX_RUN_SECONDS))
    throw new Error('Duration must be 1–' + MAX_RUN_SECONDS + ' seconds (0 is STOP).');
  if (relay > 1 && value !== 0 && value !== 1) throw new Error('State must be 0 or 1.');
  return relay + '-' + value;
}

export async function postCommand({username, feed, key}, command, fetchImpl = globalThis.fetch, signal) {
  if (!key?.trim()) throw new Error('An API key is required to send commands.');
  // Relays 2–4 have a defined format but are intentionally not enabled.
  if (typeof command !== 'string' || !/^1-(0|[1-9][0-9]*)$/.test(command) ||
      buildCommand(1, Number(command.slice(2))) !== command)
    throw new Error('Only valid relay 1 commands are enabled.');
  const options = requestOptions(key,signal,'POST');
  options.headers['Content-Type']='application/json';
  options.body=JSON.stringify({value:command});
  // Never retry or queue a POST automatically.
  const response=await fetchImpl(feedUrl(username,feed,false),options);
  if (!response.ok) throw new ApiError(response.status);
  const receipt=record(await response.json());
  if (receipt.value !== command) throw new Error('Unexpected cloud receipt; execution is unconfirmed.');
  return receipt;
}
