// Regression guard (batch16, 2026-12-22): photo shrink in app.js must stay
// fail-closed — a corrupt/undecodable photo aborts BEFORE any upload, so no
// credit can be charged. Static source check because shrink uses browser
// APIs (createImageBitmap/canvas) unavailable under node.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
const src = readFileSync(new URL('../app.js', import.meta.url), 'utf8');

// 1. createImageBitmap failure rethrows (no fallback to original file).
assert.match(src, /createImageBitmap\(f\)\.catch\(\(\) => \{ throw new Error\(/,
  'shrink must throw when createImageBitmap fails');
// 2. toBlob returning null also throws.
assert.match(src, /if \(!blob\) throw new Error\(/,
  'shrink must throw when toBlob yields null');
// 3. No silent fallback: shrink never returns the original file `f`.
assert.ok(!/return f[;}]/.test(src), 'shrink must not fall back to original file');
// 4. Ordering: both shrink() awaits complete before the /api/tryon fetch,
//    so a failure on either photo means zero upload.
const personAt = src.indexOf('await shrink(person)');
const garmentAt = src.indexOf('await shrink(garment)');
const fetchAt = src.indexOf("fetch('/api/tryon'");
assert.ok(personAt > -1 && garmentAt > -1 && fetchAt > -1, 'shrink/fetch anchors present');
assert.ok(personAt < fetchAt && garmentAt < fetchAt,
  'both shrinks must precede the try-on fetch (zero upload on failure)');
// 5. EXIF/size intent pinned: re-encode caps longest side at 1600px JPEG.
assert.match(src, /1600 \/ Math\.max\(bmp\.width, bmp\.height\)/, '1600px cap present');
assert.match(src, /toBlob\(r, 'image\/jpeg', 0\.85\)/, 'JPEG re-encode present');
console.log('shrink-guard: fail-closed ordering OK');
