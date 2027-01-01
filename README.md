# Rewear — wear what you already own

HackTheFashion Global'26 entry (Styling & Wardrobe): a capsule-wardrobe
restyler that recombines clothes you already own into new outfits, rescues
idle pieces, tracks cost-per-wear, and previews a hero piece with AI virtual
try-on (Clothsy) in live mode.

**Honest status of this build:** this is a static, mock-first demo. The
Try-On screen shows a colour-swatch placeholder preview — it does **not**
upload a photo, does **not** call the Clothsy API, and uses **zero credits**.
No API key exists in this frontend or repository; in live mode the key must
live only in a server-side environment variable, never in browser code.
The live try-on server layer (route + consent-checked upload + result
download, since result URLs expire after 24 h) exists locally and is
test-covered, but it is not deployed and has spent zero credits; authorised
seed photos and an approved smoke run are still pending (see Server
environment below).

## The five screens

1. **Wardrobe** — 12-piece seed capsule (prices in USD) with locally drawn
   garment illustrations in `seed/` (labelled "illustration — not a photo";
   they are demo artwork, not authorised try-on seed photos), idle-piece badges
   (90+ days unworn), cost-per-wear per piece, and the exact outfit count
   computed from the wardrobe (12 pieces → 120 outfits).
2. **Outfit Builder** — season / occasion / temperature filters over a real
   outfit engine: slot rules (a dress stands alone, a top needs a bottom),
   colour harmony, idle-piece rescue, recent-repeat penalty, locked/excluded
   pieces, colour-diverse pruning so large wardrobes stay fast.
3. **Try-On** — consent gate (rights + person's consent, adult; the
   button stays disabled until confirmed, and the handler re-checks).
   Demo mode is a labelled placeholder at zero credits; live mode would send
   the photo to the try-on service, with uploads kept at most 35 days.
4. **Lookbook** — saved outfits in `localStorage`, "Wore it today" marking
   (once per day per look, so wears and cost-per-wear cannot be inflated by
   repeat clicks).
5. **Wardrobe Insights** — total value (USD), combination count, idle list,
   highest cost-per-wear, and wears still needed to reach the $2.00 USD/wear
   break-even target (labelled in the UI).

Saved browser state is treated as untrusted: malformed, negative, duplicated
or oversized entries are filtered on load, names are HTML-escaped, and swatch
colours are whitelist-validated.

## Credit guard (live-mode budget protection)

`lib/outfit-engine.js` encodes the 100-credit budget so wiring cannot drift:
smoke 3 + chain test 3 + seed looks 24 + video 10 + **judge reserve 40** +
buffer 20 = 100. `new CreditGuard({ budget: 100, judgeReserve: 40 })` locks
the last 40 credits until `judgePhase` is flipped for the judging window, so
development and demo use can never burn the judging allowance. It also
provides per-call reservations with idempotency keys (retries do not
double-charge), mock/live cache separation (a mock result never poses as a
live one), and 24 h cache expiry matching the upstream result-URL lifetime
(self-stored copies never expire). `lib/tryon-guard.js` adds the consent/adult
gate, JPEG/PNG ≤ 4 MB and ≤ 1600 px image limits, friendly error mapping with
retryability, poll back-off with a 90 s timeout, and per-visitor/global daily
caps for a public live demo. The server route must re-check all of this; the
browser copy is UX only.

## Run locally

No build step and no dependencies. ES modules need HTTP (not `file://`):

```sh
cd app
python3 -m http.server 8000
# open http://localhost:8000
```

## Server environment (live mode only; never commit real values)

`server/host.mjs` reads these server-side variables only — none of them
belong in browser code or in this repository (`.gitignore` covers `.env*`,
`*.key`, and `results/`):

- `CLOTHSY_API_KEY` — Clothsy API key; empty means live try-on stays off.
- `TRYON_ACCESS_CODE` — access code gating the live try-on route.
- `PORT` — host port (default `8787`).
- `RESULTS_DIR` — where downloaded results are stored (default `results/`).

The server layer exists locally and is covered by the tests below, but it
has not been deployed and has spent zero credits; the static demo above
remains mock-first until authorised seed photos and a smoke run are approved.

## Tests (zero credits — no API calls anywhere)

```sh
npm test   # all seven suites below, in order
node test/engine.test.mjs        # outfit engine + credit guard
node test/tryon-guard.test.mjs   # consent / image / error / daily-cap guards
node test/recheck30.mjs          # 30-point recheck suite, prints 30/30
node test/shrink-guard.test.mjs  # shrink guard
node server/clothsy-live.test.mjs  # live-adapter validation (incl. idempotency key)
node server/tryon-route.test.mjs   # try-on route handling
node server/host.test.mjs          # static host / routing
```

## Layout

- `index.html` / `styles.css` / `app.js` — the five-screen static demo.
- `lib/outfit-engine.js` — seed wardrobe, outfit engine, insights, CreditGuard.
- `lib/tryon-guard.js` — try-on request validation and error/poll/cap logic.
- `test/` — Node test scripts above.
- `server/` — live-mode host, try-on route, and Clothsy adapter (local only,
  not deployed; see Server environment above).
- `seed/` — 12 locally drawn SVG illustrations plus `CREDITS.md`
  (provenance record only; not authorised seed photos, and not a licence).

`render.yaml` is a free-tier deploy blueprint (not yet deployed): secrets
stay in the host dashboard (`sync: false`), deploys are manual only
(`autoDeploy: false`, so a push cannot clear in-memory credit caps,
dedupe state, or self-stored results), the free filesystem is
ephemeral so self-stored results are same-session only, and the demo
stays mock-first. Wire format verified against the official Clothsy docs
on 2026-12-24: `POST /images` multipart field `file`, then
`POST /tryons` with `personImageId` / `garmentImageId` / `title` /
`consent: true` and a required `Idempotency-Key` (8–128 chars).

Static demo (mock-first, zero credits):
https://pandichang.github.io/rewear-hackthefashion/ (GitHub Pages,
read back HTTP 200 on 2026-12-29; re-verify before recording/submitting).
The live try-on API is not deployed there — demo mode only.

Deadline: extended to 2027-01-22 07:45 CST (organiser written
confirmation pending). Prize pool still conflicts: the Devpost listing
shows $5,000.00 USD while the official rules list
$5,000.00 / $3,000.00 / $2,000.00 USD ($10,000.00 USD total) and say the
rules prevail on conflict — plan against the smaller pool until the
organiser confirms.

## License

MIT License — see [LICENSE](LICENSE).
