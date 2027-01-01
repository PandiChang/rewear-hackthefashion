// /api/tryon route core (batch8): pure handler, no HTTP server, no deploy.
// The hosting layer adapts req/res + multipart parsing to this shape;
// everything money-adjacent (access code, consent/adult re-check,
// idempotency dedupe, daily cap, judge-reserve budget) is decided here
// BEFORE any upstream call, and is testable with a fake upstream at
// zero credits. Order is locked (batch7 spec):
// access code -> method -> consent+adult -> idempotency key -> dedupe
// -> daily cap -> budget reserve -> live chain -> self-store -> record.
// Any rejection before the live chain = zero upstream calls.
import { runLiveTryOn, validateIdempotencyKey, LiveTryOnError } from './clothsy-live.mjs';
import { DailyCap } from '../lib/tryon-guard.js';
import { CreditGuard } from '../lib/outfit-engine.js';

export class TryOnRouteState {
  constructor({ budget = 100, judgeReserve = 40, judgePhase = false, spent = 0,
    perVisitorPerDay = 3, globalPerDay = 12 } = {}) {
    this.guard = new CreditGuard({ budget, judgeReserve, judgePhase, spent, mock: false });
    this.cap = new DailyCap({ perVisitorPerDay, globalPerDay });
    this.seen = new Map(); // idempotencyKey -> settled {status, body} (dedupe retries)
    this.inFlight = new Set();
  }
}

// Static hosting must never serve server/test sources (batch7 matrix 10):
// app/ as web root previously exposed /server/clothsy-live.mjs with 200.
export function isPublicStaticPath(p) {
  if (typeof p !== 'string') return false;
  let decoded;
  try { decoded = decodeURIComponent(p); } catch { return false; }
  const norm = '/' + decoded.replaceAll('\\', '/').split('/').filter(s => s && s !== '.').join('/');
  if (norm.includes('..')) return false;
  return !/^\/(server|test)(\/|$)/.test(norm);
}

const reply = (status, body) => ({ status, body });

// fields: {consent, adult, idempotencyKey, title, accessCode} as strings
// from multipart; files: {personImage, garmentImage} {type, data, name}.
// deps: {fetchFn, apiKey, sleep, storeResult(url)->selfStoredUrl,
//        expectedAccessCode ('' = not configured; set in production)}
export async function handleTryOn({ method, fields = {}, files = {}, visitorId = 'anon', state, deps = {} }) {
  if (!state) throw new Error('TryOnRouteState required');
  // 1. Access code first: a bare public deployment must not burn credits.
  //    When the host configures a code, missing/wrong = 401, zero upstream.
  if (deps.expectedAccessCode && fields.accessCode !== deps.expectedAccessCode)
    return reply(401, { code: 'ACCESS_CODE_REQUIRED' });
  // 2. Method.
  if (method !== 'POST') return reply(405, { code: 'METHOD_NOT_ALLOWED' });
  // 3. Consent + adult re-checked server-side; browser gates are UX only.
  if (fields.consent !== 'true') return reply(400, { code: 'CONSENT_REQUIRED' });
  if (fields.adult !== 'true') return reply(400, { code: 'ADULT_CONFIRMATION_REQUIRED' });
  // 4. Idempotency key shape before anything touches upstream.
  try { validateIdempotencyKey(fields.idempotencyKey); }
  catch { return reply(400, { code: 'MISSING_IDEMPOTENCY_KEY' }); }
  const key = fields.idempotencyKey;
  // 5. Dedupe: same key retry returns the settled result, never re-charges.
  if (state.seen.has(key)) return state.seen.get(key);
  if (state.inFlight.has(key)) return reply(409, { code: 'TRYON_IN_FLIGHT', retryable: true });
  // 6. Daily caps (visitor + global) before reserving budget. Reserve the
  // slot synchronously: check-now/record-after-await let parallel
  // requests from one visitor all pass before any of them recorded.
  const cap = state.cap.reserve(visitorId);
  if (!cap.ok) return reply(429, { code: 'DAILY_CAP', detail: cap.reason });
  // 7. Budget: judgeReserve stays locked until judging phase. A budget
  // refusal must hand the cap slot back — it burned no credit.
  const plan = state.guard.plan(visitorId, key) // per-attempt key: cache must not block a new photo;
  if (plan.action !== 'live') {
    state.cap.release(visitorId, cap.day);
    return reply(402, { code: plan.action === 'blocked-judge-reserve' ? 'JUDGE_RESERVE_LOCKED' : 'BUDGET_EXHAUSTED' });
  }
  const reservation = state.guard.reserve(visitorId, key);
  if (reservation.action !== 'live') { state.cap.release(visitorId, cap.day); return reply(402, { code: 'BUDGET_EXHAUSTED' }); }
  state.inFlight.add(key);
  try {
    const out = await runLiveTryOn({
      fetchFn: deps.fetchFn, apiKey: deps.apiKey, sleep: deps.sleep,
      idempotencyKey: key,
      request: {
        consent: true, adult: true,
        personImage: files.personImage, garmentImage: files.garmentImage,
        title: typeof fields.title === 'string' ? fields.title.slice(0, 120) : undefined,
      },
    });
    // 8. Self-store at once: upstream resultUrl dies in 24h. If the host
    //    has no store configured, say so in the body instead of faking it.
    //    A store failure must NOT fail the request: the upstream try-on
    //    already succeeded and burned its credit, so throwing here lost
    //    the paid result, released the budget/cap accounting (spent
    //    undercounted, budget cap bypassable while the store stays
    //    down), and left no dedupe record, so a same-key retry re-ran
    //    the whole upstream chain (probed 2026-12-31). Fall back to the
    //    upstream URL labelled selfStored=false instead.
    let resultUrl = out.resultUrl, selfStored = false;
    if (typeof deps.storeResult === 'function') {
      try {
        const stored = await deps.storeResult(out.resultUrl);
        if (typeof stored === 'string' && stored.length > 0) { resultUrl = stored; selfStored = true; }
      } catch { /* keep upstream URL; spend/cap/dedupe below still record */ }
    }
    state.guard.record(visitorId, key, resultUrl, { selfStored });
    // Cap slot was counted at reserve() time (step 6); success keeps it.
    const settled = reply(200, { resultUrl, selfStored, label: out.label });
    state.seen.set(key, settled);
    return settled;
  } catch (e) {
    // Failure releases the reservation (guard.record is success-only;
    // drop the in-flight reservation so budget is not leaked) and the
    // daily-cap slot (failed try-ons are not charged, so they must not
    // eat the visitor's daily allowance either).
    state.guard.release(visitorId, key);
    state.cap.release(visitorId, cap.day);
    if (e instanceof LiveTryOnError)
      return reply(e.status >= 400 && e.status < 600 ? e.status : 502,
        { code: e.code, ...(e.detail ? { detail: e.detail } : {}), retryable: !!e.retryable });
    return reply(502, { code: 'TRYON_FAILED' });
  } finally {
    state.inFlight.delete(key);
  }
}
