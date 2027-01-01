// Batch8 zero-credit route tests: fake upstream only, no network/key.
// Covers batch7 matrix 1-8 + 10 (9 = frontend dual gate, static-checked
// in BATCH8 note; handler re-check is matrix 2/3 here).
import assert from 'node:assert/strict';
import { handleTryOn, TryOnRouteState, isPublicStaticPath } from './tryon-route.mjs';

const img = () => ({ type: 'image/jpeg', data: new Uint8Array([1, 2, 3]), name: 'p.jpg' });
const files = () => ({ personImage: img(), garmentImage: img() });
const fields = (over = {}) => ({ consent: 'true', adult: 'true', idempotencyKey: 'rewear-attempt-0001', title: 'Navy blazer', ...over });
let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; console.log('ok -', name); };

function fakeUpstream(counter) {
  return async (url) => {
    counter.n++;
    const json = body => ({ ok: true, status: 200, json: async () => body });
    if (url.endsWith('/images')) return json({ id: 'img-' + counter.n });
    if (url.endsWith('/tryons')) return json({ id: 'try-1', status: 'pending' });
    return json({ status: 'success', resultUrl: 'https://example.invalid/r.jpg' });
  };
}
const deps = (counter, over = {}) => ({ fetchFn: fakeUpstream(counter), apiKey: 'test-key', sleep: async () => {},
  storeResult: async () => '/results/self-stored.jpg', ...over });

// 1. Happy path: self-stored URL returned, spent+cap recorded once.
{
  const c = { n: 0 }, state = new TryOnRouteState();
  const r = await handleTryOn({ method: 'POST', fields: fields(), files: files(), visitorId: 'v1', state, deps: deps(c) });
  ok('1 success self-stored', r.status === 200 && r.body.resultUrl === '/results/self-stored.jpg' && r.body.selfStored === true);
  ok('1 spent=1 cap=1', state.guard.spent === 1 && state.cap.global === 1);
  // 5. Same-key retry dedupes: same body, zero new upstream, no double charge.
  const before = c.n;
  const r2 = await handleTryOn({ method: 'POST', fields: fields(), files: files(), visitorId: 'v1', state, deps: deps(c) });
  ok('5 same-key retry deduped', r2.status === 200 && c.n === before && state.guard.spent === 1);
}
// 2/3. Consent / adult refusal: zero upstream.
for (const [name, over, code] of [['2 consent refused', { consent: 'false' }, 'CONSENT_REQUIRED'],
  ['3 adult refused', { adult: '' }, 'ADULT_CONFIRMATION_REQUIRED']]) {
  const c = { n: 0 };
  const r = await handleTryOn({ method: 'POST', fields: fields(over), files: files(), state: new TryOnRouteState(), deps: deps(c) });
  ok(name + ' zero upstream', r.status === 400 && r.body.code === code && c.n === 0);
}
// 4. Bad idempotency key, five shapes: 400 zero upstream.
for (const badKey of ['short', 'bad key!', 'key\r\nX-Inject: 1', '', 'x'.repeat(129)]) {
  const c = { n: 0 };
  const r = await handleTryOn({ method: 'POST', fields: fields({ idempotencyKey: badKey }), files: files(), state: new TryOnRouteState(), deps: deps(c) });
  assert.equal(r.status, 400); assert.equal(c.n, 0, 'bad key touched upstream');
}
ok('4 bad key x5 zero upstream', true);
// 6. Poll-failed message detail surfaces sanitized.
{
  const failed = async url => url.endsWith('/images')
    ? { ok: true, status: 200, json: async () => ({ id: 'i1' }) }
    : url.endsWith('/tryons') ? { ok: true, status: 202, json: async () => ({ id: 't9' }) }
    : { ok: true, status: 200, json: async () => ({ status: 'failed', message: '<b>garment</b> not visible' }) };
  const state = new TryOnRouteState();
  const r = await handleTryOn({ method: 'POST', fields: fields(), files: files(), state,
    deps: { fetchFn: failed, apiKey: 'k', sleep: async () => {} } });
  ok('6 failed detail sanitized', r.body.code === 'TRYON_FAILED' && r.body.detail.includes('garment') && !/[<>]/.test(r.body.detail));
  ok('6 failure releases budget', state.guard.spent === 0 && state.guard.reserved === 0 && state.cap.global === 0);
}
// 7. Judge reserve locked: spent 60/100, reserve 40 -> blocked, zero upstream.
{
  const c = { n: 0 }, state = new TryOnRouteState({ budget: 100, judgeReserve: 40, spent: 60 });
  const r = await handleTryOn({ method: 'POST', fields: fields(), files: files(), state, deps: deps(c) });
  ok('7 judge reserve 40 locked', r.status === 402 && r.body.code === 'JUDGE_RESERVE_LOCKED' && c.n === 0);
  const c2 = { n: 0 }, judge = new TryOnRouteState({ budget: 100, judgeReserve: 40, spent: 60, judgePhase: true });
  const r2 = await handleTryOn({ method: 'POST', fields: fields(), files: files(), state: judge, deps: deps(c2) });
  ok('7 judge phase may spend reserve', r2.status === 200 && judge.guard.spent === 61);
}
// 7b. Daily cap blocks before upstream.
{
  const c = { n: 0 }, state = new TryOnRouteState({ perVisitorPerDay: 1 });
  await handleTryOn({ method: 'POST', fields: fields(), files: files(), visitorId: 'v9', state, deps: deps(c) });
  const before = c.n;
  const r = await handleTryOn({ method: 'POST', fields: fields({ idempotencyKey: 'rewear-attempt-0002' }), files: files(), visitorId: 'v9', state, deps: deps(c) });
  ok('7b visitor daily cap', r.status === 429 && c.n === before);
}
// 8. Access code configured + missing/wrong: 401 zero upstream; right code passes.
{
  const c = { n: 0 }, state = new TryOnRouteState();
  const r = await handleTryOn({ method: 'POST', fields: fields(), files: files(), state, deps: deps(c, { expectedAccessCode: 'judge-code' }) });
  ok('8 no access code refused', r.status === 401 && c.n === 0);
  const r2 = await handleTryOn({ method: 'POST', fields: fields({ accessCode: 'judge-code' }), files: files(), state, deps: deps(c, { expectedAccessCode: 'judge-code' }) });
  ok('8 right access code passes', r2.status === 200);
}
// Method gate + no-store honesty.
{
  const c = { n: 0 };
  const r = await handleTryOn({ method: 'GET', fields: fields(), files: files(), state: new TryOnRouteState(), deps: deps(c) });
  ok('GET refused zero upstream', r.status === 405 && c.n === 0);
  const r2 = await handleTryOn({ method: 'POST', fields: fields(), files: files(), state: new TryOnRouteState(),
    deps: { fetchFn: fakeUpstream({ n: 0 }), apiKey: 'k', sleep: async () => {} } });
  ok('no store configured is labelled', r2.status === 200 && r2.body.selfStored === false);
}
// 7c. Concurrency: cap 1/visitor, 5 parallel attempts (distinct keys,
// upstream held open) -> exactly 1 reaches upstream, 4 get 429, 1 credit.
// Regression for check-then-record-after-await cap bypass (2026-12-30).
{
  let release; const gate = new Promise(r => release = r); let entered = 0;
  const slow = async url => { const json = b => ({ ok: true, status: 200, json: async () => b });
    if (url.endsWith('/images')) { entered++; await gate; return json({ id: 'i' + entered }); }
    if (url.endsWith('/tryons')) return json({ id: 't', status: 'pending' });
    return json({ status: 'success', resultUrl: 'https://example.invalid/r.jpg' }); };
  const state = new TryOnRouteState({ perVisitorPerDay: 1, globalPerDay: 12 });
  const ps = [1, 2, 3, 4, 5].map(n => handleTryOn({ method: 'POST',
    fields: fields({ idempotencyKey: 'rewear-attempt-000' + n }), files: files(),
    visitorId: 'v1', state, deps: { fetchFn: slow, apiKey: 'k', sleep: async () => {} } }));
  await new Promise(r => setTimeout(r, 50));
  ok('7c only 1 parallel attempt reaches upstream', entered === 1);
  release();
  const rs = await Promise.all(ps);
  ok('7c 1x200 + 4x429, spent=1 cap=1',
    rs.filter(r => r.status === 200).length === 1 && rs.filter(r => r.status === 429).length === 4
    && state.guard.spent === 1 && state.cap.global === 1);
}
// 7d. Budget refusal hands the cap slot back (no credit burned).
{
  const c = { n: 0 }, state = new TryOnRouteState({ budget: 100, judgeReserve: 40, spent: 60 });
  const r = await handleTryOn({ method: 'POST', fields: fields(), files: files(), state, deps: deps(c) });
  ok('7d budget-blocked attempt keeps cap slot', r.status === 402 && state.cap.global === 0 && c.n === 0);
}
// 7e. Self-store failure after upstream success: the credit is already
// burned, so the paid result must survive (upstream URL, selfStored
// false), spend/cap must record, and a same-key retry must dedupe
// instead of re-running upstream. Regression for store-throw losing
// the result + releasing accounting (2026-12-31).
{
  const c = { n: 0 }, state = new TryOnRouteState();
  const badStore = deps(c, { storeResult: async () => { throw new Error('RESULT_DOWNLOAD_500'); } });
  const r = await handleTryOn({ method: 'POST', fields: fields(), files: files(), visitorId: 'v1', state, deps: badStore });
  ok('7e store failure keeps paid result', r.status === 200
    && r.body.resultUrl === 'https://example.invalid/r.jpg' && r.body.selfStored === false);
  ok('7e store failure still records spend+cap', state.guard.spent === 1 && state.cap.global === 1);
  const before = c.n;
  const r2 = await handleTryOn({ method: 'POST', fields: fields(), files: files(), visitorId: 'v1', state, deps: badStore });
  ok('7e same-key retry deduped after store failure', r2.status === 200 && c.n === before && state.guard.spent === 1);
}
// 10. Static root must not expose server/test sources.
ok('10 static guard', isPublicStaticPath('/index.html') && isPublicStaticPath('/app.js')
  && !isPublicStaticPath('/server/clothsy-live.mjs') && !isPublicStaticPath('/test/engine.test.mjs')
  && !isPublicStaticPath('/%73erver/clothsy-live.mjs') && !isPublicStaticPath('/../server/x')
  && !isPublicStaticPath('/server') && isPublicStaticPath('/lib/outfit-engine.js'));
console.log(passed + '/' + passed + ' tryon-route tests passed');
