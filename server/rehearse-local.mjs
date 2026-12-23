// Batch10 local full-chain rehearsal: real HTTP + multipart + access code
// + fake upstream + real file store, zero credits, no network egress.
// Run: node server/rehearse-local.mjs   (exit 0 = all checks pass)
// This rehearses the exact host that would be deployed; it never calls
// Clothsy (fetchFn is faked) and never needs a real key or access code.
import assert from 'node:assert/strict';
import { mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHost, makeFileStore } from './host.mjs';
import { TryOnRouteState } from './tryon-route.mjs';

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; console.log('ok -', name); };

// Fake Clothsy upstream: upload x2 -> create tryon -> poll success.
const upstream = { calls: [] };
const fakeUpstream = async (url, opts = {}) => {
  upstream.calls.push(url);
  const json = body => ({ ok: true, status: 200, json: async () => body });
  if (url.endsWith('/images')) return json({ id: 'img-' + upstream.calls.length });
  if (url.endsWith('/tryons') && opts.method === 'POST') return json({ id: 'try-1', status: 'pending' });
  return json({ status: 'success', resultUrl: 'https://example.invalid/result.jpg' });
};
// Fake result download for the real file store (validates type/size, writes disk).
const fakeDownload = async () => ({
  ok: true, headers: { get: () => 'image/jpeg' },
  arrayBuffer: async () => new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer,
});

const resultsDir = await mkdtemp(path.join(tmpdir(), 'rewear-rehearse-'));
const deps = {
  apiKey: 'rehearse-fake-key', expectedAccessCode: 'rehearse-code',
  fetchFn: fakeUpstream, sleep: async () => {},
  storeResult: makeFileStore({ dir: resultsDir, fetchFn: fakeDownload }),
};
const state = new TryOnRouteState();
const server = createHost({ state, deps, resultsDir });
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port;
const form = (over = {}) => {
  const f = new FormData();
  f.append('personImage', new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }), 'person.jpg');
  f.append('garmentImage', new Blob([new Uint8Array([4, 5])], { type: 'image/png' }), 'garment.png');
  for (const [k, v] of Object.entries({ consent: 'true', adult: 'true',
    idempotencyKey: 'rewear-rehearse-0001', title: 'Navy blazer',
    accessCode: 'rehearse-code', ...over })) f.append(k, v);
  return f;
};
const post = body => fetch(base + '/api/tryon', { method: 'POST', body });
try {
  const home = await fetch(base + '/');
  ok('GET / 200 five-screen page', home.status === 200 && (await home.text()).includes('screen-tryon'));
  for (const p of ['/server/host.mjs', '/server/rehearse-local.mjs', '/test/engine.test.mjs', '/package.json'])
    ok('static blocked ' + p, (await fetch(base + p)).status === 404);
  let r = await post(form({ accessCode: '' }));
  ok('missing access code 401 zero upstream', r.status === 401 && upstream.calls.length === 0);
  r = await post(form({ accessCode: 'wrong' }));
  ok('wrong access code 401 zero upstream', r.status === 401 && upstream.calls.length === 0);
  r = await post(form({ consent: 'false', idempotencyKey: 'rewear-rehearse-0002' }));
  ok('consent=false 400 zero upstream', r.status === 400 && upstream.calls.length === 0);
  r = await post(form());
  const body = await r.json();
  ok('valid chain 200 self-stored', r.status === 200 && body.selfStored === true
    && /^\/results\/[a-f0-9-]{36}\.jpg$/.test(body.resultUrl));
  ok('upstream sequence upload,upload,create,poll', upstream.calls.length === 4);
  const stored = await fetch(base + body.resultUrl);
  ok('self-stored result reachable', stored.status === 200
    && (await stored.arrayBuffer()).byteLength === 4);
  ok('result file on disk', (await readdir(resultsDir)).length === 1);
  const before = upstream.calls.length;
  r = await post(form()); // same idempotency key
  ok('same-key retry deduped zero new upstream', r.status === 200 && upstream.calls.length === before);
  r = await fetch(base + '/api/tryon', { method: 'POST', body: 'x',
    headers: { 'content-type': 'text/plain' } });
  ok('bad multipart 400', r.status === 400);
} finally { server.close(); }

// Fail closed: key configured, no access code -> 503, never serves.
const bare = createHost({ deps: { apiKey: 'k', fetchFn: fakeUpstream } });
await new Promise(r => bare.listen(0, '127.0.0.1', r));
try {
  const r = await fetch('http://127.0.0.1:' + bare.address().port + '/api/tryon', { method: 'POST' });
  ok('key without access code fails closed 503', r.status === 503);
} finally { bare.close(); }
console.log(`rehearse-local ${passed}/${passed} PASS zero credits, upstream calls=${upstream.calls.length} (fake)`);
