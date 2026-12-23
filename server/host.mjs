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

export function makeFileStore({ dir, fetchFn = fetch }) {
  return async (resultUrl) => {
    const res = await fetchFn(resultUrl);
    if (!res.ok) throw new Error('RESULT_DOWNLOAD_' + res.status);
    const type = res.headers?.get?.('content-type') || '';
    const ext = type.includes('png') ? 'png' : type.includes('jpeg') || type.includes('jpg') ? 'jpg' : null;
    if (!ext) throw new Error('RESULT_BAD_TYPE');
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > 8 * 1024 * 1024) throw new Error('RESULT_BAD_SIZE');
    await mkdir(dir, { recursive: true });
    const name = randomUUID() + '.' + ext;
    await writeFile(path.join(dir, name), buf);
    return '/results/' + name; // self-stored copy outlives the 24h upstream URL
  };
}

async function readBody(req) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > MAX_BODY) throw new Error('BODY_TOO_LARGE'); chunks.push(c); }
  return Buffer.concat(chunks);
}

export function createHost({ state = new TryOnRouteState(), deps = {}, root = APP_ROOT, resultsDir } = {}) {
  const send = (res, status, body, type = 'application/json; charset=utf-8') => {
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
        const visitorId = String(req.headers['x-visitor-id'] || req.socket.remoteAddress || 'anon').slice(0, 64);
        const r = await handleTryOn({ method: 'POST', fields, files, visitorId, state, deps });
        return send(res, r.status, r.body);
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
