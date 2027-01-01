// Try-on request guard — pure logic, no network, zero credits.
// Encodes DESIGN §2/§5/§9 contracts before any live Clothsy call exists:
// consent gate, image limits, friendly error mapping, poll schedule,
// per-visitor daily cap. Server route must re-check all of this; the
// browser copy is UX only and is never trusted.
export const IMAGE_LIMITS = { maxBytes: 4 * 1024 * 1024, types: ['image/jpeg', 'image/png'], maxEdgePx: 1600 };
export function validateTryOnRequest(opts = {}) {
  const { consent, adult, personImage, garmentImage } = (opts && typeof opts === 'object') ? opts : {};
  const errors = [];
  if (consent !== true) errors.push('CONSENT_REQUIRED');       // official: consent:true mandatory
  if (adult !== true) errors.push('ADULT_CONFIRMATION_REQUIRED'); // 422 if not one clear adult
  for (const [name, img] of [['person', personImage], ['garment', garmentImage]]) {
    if (!img) { errors.push(name.toUpperCase() + '_IMAGE_MISSING'); continue; }
    if (!IMAGE_LIMITS.types.includes(img.type)) errors.push(name.toUpperCase() + '_UNSUPPORTED_IMAGE');
    if (!Number.isFinite(img.bytes) || img.bytes <= 0) errors.push(name.toUpperCase() + '_IMAGE_EMPTY');
    else if (img.bytes > IMAGE_LIMITS.maxBytes) errors.push(name.toUpperCase() + '_IMAGE_TOO_LARGE');
    // maxEdgePx was declared but never enforced: an 8000px upload passed.
    // Present-but-garbage dimensions (0 / negative / NaN / string) are not
    // "unknown": they mean corrupt metadata, so reject instead of waving
    // the image through to a paid call.
    for (const d of [img.width, img.height]) {
      if (d === undefined) continue;
      if (!Number.isFinite(d) || d <= 0) errors.push(name.toUpperCase() + '_IMAGE_DIMENSIONS_INVALID');
      else if (d > IMAGE_LIMITS.maxEdgePx) errors.push(name.toUpperCase() + '_IMAGE_DIMENSIONS_TOO_LARGE');
    }
  }
  return { ok: errors.length === 0, errors };
}
// Official error code -> what the user sees + whether retrying can help.
// Retryable only where the docs allow same-Idempotency-Key retry.
const ERROR_MAP = {
  MISSING_IDEMPOTENCY_KEY: ['Something went wrong on our side. Please try again.', true],
  INVALID_IMAGE_URL: ['That image link could not be read. Upload the photo instead.', false],
  IMAGE_DOWNLOAD_FAILED: ['That image could not be downloaded. Upload the photo instead.', false],
  UNSUPPORTED_IMAGE: ['Please use a JPEG or PNG photo.', false],
  INVALID_IMAGE_ID: ['That photo session expired. Please upload it again.', false],
  INVALID_API_KEY: ['Live try-on is unavailable right now. Demo mode still works.', false],
  INSUFFICIENT_CREDITS: ['Live try-on credits are used up. Demo mode still works.', false],
  CONSENT_REQUIRED: ['Please confirm consent before trying on.', false],
  IMAGE_TOO_LARGE: ['That photo is over 4 MB. A smaller copy will work.', false],
  PERSON_PHOTO_REJECTED: ['Use a clear full-body photo of one adult.', false],
  IMAGE_REJECTED: ['That photo could not be used. Try a clearer one.', false],
  GARMENT_REJECTED: ['That garment photo could not be used. Try a flat, plain-background shot.', false],
  RATE_LIMITED: ['Too many try-ons at once. Wait a moment and retry.', true],
};
export function friendlyError(code, httpStatus) {
  // hasOwn: '__proto__'/'constructor' must not hit Object.prototype and throw.
  if (Object.hasOwn(ERROR_MAP, code)) { const [message, retryable] = ERROR_MAP[code]; return { message, retryable }; }
  if (Number.isFinite(httpStatus) && httpStatus >= 500) return { message: 'The try-on service hiccuped. Retrying is safe — you will not be charged twice.', retryable: true };
  if (httpStatus === 429) return { message: ERROR_MAP.RATE_LIMITED[0], retryable: true };
  return { message: 'Try-on failed. No credit was charged for a failed try-on.', retryable: false };
}
// Poll every 2-3s (docs), back off, and give up at ~90s: a stuck pending
// must surface as a timeout with the credit state explained, not spin.
export function pollDelayMs(attempt) {
  if (!Number.isFinite(attempt) || attempt < 0) return 2000;
  return Math.min(5000, 2000 + Math.floor(attempt) * 500);
}
export const POLL_TIMEOUT_MS = 90000;
// Per-visitor daily cap for the public live demo (judge NAT note in
// DESIGN §9: cap is generous and demo mode is never capped).
export class DailyCap {
  constructor(opts = {}) {
    const { perVisitorPerDay = 3, globalPerDay = 12 } = (opts && typeof opts === 'object') ? opts : {};
    // NaN caps made every comparison false = unlimited live spend.
    const cap = (v, d) => Number.isFinite(v) ? Math.max(0, Math.floor(v)) : d;
    this.perVisitorPerDay = cap(perVisitorPerDay, 3); this.globalPerDay = cap(globalPerDay, 12);
    this.day = null; this.byVisitor = new Map(); this.global = 0;
  }
  #roll(now) {
    // Finite-but-huge is still an invalid Date; fall back to the real clock.
    if (!Number.isFinite(now) || Math.abs(now) > 8.64e15) now = Date.now();
    const d = new Date(now).toISOString().slice(0, 10);
    if (d !== this.day) { this.day = d; this.byVisitor.clear(); this.global = 0; }
  }
  check(visitorId, now = Date.now()) {
    this.#roll(now);
    if (this.global >= this.globalPerDay) return { ok: false, reason: 'global-daily-cap' };
    if ((this.byVisitor.get(visitorId) || 0) >= this.perVisitorPerDay) return { ok: false, reason: 'visitor-daily-cap' };
    return { ok: true };
  }
  record(visitorId, now = Date.now()) { this.#roll(now); this.byVisitor.set(visitorId, (this.byVisitor.get(visitorId) || 0) + 1); this.global++; }
  // Reserve-before-await: check()+record-after-success let N parallel
  // requests from one visitor all pass the cap before any recorded
  // (probed 2026-12-30: cap 1/visitor, 5 concurrent -> 5 live spends).
  // reserve() counts the slot synchronously; release() gives it back on
  // failure. The returned day pins the slot: releasing after midnight
  // must not decrement the new day's fresh counts.
  reserve(visitorId, now = Date.now()) {
    const c = this.check(visitorId, now);
    if (!c.ok) return c;
    this.record(visitorId, now);
    return { ok: true, day: this.day };
  }
  release(visitorId, day, now = Date.now()) {
    this.#roll(now);
    if (day !== this.day) return; // slot belonged to a day already reset
    const n = (this.byVisitor.get(visitorId) || 0) - 1;
    if (n > 0) this.byVisitor.set(visitorId, n); else this.byVisitor.delete(visitorId);
    this.global = Math.max(0, this.global - 1);
  }
}
