// Batch9 host tests: real local HTTP + multipart, fake upstream, zero credits.
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHost, makeFileStore } from './host.mjs';
import { TryOnRouteState } from './tryon-route.mjs';

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; console.log('ok -', name); };
const counter = { n: 0 };
const fakeUpstream = async (url) => {
  counter.n++;
  const json = body => ({ ok: true, status: 200, json: async () => body });
  if (url.endsWith('/images')) return json({ id: 'img-' + counter.n });
  if (url.endsWith('/tryons')) return json({ id: 'try-1', status: 'pending' });
  return json({ status: 'success', resultUrl: 'https://example.invalid/r.jpg' });
};
const resultsDir = await mkdtemp(path.join(tmpdir(), 'rewear-results-'));
const deps = { apiKey: 'test-key', expectedAccessCode: 'judge-code', fetchFn: fakeUpstream,
  sleep: async () => {}, storeResult: async () => '/results/self.jpg' };
const server = createHost({ state: new TryOnRouteState(), deps, resultsDir });
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port;
try {
  const home = await fetch(base + '/');
  ok('GET / serves five-screen page', home.status === 200 && (await home.text()).includes('screen-tryon'));
  ok('static /app.js 200', (await fetch(base + '/app.js')).status === 200);
  ok('static /lib/outfit-engine.js 200', (await fetch(base + '/lib/outfit-engine.js')).status === 200);
  const seed = await fetch(base + '/seed/top-white-tee.svg');
  ok('static seed illustration 200 svg', seed.status === 200
    && (seed.headers.get('content-type') || '').includes('image/svg+xml')
    && (await seed.text()).includes('not a photo'));
  for (const p of ['/server/host.mjs', '/server/clothsy-live.mjs', '/test/engine.test.mjs',
    '/%73erver/host.mjs', '/../server/host.mjs', '/package.json', '/.gitignore',
    '/render.yaml', '/seed/../server/host.mjs', '/seed/top-white-tee.svg.bak'])
    ok('static blocked ' + p, (await fetch(base + p)).status === 404);
  ok('GET /api/tryon without code = 401 zero upstream',
    (await fetch(base + '/api/tryon')).status === 401 && counter.n === 0);

  const form = (over = {}) => {
    const f = new FormData();
    f.append('personImage', new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }), 'p.jpg');
    f.append('garmentImage', new Blob([new Uint8Array([4, 5])], { type: 'image/png' }), 'g.png');
    for (const [k, v] of Object.entries({ consent: 'true', adult: 'true',
      idempotencyKey: 'rewear-host-0001', title: 'Navy blazer', accessCode: 'judge-code', ...over }))
      f.append(k, v);
    return f;
  };
  const post = body => fetch(base + '/api/tryon', { method: 'POST', body });
  let r = await post(form({ accessCode: 'wrong' }));
  ok('wrong access code 401 zero upstream', r.status === 401 && counter.n === 0);
  r = await post(form({ consent: 'false', idempotencyKey: 'rewear-host-0002' }));
  ok('consent=false 400 zero upstream', r.status === 400 && counter.n === 0);
  r = await post(form());
  const body = await r.json();
  ok('valid multipart 200 self-stored', r.status === 200 && body.selfStored === true && body.resultUrl === '/results/self.jpg');
  const afterFirst = counter.n;
  r = await post(form()); // same idempotency key retry
  ok('same-key retry deduped, no new upstream', r.status === 200 && counter.n === afterFirst);
  r = await fetch(base + '/api/tryon', { method: 'POST', body: 'not multipart',
    headers: { 'content-type': 'text/plain' } });
  ok('bad multipart 400', r.status === 400);
} finally { server.close(); }

// Fail closed: live key, no access code -> 503, never serves try-on.
const bare = createHost({ deps: { apiKey: 'k', fetchFn: fakeUpstream } });
await new Promise(r => bare.listen(0, '127.0.0.1', r));
try {
  const r = await fetch('http://127.0.0.1:' + bare.address().port + '/api/tryon', { method: 'POST' });
  ok('key without access code fails closed 503', r.status === 503);
} finally { bare.close(); }

// Daily-cap identity: a rotating client x-visitor-id header must not
// mint fresh visitors (probed 2026-12-31: cap 1/visitor, 3 rotating
// headers all spent). Same socket IP = same visitor, header or not.
const capped = createHost({ state: new TryOnRouteState({ perVisitorPerDay: 1, globalPerDay: 12 }),
  deps, resultsDir });
await new Promise(r => capped.listen(0, '127.0.0.1', r));
try {
  const cbase = 'http://127.0.0.1:' + capped.address().port;
  const form = (over = {}) => {
    const f = new FormData();
    f.append('personImage', new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }), 'p.jpg');
    f.append('garmentImage', new Blob([new Uint8Array([4, 5])], { type: 'image/png' }), 'g.png');
    for (const [k, v] of Object.entries({ consent: 'true', adult: 'true',
      title: 'Navy blazer', accessCode: 'judge-code', ...over })) f.append(k, v);
    return f;
  };
  const before = counter.n;
  let r = await fetch(cbase + '/api/tryon', { method: 'POST',
    headers: { 'x-visitor-id': 'rotating-1' }, body: form({ idempotencyKey: 'rewear-host-cap1' }) });
  ok('cap: first try-on 200', r.status === 200 && counter.n > before);
  const afterCapFirst = counter.n;
  r = await fetch(cbase + '/api/tryon', { method: 'POST',
    headers: { 'x-visitor-id': 'rotating-2' }, body: form({ idempotencyKey: 'rewear-host-cap2' }) });
  ok('cap: rotated x-visitor-id still 429, zero new upstream',
    r.status === 429 && counter.n === afterCapFirst);
  r = await fetch(cbase + '/api/tryon', { method: 'POST',
    body: form({ idempotencyKey: 'rewear-host-cap3' }) });
  ok('cap: no-header same IP still 429, zero new upstream',
    r.status === 429 && counter.n === afterCapFirst);
} finally { capped.close(); }

// File store: downloads once, writes under results dir, rejects bad type.
const store = makeFileStore({ dir: resultsDir, fetchFn: async () => ({
  ok: true, headers: { get: () => 'image/jpeg' },
  arrayBuffer: async () => new Uint8Array([9, 9, 9]).buffer }) });
const saved = await store('https://example.invalid/x.jpg');
ok('file store returns /results/<uuid>.jpg', /^\/results\/[a-f0-9-]{36}\.jpg$/.test(saved));
ok('stored bytes on disk', (await readFile(path.join(resultsDir, path.basename(saved)))).length === 3);
await assert.rejects(makeFileStore({ dir: resultsDir, fetchFn: async () => ({
  ok: true, headers: { get: () => 'text/html' }, arrayBuffer: async () => new ArrayBuffer(1) }) })('https://x.invalid/'),
  /RESULT_BAD_TYPE/);
ok('file store rejects non-image result', true);
// Oversized result stream: cap must trip mid-stream and cancel, not
// materialise the whole body first (64MB pulled before reject, probed
// 2026-12-31). Lying-low content-length must not bypass the count.
{
  let pulled = 0, cancelled = false;
  const stream = new ReadableStream({
    pull(c) { if (pulled >= 64) { c.close(); return; } pulled++; c.enqueue(new Uint8Array(1024 * 1024).fill(7)); },
    cancel() { cancelled = true; },
  });
  await assert.rejects(makeFileStore({ dir: resultsDir, fetchFn: async () =>
    new Response(stream, { headers: { 'content-type': 'image/jpeg', 'content-length': '100' } }) })('https://x.invalid/big.jpg'),
    /RESULT_BAD_SIZE/);
  ok('file store cancels oversized stream at cap, not after full download',
    cancelled && pulled <= 10);
  let pulled2 = 0;
  const stream2 = new ReadableStream({
    pull(c) { pulled2++; c.enqueue(new Uint8Array(1024)); },
  });
  await assert.rejects(makeFileStore({ dir: resultsDir, fetchFn: async () =>
    new Response(stream2, { headers: { 'content-type': 'image/png', 'content-length': String(64 * 1024 * 1024) } }) })('https://x.invalid/big.png'),
    /RESULT_BAD_SIZE/);
  ok('file store rejects declared-oversized result without reading body', pulled2 <= 1);
  const small = await makeFileStore({ dir: resultsDir, fetchFn: async () =>
    new Response(new Uint8Array([1, 2, 3, 4]), { headers: { 'content-type': 'image/png' } }) })('https://x.invalid/s.png');
  ok('file store streams small result intact',
    (await readFile(path.join(resultsDir, path.basename(small)))).length === 4);
}
// Download deadline: hung fetch / slow-drip body must reject with
// RESULT_DOWNLOAD_TIMEOUT instead of hanging forever (probed
// 2026-12-31: both still pending at 400ms, pinning in-flight/cap).
{
  let sawSignal = false;
  const t0 = Date.now();
  await assert.rejects(makeFileStore({ dir: resultsDir, downloadTimeoutMs: 50,
    fetchFn: (url, opts) => { sawSignal = !!opts?.signal; return new Promise(() => {}); } })('https://x.invalid/h.jpg'),
    /RESULT_DOWNLOAD_TIMEOUT/);
  ok('file store hung fetch times out with abort signal passed',
    sawSignal && Date.now() - t0 < 2000);
  let streamCancelled = false;
  const drip = new ReadableStream({
    start(c) { c.enqueue(new Uint8Array([0xff, 0xd8, 0xff])); }, // then silence
    cancel() { streamCancelled = true; },
  });
  await assert.rejects(makeFileStore({ dir: resultsDir, downloadTimeoutMs: 50,
    fetchFn: async () => new Response(drip, { headers: { 'content-type': 'image/jpeg' } }) })('https://x.invalid/d.jpg'),
    /RESULT_DOWNLOAD_TIMEOUT/);
  ok('file store slow-drip body times out and cancels reader', streamCancelled);
  const fast = await makeFileStore({ dir: resultsDir, downloadTimeoutMs: 5000,
    fetchFn: async () => new Response(new Uint8Array([5, 6]), { headers: { 'content-type': 'image/png' } }) })('https://x.invalid/f.png');
  ok('file store within deadline still stores intact',
    (await readFile(path.join(resultsDir, path.basename(fast)))).length === 2);
}
// SSRF guard: resultUrl is upstream-supplied and only prefix-checked
// upstream, so loopback/private/metadata literals and inward redirects
// must be refused before any fetch (probed 2026-12-31: http loopback
// result was fetched and stored, 302 into it followed by default).
{
  let calls = 0;
  const counting = async () => { calls++; return new Response(new Uint8Array([1]),
    { headers: { 'content-type': 'image/jpeg' } }); };
  await assert.rejects(makeFileStore({ dir: resultsDir, fetchFn: counting })(
    'http://127.0.0.1:9/secret.jpg'), /RESULT_URL_BLOCKED/);
  ok('file store refuses http loopback result before fetching', calls === 0);
  for (const u of ['https://127.0.0.1/secret.jpg', 'https://169.254.169.254/latest/meta-data/',
    'https://10.0.0.5/x.jpg', 'https://192.168.1.1/x.jpg', 'https://[::1]/x.jpg',
    'https://[::ffff:7f00:1]/x.jpg', 'https://localhost/x.jpg', 'https://metadata/x.jpg'])
    await assert.rejects(makeFileStore({ dir: resultsDir, fetchFn: counting })(u),
      /RESULT_URL_BLOCKED/);
  ok('file store refuses private/metadata/localhost result URLs, zero fetches', calls === 0);
  const hops = [];
  await assert.rejects(makeFileStore({ dir: resultsDir, fetchFn: async (url, opts) => {
    hops.push([String(url), opts?.redirect]);
    return new Response(null, { status: 302,
      headers: { Location: 'https://127.0.0.1:9/secret.jpg' } });
  } })('https://cdn.example.com/r.jpg'), /RESULT_URL_BLOCKED/);
  ok('file store blocks redirect into loopback, second hop never fetched',
    hops.length === 1 && hops[0][1] === 'manual');
  let n = 0;
  const viaCdn = await makeFileStore({ dir: resultsDir, fetchFn: async () => (++n === 1
    ? new Response(null, { status: 302, headers: { Location: 'https://cdn2.example.com/r.jpg' } })
    : new Response(new Uint8Array([7, 7, 7]), { headers: { 'content-type': 'image/png' } })) })(
    'https://cdn.example.com/r.jpg');
  ok('file store still follows public-to-public redirect and stores intact',
    n === 2 && (await readFile(path.join(resultsDir, path.basename(viaCdn)))).length === 3);
}
// Try-on concurrency cap: the body is buffered before the access code
// is checked, so unauthenticated slow-drip POSTs must not pile up
// unbounded (probed 2026-12-31: 12 held, no response, ~9MB each).
// Excess gets an immediate 503 before any body byte is read; a
// declared-oversized body gets 413 up front; slots release after.
{
  const busy = createHost({ state: new TryOnRouteState(), deps, resultsDir,
    maxConcurrentTryOn: 2 });
  await new Promise(r => busy.listen(0, '127.0.0.1', r));
  const bport = busy.address().port;
  const held = [];
  const holdOne = () => new Promise(resolve => {
    const req = http.request({ host: '127.0.0.1', port: bport, path: '/api/tryon',
      method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=x',
        'content-length': String(9 * 1024 * 1024) } },
      res => { let d = ''; res.on('data', c => d += c);
        res.on('end', () => resolve({ status: res.statusCode, body: d })); });
    req.on('error', () => resolve({ status: 'error' }));
    req.write(Buffer.alloc(1024, 65)); // partial body, rest withheld
    held.push(req);
    setTimeout(() => resolve({ status: 'held' }), 500);
  });
  try {
    const first2 = Promise.all([holdOne(), holdOne()]);
    await new Promise(r => setTimeout(r, 150)); // both slots taken
    const third = await holdOne();
    ok('concurrency: excess try-on gets immediate 503 TRYON_BUSY',
      third.status === 503 && third.body.includes('TRYON_BUSY'));
    const heldResults = await first2;
    ok('concurrency: first two slow-drip bodies held, not rejected',
      heldResults.every(r => r.status === 'held'));
    for (const req of held) req.destroy();
    await new Promise(r => setTimeout(r, 200)); // slots release on disconnect
    const f = new FormData();
    f.append('personImage', new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }), 'p.jpg');
    f.append('garmentImage', new Blob([new Uint8Array([4, 5])], { type: 'image/png' }), 'g.png');
    for (const [k, v] of Object.entries({ consent: 'true', adult: 'true',
      idempotencyKey: 'rewear-host-busy1', accessCode: 'judge-code' })) f.append(k, v);
    const r = await fetch('http://127.0.0.1:' + bport + '/api/tryon',
      { method: 'POST', body: f });
    ok('concurrency: slot released after disconnect, valid try-on 200', r.status === 200);
    const oversized = await new Promise(resolve => {
      const req = http.request({ host: '127.0.0.1', port: bport, path: '/api/tryon',
        method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=x',
          'content-length': String(10 * 1024 * 1024) } },
        res => { let d = ''; res.on('data', c => d += c);
          res.on('end', () => resolve({ status: res.statusCode, body: d })); });
      req.on('error', () => resolve({ status: 'error' }));
      req.write(Buffer.alloc(10, 65)); // declared 10MB, almost nothing sent
      setTimeout(() => { req.destroy(); resolve({ status: 'held' }); }, 500);
    });
    ok('concurrency: declared-oversized body 413 before body read',
      oversized.status === 413 && oversized.body.includes('BODY_TOO_LARGE'));
  } finally { for (const req of held) req.destroy(); busy.close(); }
}
console.log(`host.test ${passed}/${passed} PASS zero credits`);
