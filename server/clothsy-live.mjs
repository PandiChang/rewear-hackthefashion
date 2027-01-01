// Server-only Clothsy live adapter (DESIGN §2). The API key is read from
// the server environment by the caller and passed in; it must never reach
// browser code. fetch/sleep are injected so the whole chain is testable
// with a fake upstream at zero credits. No function here fakes success:
// every upstream failure surfaces as a typed error the UI can show while
// demo mode stays available.
export const CLOTHSY_BASE = 'https://api.clothsyai.fabricvton.com/api/v1';
const MAX_BYTES = 4 * 1024 * 1024;
const TYPES = new Set(['image/jpeg', 'image/png']);

export class LiveTryOnError extends Error {
  constructor(code, { status = 0, retryable = false, detail = '' } = {}) {
    super(code); this.code = code; this.status = status; this.retryable = retryable;
    this.detail = detail;
  }
}

// Batch6 fix 1: validate the idempotency key BEFORE any upstream call.
// Charset is restricted so a key can never smuggle header/control chars.
// Batch17: tightened to exactly what our producers emit (app.js
// newAttemptKey and outfit-engine reserve: 'rewear-' + alnum/hyphen).
// The old gate also allowed '.', '_' and ':', wider than any claimed
// official set (official charset still unverified); those are now
// rejected locally rather than passed upstream on assumption.
export function validateIdempotencyKey(key) {
  if (typeof key !== 'string' || key.length < 8 || key.length > 128
      || !/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(key))
    throw new LiveTryOnError('MISSING_IDEMPOTENCY_KEY');
  return true;
}

function validateImage(name, img) {
  if (!img || typeof img !== 'object') throw new LiveTryOnError(name + '_IMAGE_MISSING');
  if (!TYPES.has(img.type)) throw new LiveTryOnError(name + '_UNSUPPORTED_IMAGE');
  const bytes = img.data?.byteLength ?? img.bytes;
  if (!Number.isFinite(bytes) || bytes <= 0) throw new LiveTryOnError(name + '_IMAGE_EMPTY');
  if (bytes > MAX_BYTES) throw new LiveTryOnError(name + '_IMAGE_TOO_LARGE');
}

export function validateLiveRequest(req = {}) {
  if (req.consent !== true) throw new LiveTryOnError('CONSENT_REQUIRED');
  if (req.adult !== true) throw new LiveTryOnError('ADULT_CONFIRMATION_REQUIRED');
  validateImage('PERSON', req.personImage);
  validateImage('GARMENT', req.garmentImage);
  if (req.title !== undefined && (typeof req.title !== 'string' || req.title.length > 120))
    throw new LiveTryOnError('TITLE_TOO_LONG');
  return true;
}

// Per-call deadline: pollTryOn's 90s budget is only checked BETWEEN
// calls, so one hung fetch (or hung res.json()) never timed out at all
// (probed 2026-12-31: timeoutMs=50, still pending after 400ms) and the
// route's in-flight key, daily-cap slot and budget reservation were held
// forever. Every upstream call now aborts at callTimeoutMs (default 30s,
// generous for a 4MB upload / small JSON) and surfaces as retryable
// NETWORK_ERROR; a same-key retry dedupes upstream, so no double charge.
async function call(fetchFn, url, { method = 'GET', apiKey, headers = {}, body, callTimeoutMs = 30000 } = {}) {
  const ms = Number.isFinite(callTimeoutMs) && callTimeoutMs > 0 ? callTimeoutMs : 30000;
  const ctrl = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => { ctrl.abort(); reject(new LiveTryOnError('NETWORK_ERROR', { retryable: true })); }, ms);
  });
  let res, data = null;
  try {
    ({ res, data } = await Promise.race([deadline, (async () => {
      const r = await fetchFn(url, { method, headers: { Authorization: 'Bearer ' + apiKey, ...headers }, body, signal: ctrl.signal });
      let d = null;
      try { d = await r.json(); } catch (e) { if (ctrl.signal.aborted) throw e; /* non-JSON upstream body */ }
      return { res: r, data: d };
    })()]));
  } catch (e) {
    if (e instanceof LiveTryOnError) throw e;
    throw new LiveTryOnError('NETWORK_ERROR', { retryable: true });
  } finally { clearTimeout(timer); }
  if (!res.ok) {
    const code = typeof data?.code === 'string' ? data.code
      : typeof data?.error?.code === 'string' ? data.error.code : 'UPSTREAM_' + res.status;
    throw new LiveTryOnError(code, { status: res.status, retryable: res.status === 429 || res.status >= 500 });
  }
  return data;
}

export async function uploadImage({ fetchFn, apiKey, image, base = CLOTHSY_BASE, callTimeoutMs }) {
  const form = new FormData();
  form.append('file', new Blob([image.data], { type: image.type }), image.name || 'image.jpg');
  const data = await call(fetchFn, base + '/images', { method: 'POST', apiKey, body: form, callTimeoutMs });
  if (typeof data?.id !== 'string' || !data.id) throw new LiveTryOnError('UPLOAD_NO_ID', { retryable: true });
  return data.id; // opaque, <=600 chars per docs; stored verbatim, 24h life
}

export async function createTryOn({ fetchFn, apiKey, personImageId, garmentImageId, title, idempotencyKey, base = CLOTHSY_BASE, callTimeoutMs }) {
  validateIdempotencyKey(idempotencyKey);
  const data = await call(fetchFn, base + '/tryons', {
    method: 'POST', apiKey,
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify({ personImageId, garmentImageId, title, consent: true }), callTimeoutMs,
  });
  if (typeof data?.id !== 'string' || !data.id) throw new LiveTryOnError('CREATE_NO_ID', { retryable: true });
  return data;
}

export async function pollTryOn({ fetchFn, apiKey, id, base = CLOTHSY_BASE, sleep, timeoutMs = 90000, now = Date.now, callTimeoutMs }) {
  const wait = sleep || (ms => new Promise(r => setTimeout(r, ms)));
  const start = now();
  for (let attempt = 0; ; attempt++) {
    const data = await call(fetchFn, base + '/tryons/' + encodeURIComponent(id), { apiKey, callTimeoutMs });
    if (data?.status === 'success') {
      if (typeof data.resultUrl !== 'string' || !data.resultUrl.startsWith('https://'))
        throw new LiveTryOnError('SUCCESS_NO_RESULT_URL', { retryable: true });
      // resultUrl expires in 24h: caller must download/self-store at once.
      return { status: 'success', resultUrl: data.resultUrl, resultExpiresAt: now() + 24 * 3600e3, label: 'AI-generated try-on' };
    }
    if (data?.status === 'failed') {
      // Batch6 fix 2: keep upstream message as sanitized detail when no
      // code is given, instead of losing the reason. Detail is display
      // text only: strip control/markup chars, cap length, never eval.
      const raw = typeof data.message === 'string' ? data.message
        : typeof data.error?.message === 'string' ? data.error.message : '';
      const detail = raw.replace(/[\u0000-\u001f\u007f<>]/g, ' ').trim().slice(0, 200);
      const code = typeof data.code === 'string' && data.code ? data.code : 'TRYON_FAILED';
      throw new LiveTryOnError(code, { detail });
    }
    if (data?.status !== 'pending') throw new LiveTryOnError('UNKNOWN_STATUS_' + String(data?.status), { retryable: true });
    if (now() - start >= timeoutMs) throw new LiveTryOnError('TRYON_TIMEOUT', { retryable: true });
    await wait(Math.min(5000, 2000 + attempt * 500));
  }
}

// Full chain: validate -> upload both (free) -> create (1 credit on
// success, auto-refund on failure) -> poll. Caller owns CreditGuard
// reserve/record/release and the daily cap; this layer owns the wire.
export async function runLiveTryOn({ fetchFn, apiKey, request, idempotencyKey, sleep, base, callTimeoutMs }) {
  if (!apiKey) throw new LiveTryOnError('LIVE_NOT_CONFIGURED');
  if (typeof fetchFn !== 'function') throw new LiveTryOnError('LIVE_NOT_CONFIGURED');
  validateLiveRequest(request);
  validateIdempotencyKey(idempotencyKey); // before uploads: bad key = zero upstream calls
  const personImageId = await uploadImage({ fetchFn, apiKey, image: request.personImage, base, callTimeoutMs });
  const garmentImageId = await uploadImage({ fetchFn, apiKey, image: request.garmentImage, base, callTimeoutMs });
  const created = await createTryOn({ fetchFn, apiKey, personImageId, garmentImageId, title: request.title, idempotencyKey, base, callTimeoutMs });
  return pollTryOn({ fetchFn, apiKey, id: created.id, sleep, base, callTimeoutMs });
}

export async function fetchCredits({ fetchFn, apiKey, base = CLOTHSY_BASE, callTimeoutMs }) {
  if (!apiKey) throw new LiveTryOnError('LIVE_NOT_CONFIGURED');
  const data = await call(fetchFn, base + '/account', { apiKey, callTimeoutMs });
  const credits = data?.credits ?? data?.balance;
  if (!Number.isFinite(credits)) throw new LiveTryOnError('CREDITS_UNKNOWN', { retryable: true });
  return credits;
}
