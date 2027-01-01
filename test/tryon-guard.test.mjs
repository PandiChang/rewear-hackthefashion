import assert from 'node:assert';
import { validateTryOnRequest, friendlyError, pollDelayMs, DailyCap } from '../lib/tryon-guard.js';
const img = { type: 'image/jpeg', bytes: 500000 };
assert.equal(validateTryOnRequest({ consent: true, adult: true, personImage: img, garmentImage: img }).ok, true);
assert.ok(validateTryOnRequest({ consent: false, adult: true, personImage: img, garmentImage: img }).errors.includes('CONSENT_REQUIRED'));
assert.ok(validateTryOnRequest({ consent: true, adult: true, personImage: { type: 'image/gif', bytes: 1 }, garmentImage: { type: 'image/png', bytes: 5 * 1024 * 1024 } }).errors.length === 2);
assert.equal(friendlyError('INSUFFICIENT_CREDITS', 402).retryable, false);
assert.equal(friendlyError('WHATEVER', 503).retryable, true);
assert.ok(pollDelayMs(0) === 2000 && pollDelayMs(99) === 5000 && pollDelayMs(-1) === 2000);
const cap = new DailyCap({ perVisitorPerDay: 2, globalPerDay: 3 });
const t = Date.UTC(2026, 11, 16, 12);
cap.record('a', t); cap.record('a', t);
assert.equal(cap.check('a', t).reason, 'visitor-daily-cap');
assert.equal(cap.check('b', t).ok, true);
cap.record('b', t); assert.equal(cap.check('c', t).reason, 'global-daily-cap');
assert.equal(cap.check('a', t + 86400e3).ok, true, 'cap resets next day');
// D3 regressions: dimensions enforced; NaN caps fall back, never unlimited.
assert.ok(validateTryOnRequest({consent:true,adult:true,personImage:{type:'image/jpeg',bytes:10,width:8000,height:10},garmentImage:{type:'image/png',bytes:10}}).errors.includes('PERSON_IMAGE_DIMENSIONS_TOO_LARGE'));
const nanCap = new DailyCap({perVisitorPerDay:NaN, globalPerDay:NaN});
nanCap.record('v',t); nanCap.record('v',t); nanCap.record('v',t);
assert.equal(nanCap.check('v',t).ok,false,'NaN cap must not mean unlimited');
// 2026-12-16 late regressions: prototype keys, garbage clock/dimensions.
assert.equal(friendlyError('__proto__',503).retryable,true);
assert.equal(friendlyError('constructor',400).retryable,false);
assert.equal(new DailyCap().check('v',NaN).ok,true,'garbage clock safe');
assert.ok(validateTryOnRequest({consent:true,adult:true,personImage:{type:'image/jpeg',bytes:10,width:0,height:-5},garmentImage:{type:'image/png',bytes:10,width:NaN}}).errors.includes('PERSON_IMAGE_DIMENSIONS_INVALID'));
assert.equal(new DailyCap(null).check('v',1e308).ok,true,'null opts + huge clock safe');
assert.equal(validateTryOnRequest(null).ok,false,'null request safe');
assert.equal(friendlyError('X',Symbol('s')).retryable,false,'Symbol status safe');
// 2026-12-30 regression: reserve counts synchronously (parallel requests
// cannot all pass), release returns the slot, stale-day release is a no-op.
const rc = new DailyCap({ perVisitorPerDay: 1, globalPerDay: 2 });
const r1 = rc.reserve('a', t);
assert.equal(r1.ok, true); assert.equal(rc.reserve('a', t).reason, 'visitor-daily-cap', 'second parallel reserve blocked');
rc.release('a', r1.day, t);
assert.equal(rc.global, 0); assert.equal(rc.reserve('a', t).ok, true, 'released slot reusable');
const r2 = rc.reserve('b', t); assert.equal(r2.ok, true);
rc.release('b', r2.day, t + 86400e3); // released after midnight: new day untouched
assert.equal(rc.global, 0, 'stale-day release does not go negative');
assert.equal(rc.check('b', t + 86400e3).ok, true);
console.log('OK tryon-guard');
