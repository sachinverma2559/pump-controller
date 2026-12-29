export function feedUrl(username, feed) {
  const u = String(username ?? '').trim();
  const f = String(feed ?? '').trim();
  if (!/^[a-zA-Z0-9_-]+$/.test(u)) throw new Error('Enter a valid Adafruit IO username.');
  if (!/^[a-zA-Z0-9_.-]+$/.test(f)) throw new Error('Enter a valid feed key, not its display name.');
  return 'https://io.adafruit.com/api/v2/' + encodeURIComponent(u) +
    '/feeds/' + encodeURIComponent(f) + '/data/last';
}
export async function getLatest({ username, feed, key = '' }, fetchImpl = globalThis.fetch, signal) {
  const headers = { Accept: 'application/json' };
  if (key.trim()) headers['X-AIO-Key'] = key.trim();
  const response = await fetchImpl(feedUrl(username, feed), {
    method: 'GET', headers, signal, cache: 'no-store', credentials: 'omit', redirect: 'error'
  });
  if (!response.ok) {
    const messages = {
      401: 'Authentication required. Check the API key or use a public test feed.',
      403: 'Access denied. Verify the feed permissions and API key.',
      404: 'Feed or reading not found. Check the username, feed key, and whether a value exists.',
      429: 'Too many requests. Wait a moment before refreshing.'
    };
    throw new Error(messages[response.status] || 'Adafruit IO returned HTTP ' + response.status + '.');
  }
  const data = await response.json();
  if (!data || !Object.hasOwn(data, 'value') || data.value === null)
    throw new Error('The feed did not return a valid reading.');
  return { value: typeof data.value === 'string' ? data.value : JSON.stringify(data.value),
    recordedAt: data.created_at || null };
}
