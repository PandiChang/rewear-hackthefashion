// Batch9 host layer: zero-dependency HTTP server wiring the batch8 route
// core to real HTTP/multipart + guarded static hosting. Local rehearsal
// only until deployed by the parent session; never run bare in public:
// if an API key is configured without an access code, /api/tryon fails
// closed (503) instead of letting anyone burn credits.
// Env (server only, never in repo/frontend): CLOTHSY_API_KEY,
// TRYON_ACCESS_CODE, PORT, RESULTS_DIR.
import http from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleTryOn, TryOnRouteState, isPublicStaticPath } from './tryon-route.mjs';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_BODY = 9 * 1024 * 1024; // two 4MB images + fields, hard cap
const STATIC_TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml' };
// Allowlist, not just denylist: only these public shapes are ever served.
const STATIC_OK = /^(\/|\/index\.html|\/app\.js|\/styles\.css|\/lib\/[a-z0-9-]+\.js|\/seed\/[a-z0-9-]+\.svg|\/results\/[a-f0-9-]{36}\.(jpg|png))$/;

const MAX_RESULT = 8 * 1024 * 1024;

// SSRF guard for the result download: resultUrl comes from the upstream
// response, and pollTryOn only checks the https:// prefix, so a hostile
// or compromised upstream could hand back https://169.254.169.254/...
// (cloud metadata), a loopback/private literal, or a public URL that
// redirects inward — fetch follows redirects by default. Probed
// 2026-12-31: makeFileStore happily fetched and stored
// http://127.0.0.1:<port>/secret.jpg and a 302 into it. Only public
// https URLs may be fetched, redirects are followed manually (max 3)
// with every hop re-validated. Residual: a public hostname resolving
// to a private address (DNS rebinding) needs resolver pinning at
// deploy time; literal/redirect inward hops are closed here. A blocked
// store still falls back to the upstream URL (selfStored=false), so a
// paid result is never lost to this guard.
function isNonPublicIpv4(o) {
  const [a, b, c] = o;
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 192 && b === 0 && (c === 0 || c === 2))
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
    || (a === 203 && b === 0 && c === 113);
}
function assertPublicResultUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new Error('RESULT_URL_BLOCKED'); }
  const host = u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (u.protocol !== 'https:' || u.username || u.password || !host)
    throw new Error('RESULT_URL_BLOCKED');
  if (host === 'localhost' || host.endsWith('.localhost')
      || host.endsWith('.local') || host.endsWith('.internal'))
    throw new Error('RESULT_URL_BLOCKED');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    // WHATWG URL parsing already normalises decimal/octal/hex IPv4
    // forms (2130706433, 0x7f000001, 0177.0.0.1) to dotted quad.
    if (isNonPublicIpv4(host.split('.').map(Number)))
      throw new Error('RESULT_URL_BLOCKED');
    return u;
  }
  if (host.includes(':')) { // IPv6 literal
    const mapped = host.match(/^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mapped) {
      const hi = parseInt(mapped[1], 16), lo = parseInt(mapped[2], 16);
      if (isNonPublicIpv4([hi >> 8, hi & 255, lo >> 8, lo & 255]))
        throw new Error('RESULT_URL_BLOCKED');
      return u;
    }
    if (host === '::' || host === '::1' || /^fe[89ab]/.test(host)
        || /^f[cd]/.test(host) || host.startsWith('ff')
        || host.startsWith('2001:db8:') || host === '2001:db8::')
      throw new Error('RESULT_URL_BLOCKED');
    return u;
  }
  if (!host.includes('.')) throw new Error('RESULT_URL_BLOCKED'); // intranet label
  return u;
}

export function makeFileStore({ dir, fetchFn = fetch, downloadTimeoutMs = 30000 }) {
  const budgetMs = Number.isFinite(downloadTimeoutMs) && downloadTimeoutMs > 0
    ? downloadTimeoutMs : 30000;
  return async (resultUrl) => {
    // Overall download deadline: a hung fetch (no headers) or a
    // slow-drip body (chunk then silence) otherwise hangs forever,
    // pinning the route's in-flight key and daily-cap slot with no
    // error to fall back on (probed 2026-12-31: both still pending
    // at 400ms). Abort the fetch and cancel the reader at the
    // deadline; the route treats a store failure as selfStored=false
    // and still returns the upstream URL, so the paid result survives.
    const ctrl = new AbortController();
    let timedOut = false, readerRef = null, rejectDeadline;
    const deadline = new Promise((_, reject) => { rejectDeadline = reject; });
    const timer = setTimeout(() => {
      timedOut = true;
      try { ctrl.abort(); } catch { /* already settled */ }
      try { readerRef?.cancel?.()?.catch?.(() => {}); } catch { /* already closed */ }
      rejectDeadline(new Error('RESULT_DOWNLOAD_TIMEOUT'));
    }, budgetMs);
    try {
      return await Promise.race([download(), deadline]);
    } finally { clearTimeout(timer); }

    async function download() {
    let res, current = assertPublicResultUrl(resultUrl);
    for (let hop = 0; ; hop++) {
      try { res = await fetchFn(current.href, { signal: ctrl.signal, redirect: 'manual' }); }
      catch (e) { throw timedOut ? new Error('RESULT_DOWNLOAD_TIMEOUT') : e; }
      if (![301, 302, 303, 307, 308].includes(res.status)) break;
      const loc = res.headers?.get?.('location');
      try { await res.body?.cancel?.(); } catch { /* already closed */ }
      if (!loc || hop >= 3) throw new Error('RESULT_DOWNLOAD_' + res.status);
      current = assertPublicResultUrl(new URL(loc, current).href);
    }
    if (!res.ok) throw new Error('RESULT_DOWNLOAD_' + res.status);
    const type = res.headers?.get?.('content-type') || '';
    const ext = type.includes('png') ? 'png' : type.includes('jpeg') || type.includes('jpg') ? 'jpg' : null;
    if (!ext) throw new Error('RESULT_BAD_TYPE');
    // Stream with a hard cap: arrayBuffer() materialised the WHOLE body
    // before the size check, so an oversized/lying upstream (or redirect
    // target) could OOM the host with a multi-GB "image" (probed
    // 2026-12-31: 64MB stream fully pulled before RESULT_BAD_SIZE).
    // Cancel the reader the moment the cap is crossed; a declared
    // content-length over the cap is rejected without reading at all,
    // but the stream count is authoritative (the header can lie low).
    const declared = Number(res.headers?.get?.('content-length'));
    let buf;
    if (Number.isFinite(declared) && declared > MAX_RESULT) {
      try { await res.body?.cancel?.(); } catch { /* already closed */ }
      throw new Error('RESULT_BAD_SIZE');
    }
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      readerRef = reader;
      const chunks = []; let n = 0;
      for (;;) {
        let chunk;
        try { chunk = await reader.read(); }
        catch (e) { throw timedOut ? new Error('RESULT_DOWNLOAD_TIMEOUT') : e; }
        const { done, value } = chunk;
        if (done) break;
        n += value.byteLength;
        if (n > MAX_RESULT) {
          try { await reader.cancel(); } catch { /* already closed */ }
          throw new Error('RESULT_BAD_SIZE');
        }
        chunks.push(Buffer.from(value));
      }
      buf = Buffer.concat(chunks, n);
    } else {
      // Injected fakes without a body stream (tests); real fetch
      // Responses always take the streaming path above.
      buf = Buffer.from(await res.arrayBuffer());
    }
    if (!buf.length || buf.length > MAX_RESULT) throw new Error('RESULT_BAD_SIZE');
    // A body that completes only after the deadline must not write an
    // orphan file nobody references; the caller already fell back.
    if (timedOut) throw new Error('RESULT_DOWNLOAD_TIMEOUT');
    await mkdir(dir, { recursive: true });
    const name = randomUUID() + '.' + ext;
    await writeFile(path.join(dir, name), buf);
    return '/results/' + name; // self-stored copy outlives the 24h upstream URL
    }
  };
}

async function readBody(req) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > MAX_BODY) throw new Error('BODY_TOO_LARGE'); chunks.push(c); }
  return Buffer.concat(chunks);
}

export function createHost({ state = new TryOnRouteState(), deps = {}, root = APP_ROOT, resultsDir,
  maxConcurrentTryOn = 4 } = {}) {
  // Concurrency cap for /api/tryon: the body (up to MAX_BODY) is fully
  // buffered and multipart-parsed BEFORE the access code is checked in
  // the route, and there was no limit on how many such requests could
  // be in flight at once — probed 2026-12-31: 12 unauthenticated
  // slow-drip POSTs (1MB sent of a declared 9MB, rest withheld) were
  // all held buffering with no response, so memory use scaled linearly
  // with attacker connections (~9MB body + parse copies each). A live
  // try-on legitimately occupies a slot for up to ~2min (poll), but a
  // judge is one user and the daily cap is 12, so 4 concurrent is
  // generous; excess gets an immediate retryable 503 before any body
  // byte is read.
  const maxTryOn = Number.isFinite(maxConcurrentTryOn) && maxConcurrentTryOn > 0
    ? Math.floor(maxConcurrentTryOn) : 4;
  let tryOnActive = 0;
  const send = (res, status, body, type = 'application/json; charset=utf-8') => {
    if (res.destroyed || res.writableEnded) return; // client left mid-try-on
    res.writeHead(status, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
    res.end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const p = decodeURIComponent(url.pathname);
      if (p === '/api/tryon') {
        // Fail closed: a live key with no access code must never serve.
        if (deps.apiKey && !deps.expectedAccessCode)
          return send(res, 503, { code: 'LIVE_NOT_CONFIGURED' });
        if (req.method !== 'POST') {
          const r = await handleTryOn({ method: req.method, fields: {}, state, deps });
          return send(res, r.status, r.body);
        }
        // Declared-oversized body: refuse before reading a byte (the
        // streaming cap in readBody still guards chunked/lying senders).
        const declaredLen = Number(req.headers['content-length']);
        if (Number.isFinite(declaredLen) && declaredLen > MAX_BODY)
          return send(res, 413, { code: 'BODY_TOO_LARGE' });
        if (tryOnActive >= maxTryOn)
          return send(res, 503, { code: 'TRYON_BUSY', retryable: true });
        tryOnActive++;
        try {
          let form;
          try {
            const body = await readBody(req);
            form = await new Request('http://localhost/api/tryon', {
              method: 'POST', headers: { 'content-type': req.headers['content-type'] || '' }, body,
            }).formData();
          } catch (e) {
            return send(res, e.message === 'BODY_TOO_LARGE' ? 413 : 400,
              { code: e.message === 'BODY_TOO_LARGE' ? 'BODY_TOO_LARGE' : 'BAD_MULTIPART' });
          }
          const fields = {}, files = {};
          for (const k of ['consent', 'adult', 'idempotencyKey', 'title', 'accessCode'])
            if (typeof form.get(k) === 'string') fields[k] = form.get(k);
          for (const k of ['personImage', 'garmentImage']) {
            const f = form.get(k);
            if (f && typeof f.arrayBuffer === 'function')
              files[k] = { type: f.type, name: f.name, data: new Uint8Array(await f.arrayBuffer()) };
          }
          // Visitor identity for the daily cap comes from the socket only.
          // A client-supplied x-visitor-id header is rotatable per request
          // (probed 2026-12-31: cap 1/visitor, 3 rotating headers = 3 live
          // spends), and the real frontend never sends one. Behind a
          // reverse proxy this collapses to the proxy IP, so a deployed
          // host must revisit client-IP handling with platform-verified
          // forwarding info — never by trusting a client header again.
          const visitorId = String(req.socket.remoteAddress || 'anon').slice(0, 64);
          const r = await handleTryOn({ method: 'POST', fields, files, visitorId, state, deps });
          return send(res, r.status, r.body);
        } finally { tryOnActive--; }
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { code: 'METHOD_NOT_ALLOWED' });
      if (!isPublicStaticPath(p) || !STATIC_OK.test(p)) return send(res, 404, { code: 'NOT_FOUND' });
      const rel = p === '/' ? 'index.html' : p.slice(1);
      const base = rel.startsWith('results/') && resultsDir ? resultsDir : root;
      const file = path.resolve(base, rel.startsWith('results/') && resultsDir ? rel.slice(8) : rel);
      if (!file.startsWith(path.resolve(base) + path.sep)) return send(res, 404, { code: 'NOT_FOUND' });
      try {
        const data = await readFile(file);
        return send(res, 200, req.method === 'HEAD' ? Buffer.alloc(0) : data,
          STATIC_TYPES[path.extname(file)] || 'application/octet-stream');
      } catch { return send(res, 404, { code: 'NOT_FOUND' }); }
    } catch { return send(res, 500, { code: 'HOST_ERROR' }); }
  });
}

if (import.meta.url === 'file://' + process.argv[1]) {
  const resultsDir = process.env.RESULTS_DIR || path.join(APP_ROOT, 'results');
  const deps = {
    apiKey: process.env.CLOTHSY_API_KEY || '',
    expectedAccessCode: process.env.TRYON_ACCESS_CODE || '',
    fetchFn: fetch,
    storeResult: makeFileStore({ dir: resultsDir }),
  };
  const port = Number(process.env.PORT || 8787);
  createHost({ deps, resultsDir }).listen(port, () =>
    console.log(`Rewear host on :${port} live=${!!deps.apiKey} accessCode=${!!deps.expectedAccessCode}`));
}
