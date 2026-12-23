// Batch9 host tests: real local HTTP + multipart, fake upstream, zero credits.
import assert from 'node:assert/strict';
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
console.log(`host.test ${passed}/${passed} PASS zero credits`);
