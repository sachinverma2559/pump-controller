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

export async function postOtaUpdate({username,feed,key},fetchImpl=globalThis.fetch,signal) {
  if (!key?.trim()) throw new Error('An API key is required to send OTA commands.');
  const value='UPDATE';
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
  if (relay === 2) throw new Error('Relay 2 is reserved for the pump starter circuit.');
  if ((relay === 3 || relay === 4) && value !== 0 && value !== 1) throw new Error('State must be 0 or 1.');
  return relay + '-' + value;
}

export async function postCommand({username, feed, key}, command, fetchImpl = globalThis.fetch, signal) {
  if (!key?.trim()) throw new Error('An API key is required to send commands.');
  // Relay 2 is reserved for the pump starter; relay 3 and 4 are auxiliary outputs.
  if (typeof command !== 'string' || !/^(1-(0|[1-9][0-9]*)|[34]-[01])$/.test(command))
    throw new Error('Only relay 1, 3, and 4 commands are enabled.');
  const [relay,value]=command.split('-');
  if (buildCommand(Number(relay),Number(value)) !== command)
    throw new Error('Invalid relay command.');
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
