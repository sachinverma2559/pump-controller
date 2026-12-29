import test from 'node:test';
import assert from 'node:assert/strict';
import { feedUrl, getLatest } from './api.js';

test('URL points to the latest feed value', () => {
  assert.equal(feedUrl('sample-user', 'group.pump-status'), 'https://io.adafruit.com/api/v2/sample-user/feeds/group.pump-status/data/last');
});
test('invalid or blank settings rejected', () => {
  assert.throws(() => feedUrl('', 'x'));
  assert.throws(() => feedUrl('x', '../test'));
});
test('public GET sends no credentials and returns value and timestamp', async () => {
  const result = await getLatest({username:'sample',feed:'test'}, async (url, opts) => {
    assert.equal(opts.method,'GET');
    assert.equal(opts.headers['X-AIO-Key'],undefined);
    assert.equal(opts.cache,'no-store');
    return {ok:true,json:async()=>({value:'OFF',created_at:'2026-01-01T00:00:00Z'})};
  });
  assert.deepEqual(result,{value:'OFF',recordedAt:'2026-01-01T00:00:00Z'});
});
test('optional private key only goes in request header', async () => {
  await getLatest({username:'sample',feed:'test',key:'test-token'}, async (url,opts) => {
    assert.equal(url.includes('test-token'),false);
    assert.equal(opts.headers['X-AIO-Key'],'test-token');
    return {ok:true,json:async()=>({value:0})};
  });
});
test('non-successful API response and missing reading rejected', async () => {
  await assert.rejects(getLatest({username:'x',feed:'f'},async()=>({ok:false,status:404})), /not found/);
  await assert.rejects(getLatest({username:'x',feed:'f'},async()=>({ok:false,status:429})), /Too many requests/);
  await assert.rejects(getLatest({username:'x',feed:'f'},async()=>({ok:true,json:async()=>({})})), /valid reading/);
});
