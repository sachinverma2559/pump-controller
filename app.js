import { feedUrl, getLatest } from './api.js';

const $ = id => document.getElementById(id);
const STORAGE = 'adafruit-feed-reader-v1';
let config = { username: '', feed: '', key: '' };
let controller = null;

try {
  const saved = JSON.parse(localStorage.getItem(STORAGE) || '{}');
  config.username = typeof saved.username === 'string' ? saved.username : '';
  config.feed = typeof saved.feed === 'string' ? saved.feed : '';
} catch { /* storage may be disabled; continue in memory */ }

function setBadge(text, mode) {
  $('badge').textContent = text;
  $('badge').className = 'badge ' + mode;
}

function showSettings(show) {
  $('settings').hidden = !show;
  $('settings-toggle').setAttribute('aria-expanded', String(show));
}

function formatDate(value) {
  if (!value) return 'Unknown';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Unknown' : date.toLocaleString();
}

function resetReading() {
  $('value').textContent = '—';
  $('value').classList.remove('long');
  $('recorded').textContent = '—';
  $('fetched').textContent = '—';
}

async function refresh() {
  if (!config.username || !config.feed) {
    showSettings(true);
    setBadge('Not configured', 'neutral');
    return;
  }
  if (controller) controller.abort();
  const current = new AbortController();
  controller = current;
  const timeout = setTimeout(() => current.abort(), 12000);
  $('refresh').disabled = true;
  $('feed-label').textContent = config.username + ' / ' + config.feed;
  setBadge('Fetching…', 'pending');
  $('message').textContent = 'Requesting latest feed value from Adafruit IO…';
  try {
    const record = await getLatest(config, fetch, current.signal);
    if (controller !== current) return;
    $('value').textContent = record.value === '' ? '(empty)' : record.value;
    $('value').classList.toggle('long', record.value.length > 14);
    $('recorded').textContent = formatDate(record.recordedAt);
    $('fetched').textContent = formatDate(Date.now());
    setBadge('Fetch successful', 'success');
    $('message').textContent = 'Last stored feed value, not proof that the device is online.';
  } catch (err) {
    if (controller !== current) return;
    setBadge('Fetch failed', 'error');
    $('message').textContent = (current.signal.aborted ? 'Request timed out. Please try again.' :
      err instanceof TypeError ? 'Unable to reach Adafruit IO. Check internet access and browser API permissions.' : err.message)
      + ($('fetched').textContent !== '—' ? ' Showing the previous reading; it may be stale.' : '');
  } finally {
    clearTimeout(timeout);
    if (controller === current) {
      controller = null;
      $('refresh').disabled = false;
    }
  }
}

$('username').value = config.username;
$('feed').value = config.feed;

$('settings-toggle').addEventListener('click', () => showSettings($('settings').hidden));
$('refresh').addEventListener('click', refresh);

$('config-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const next = { username: $('username').value.trim(), feed: $('feed').value.trim(), key: $('key').value.trim() };
  try { feedUrl(next.username, next.feed); }
  catch (error) { setBadge('Invalid settings', 'error'); $('message').textContent = error.message; return; }
  if (controller) { controller.abort(); controller = null; }
  config = next;
  try { localStorage.setItem(STORAGE, JSON.stringify({username: config.username, feed: config.feed})); }
  catch { /* Settings are still available in memory. */ }
  resetReading();
  showSettings(false);
  refresh();
});

$('clear').addEventListener('click', () => {
  if (controller) { controller.abort(); controller = null; }
  config = {username: '', feed: '', key: ''};
  $('config-form').reset();
  try { localStorage.removeItem(STORAGE); } catch {}
  resetReading();
  $('refresh').disabled = true;
  $('feed-label').textContent = 'Set up a feed to begin.';
  $('message').textContent = 'Settings cleared.';
  setBadge('Not configured', 'neutral');
  showSettings(true);
});

if (config.username && config.feed) {
  $('refresh').disabled = false;
  refresh();
} else showSettings(true);

window.addEventListener('pageshow', event => {
  if (event.persisted && config.username && config.feed && !controller) refresh();
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && config.username && config.feed && !controller) refresh();
});
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('./sw.js').catch(() => { /* reading still works */ });
}
