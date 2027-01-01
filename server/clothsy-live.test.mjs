// Zero-credit tests: fake upstream only, no network, no real key.
import assert from 'node:assert/strict';
import { runLiveTryOn, validateLiveRequest, validateIdempotencyKey, LiveTryOnError } from './clothsy-live.mjs';

const img = () => ({ type: 'image/jpeg', data: new Uint8Array([1, 2, 3]) });
const req = () => ({ consent: true, adult: true, personImage: img(), garmentImage: img(), title: 'top' });
let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; console.log('ok -', name); };

// Consent/adult/type/size gates fire before any upstream call.
for (const bad of [{ ...req(), consent: false }, { ...req(), adult: false },
  { ...req(), personImage: { type: 'image/gif', data: new Uint8Array(3) } },
  { ...req(), garmentImage: { type: 'image/png', data: new Uint8Array(4 * 1024 * 1024 + 1) } }]) {
  assert.throws(() => validateLiveRequest(bad), LiveTryOnError);
}
ok('validation gates', true);

// Happy path: upload x2 -> create with idempotency+consent -> poll pending->success.
const calls = [];
const fakeFetch = async (url, opts = {}) => {
  calls.push({ url, opts });
  const json = body => ({ ok: true, status: 200, json: async () => body });
  if (url.endsWith('/images')) return json({ id: 'img-' + calls.length });
  if (url.endsWith('/tryons')) return json({ id: 'try-1', status: 'pending' });
  if (calls.filter(c => c.url.includes('/tryons/')).length === 1) return json({ status: 'pending' });
  return json({ status: 'success', resultUrl: 'https://example.invalid/r.jpg' });
};
const out = await runLiveTryOn({ fetchFn: fakeFetch, apiKey: 'test-key', request: req(), idempotencyKey: 'rewear-test-1234', sleep: async () => {} });
ok('happy path success + label', out.status === 'success' && out.label === 'AI-generated try-on');
const create = calls.find(c => c.url.endsWith('/tryons'));
ok('idempotency header', create.opts.headers['Idempotency-Key'] === 'rewear-test-1234');
ok('consent in body', JSON.parse(create.opts.body).consent === true);
ok('auth header server-side only', calls.every(c => c.opts.headers.Authorization === 'Bearer test-key'));

// Upstream 402 surfaces typed, never as fake success.
const broke = async url => url.endsWith('/images')
  ? { ok: true, status: 200, json: async () => ({ id: 'i1' }) }
  : { ok: false, status: 402, json: async () => ({ code: 'INSUFFICIENT_CREDITS' }) };
await assert.rejects(runLiveTryOn({ fetchFn: broke, apiKey: 'k', request: req(), idempotencyKey: 'rewear-test-5678', sleep: async () => {} }),
  e => e.code === 'INSUFFICIENT_CREDITS' && e.retryable === false);
ok('402 typed error', true);

// Missing key = explicit not-configured, demo fallback signal.
await assert.rejects(runLiveTryOn({ fetchFn: fakeFetch, apiKey: '', request: req(), idempotencyKey: 'rewear-test-9999' }),
  e => e.code === 'LIVE_NOT_CONFIGURED');
ok('no key explicit', true);

// Failed status and unknown status never resolve as success.
const failed = async url => url.endsWith('/images')
  ? { ok: true, status: 200, json: async () => ({ id: 'i1' }) }
  : url.endsWith('/tryons') ? { ok: true, status: 202, json: async () => ({ id: 't2' }) }
  : { ok: true, status: 200, json: async () => ({ status: 'failed', code: 'PERSON_PHOTO_REJECTED' }) };
await assert.rejects(runLiveTryOn({ fetchFn: failed, apiKey: 'k', request: req(), idempotencyKey: 'rewear-test-abcd', sleep: async () => {} }),
  e => e.code === 'PERSON_PHOTO_REJECTED');
ok('failed status typed', true);

// Batch6 fix 1: bad idempotency key (short / bad charset / header
// injection) is rejected with ZERO upstream calls, uploads included.
for (const badKey of ['short', 'bad key with spaces!', 'key\r\nX-Inject: 1', '', 'x'.repeat(129)]) {
  let upstream = 0;
  const counting = async () => { upstream++; return { ok: true, status: 200, json: async () => ({ id: 'i' }) }; };
  await assert.rejects(runLiveTryOn({ fetchFn: counting, apiKey: 'k', request: req(), idempotencyKey: badKey, sleep: async () => {} }),
    e => e.code === 'MISSING_IDEMPOTENCY_KEY');
  assert.equal(upstream, 0, 'bad key must not touch upstream: ' + JSON.stringify(badKey));
}
ok('bad idempotency key zero upstream', true);
// Batch14: frontend attemptKey shapes (app.js newAttemptKey) must pass
// the server charset gate; leading-dash / slash shapes must not.
for (const good of ['rewear-' + '0123456789abcdef'.repeat(2),
                    'rewear-' + Date.now().toString(36) + 'a1b2c3d4e5f6',
                    // outfit-engine reserve shape: rewear-<base36><base36>-<base36>
                    'rewear-abc123def456-m5x9k2'])
  assert.equal(validateIdempotencyKey(good), true, good);
// Batch17: '.', ':' and '_' were allowed by the old gate though no
// producer emits them and the official charset is unverified; '/'
// and '+' stay rejected. All must fail before any upstream call.
for (const bad of ['-rewear-abcdefgh', 'rewear/abcdefgh', 'rewear+abcdefgh',
                   'rewear.abcdefgh', 'rewear:abcdefgh', 'rewear_abcdefgh',
                   'rewear-abc.defg', 'rewear-abc:defg', 'rewear-abc_defg'])
  assert.throws(() => validateIdempotencyKey(bad), LiveTryOnError);
ok('frontend key shapes pass charset gate', true);

// Batch6 fix 2: failed with message only keeps sanitized detail.
const failedMsg = async url => url.endsWith('/images')
  ? { ok: true, status: 200, json: async () => ({ id: 'i1' }) }
  : url.endsWith('/tryons') ? { ok: true, status: 202, json: async () => ({ id: 't3' }) }
  : { ok: true, status: 200, json: async () => ({ status: 'failed', message: '<script>x</script> garment not visible\n' + 'y'.repeat(300) }) };
await assert.rejects(runLiveTryOn({ fetchFn: failedMsg, apiKey: 'k', request: req(), idempotencyKey: 'rewear-test-msg1', sleep: async () => {} }),
  e => e.code === 'TRYON_FAILED' && e.detail.includes('garment not visible')
    && !/[<>\u0000-\u001f]/.test(e.detail) && e.detail.length <= 200);
ok('failed message detail sanitized', true);
// Hung upstream must not hang forever: poll's 90s budget is only checked
// between calls, so a never-resolving fetch (or res.json()) previously
// held the route's in-flight key / cap slot / budget reservation forever
// (probed 2026-12-31). Per-call deadline -> retryable NETWORK_ERROR.
const hungFetch = () => new Promise(() => {});
await assert.rejects(
  runLiveTryOn({ fetchFn: hungFetch, apiKey: 'k', request: req(), idempotencyKey: 'rewear-test-hung1', sleep: async () => {}, callTimeoutMs: 20 }),
  e => e.code === 'NETWORK_ERROR' && e.retryable === true);
ok('hung fetch times out retryable', true);
const hungJson = async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) });
await assert.rejects(
  runLiveTryOn({ fetchFn: hungJson, apiKey: 'k', request: req(), idempotencyKey: 'rewear-test-hung2', sleep: async () => {}, callTimeoutMs: 20 }),
  e => e.code === 'NETWORK_ERROR' && e.retryable === true);
ok('hung json times out retryable', true);
// The deadline also aborts the real socket, not just the awaiting caller.
let sawSignal = false, aborted = false;
const signalFetch = (url, opts = {}) => new Promise((_, reject) => {
  sawSignal = !!opts.signal;
  opts.signal?.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')); });
});
await assert.rejects(
  runLiveTryOn({ fetchFn: signalFetch, apiKey: 'k', request: req(), idempotencyKey: 'rewear-test-hung3', sleep: async () => {}, callTimeoutMs: 20 }),
  e => e.code === 'NETWORK_ERROR');
ok('timeout aborts upstream signal', sawSignal && aborted);
console.log(passed + '/' + passed + ' clothsy-live tests passed');
