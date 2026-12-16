// Rewear outfit engine — pure functions, no API calls, no credits consumed.
// Capsule wardrobe: recombine what you already own; try-on is one step later.
// Prices are USD. Seed data is illustrative; real items come from the user.
export const SEED_WARDROBE = [
  { id:'top-white-tee', name:'White tee', slot:'top', color:'white', seasons:['spring','summer','autumn'], occasions:['casual','work'], price:25, wears:18, lastWornDays:3 },
  { id:'top-black-knit', name:'Black knit', slot:'top', color:'black', seasons:['autumn','winter'], occasions:['work','evening'], price:60, wears:4, lastWornDays:64 },
  { id:'top-stripe-shirt', name:'Striped shirt', slot:'top', color:'blue', seasons:['spring','autumn'], occasions:['work','casual'], price:45, wears:2, lastWornDays:121 },
  { id:'bottom-jeans', name:'Straight jeans', slot:'bottom', color:'blue', seasons:['spring','summer','autumn','winter'], occasions:['casual','work'], price:70, wears:32, lastWornDays:2 },
  { id:'bottom-black-trousers', name:'Black trousers', slot:'bottom', color:'black', seasons:['spring','autumn','winter'], occasions:['work','evening'], price:80, wears:6, lastWornDays:41 },
  { id:'bottom-cream-skirt', name:'Cream skirt', slot:'bottom', color:'cream', seasons:['spring','summer'], occasions:['casual','evening'], price:55, wears:1, lastWornDays:180 },
  { id:'layer-denim-jacket', name:'Denim jacket', slot:'layer', color:'blue', seasons:['spring','autumn'], occasions:['casual'], price:90, wears:9, lastWornDays:20 },
  { id:'layer-camel-coat', name:'Camel coat', slot:'layer', color:'camel', seasons:['autumn','winter'], occasions:['work','evening','casual'], price:160, wears:3, lastWornDays:95 },
  { id:'shoes-white-sneakers', name:'White sneakers', slot:'shoes', color:'white', seasons:['spring','summer','autumn'], occasions:['casual','work'], price:85, wears:40, lastWornDays:1 },
  { id:'shoes-black-loafers', name:'Black loafers', slot:'shoes', color:'black', seasons:['spring','autumn','winter'], occasions:['work','evening'], price:110, wears:5, lastWornDays:58 },
  { id:'dress-red-slip', name:'Red slip dress', slot:'dress', color:'red', seasons:['summer','spring'], occasions:['evening'], price:75, wears:1, lastWornDays:210 },
  { id:'acc-silk-scarf', name:'Silk scarf', slot:'accessory', color:'red', seasons:['spring','autumn','winter'], occasions:['work','evening','casual'], price:35, wears:0, lastWornDays:365 },
];
const NEUTRAL = new Set(['white','black','cream','camel','blue']);
const SEASONS = new Set(['spring','summer','autumn','winter']);
const OCCASIONS = new Set(['casual','work','evening']);
const SLOTS = new Set(['top','bottom','layer','shoes','dress','accessory']);
const validItem = i => i && typeof i.id === 'string' && i.id && SLOTS.has(i.slot)
  && Array.isArray(i.seasons) && Array.isArray(i.occasions) && Number.isFinite(i.lastWornDays);
// Imported/duplicated wardrobes must not double-count combos: first id wins.
function cleanItems(items){
  if(!Array.isArray(items)) return [];
  const seen = new Set(), out = [];
  for(const i of items){ if(validItem(i) && !seen.has(i.id)){ seen.add(i.id); out.push(i); } }
  return out;
}
export function costPerWear(item){
  const price = Number.isFinite(item?.price) && item.price > 0 ? item.price : 0;
  const wears = Number.isFinite(item?.wears) && item.wears > 0 ? item.wears : 0;
  return wears > 0 ? +(price / wears).toFixed(2) : price; // unworn: full price still at stake
}
export function idleItems(items, days = 90){
  if(!Array.isArray(items) || !Number.isFinite(days)) return [];
  return items.filter(i => i && Number.isFinite(i.lastWornDays) && i.lastWornDays >= days)
    .sort((a, b) => b.lastWornDays - a.lastWornDays);
}
function colorScore(items){
  const colors = [...new Set(items.map(i => i.color).filter(c => typeof c === 'string' && c))];
  const accents = colors.filter(c => !NEUTRAL.has(c));
  if(accents.length === 0) return 10;            // all-neutral capsule base
  if(accents.length === 1) return 12;            // one accent pops
  return Math.max(0, 12 - (accents.length - 1) * 6); // clashing accents penalised
}
function itemPart(i, season, occasion){
  let s = 0;
  if(season) s += (Array.isArray(i.seasons) && i.seasons.includes(season)) ? 4 : -8;
  if(occasion) s += (Array.isArray(i.occasions) && i.occasions.includes(occasion)) ? 4 : -6;
  if(Number.isFinite(i.lastWornDays)){
    if(i.lastWornDays >= 90) s += 6;        // rescue idle pieces
    else if(i.lastWornDays <= 3) s -= 3;    // avoid yesterday's repeat
  }
  return s;
}
function tempPart(list, opts){
  // Temperature band (DESIGN builder): cold needs a layer, heat forbids one.
  if(!Number.isFinite(opts?.tempC) || list.length <= 1) return 0;
  const hasLayer = list.some(i => i.slot === 'layer');
  if(opts.tempC <= 10) return hasLayer ? 6 : -10;
  if(opts.tempC >= 28 && hasLayer) return -10;
  return 0;
}
export function scoreOutfit(items, opts = {}){
  if(!Array.isArray(items)) return 0;
  const list = items.filter(i => i && typeof i === 'object');
  // Unknown filter values (UI typo / stale import) are ignored, never a
  // silent penalty on every piece.
  const season = SEASONS.has(opts?.season) ? opts.season : null;
  const occasion = OCCASIONS.has(opts?.occasion) ? opts.occasion : null;
  return colorScore(list) + list.reduce((n, i) => n + itemPart(i, season, occasion), 0) + tempPart(list, opts);
}
// Exact combination count for the "12 pieces -> N outfits" claim, computed
// combinatorially (no enumeration). Dress stands alone; layer/accessory
// optional; shoes optional only when the wardrobe has none.
export function countCombinations(items){
  const by = {};
  for(const i of cleanItems(items)) by[i.slot] = (by[i.slot] || 0) + 1;
  const heroes = (by.top || 0) * (by.bottom || 0) + (by.dress || 0);
  return heroes * ((by.layer || 0) + 1) * ((by.shoes || 0) || 1) * ((by.accessory || 0) + 1);
}
export function buildOutfits(items, opts = {}, limit = 6){
  const cap = Number.isFinite(limit) ? Math.min(24, Math.floor(limit)) : 0; // fractional/huge/Symbol limits must not explode or throw
  if(cap <= 0) return [];
  const lockedIds = Array.isArray(opts?.lockedIds) ? [...new Set(opts.lockedIds)] : [];
  const excluded = new Set(Array.isArray(opts?.excludedIds) ? opts.excludedIds : []);
  const wardrobe = cleanItems(items).filter(i => !excluded.has(i.id));
  const locked = lockedIds.map(id => wardrobe.find(i => i.id === id));
  if(locked.some(i => !i)) return [];                       // locked piece gone: say so, don't improvise
  if(new Set(locked.map(i => i.slot)).size !== locked.length) return []; // two pieces, one slot
  if(locked.some(i => i.slot === 'dress') && locked.some(i => i.slot === 'bottom')) return [];
  const bySlot = {};
  for(const i of wardrobe) (bySlot[i.slot] ??= []).push(i);
  // Prune each slot to 6: full cross-product of a 200-piece wardrobe is
  // ~10^8 combos. Colour-diverse prune: best piece per colour first, so a
  // neutral that would pair well is not crowded out by idle red pieces.
  // Locked pieces always survive pruning.
  for(const k of Object.keys(bySlot)){
    const sorted = bySlot[k].sort((a, b) => scoreOutfit([b], opts) - scoreOutfit([a], opts));
    const picked = [], colours = new Set();
    for(const i of sorted) if(!colours.has(i.color)){ colours.add(i.color); picked.push(i); }
    for(const i of sorted) if(picked.length < 6 && !picked.includes(i)) picked.push(i);
    bySlot[k] = picked.slice(0, 6);
    for(const l of locked) if(l.slot === k && !bySlot[k].includes(l)) bySlot[k][bySlot[k].length - 1] = l;
  }
  const tops = [...(bySlot.top || []), ...(bySlot.dress || [])];
  const bottoms = [...(bySlot.bottom || []), null];
  const layers = [...(bySlot.layer || []), null];
  const shoes = bySlot.shoes?.length ? bySlot.shoes : [null];
  const accessories = [...(bySlot.accessory || []), null];
  // Precompute per-piece score parts: scoring ~12k pruned combos from
  // scratch (Set allocations per combo) froze a 200-piece wardrobe >2s.
  const season = SEASONS.has(opts?.season) ? opts.season : null;
  const occasion = OCCASIONS.has(opts?.occasion) ? opts.occasion : null;
  const part = new Map(wardrobe.map(i => [i.id, itemPart(i, season, occasion)]));
  const out = [];
  for(const t of tops) for(const b of bottoms){
    if(t.slot === 'dress' && b) continue;          // dress stands alone
    if(t.slot === 'top' && !b) continue;           // top needs a bottom
    for(const l of layers) for(const sh of shoes) for(const acc of accessories){
      const combo = [t, b, l, sh, acc].filter(Boolean);
      const ids = combo.map(i => i.id);
      if(lockedIds.some(id => !ids.includes(id))) continue;
      out.push({ items: ids,
                 score: colorScore(combo) + ids.reduce((n, id) => n + part.get(id), 0) + tempPart(combo, opts),
                 idleRescued: combo.filter(i => i.lastWornDays >= 90).map(i => i.id) });
    }
  }
  out.sort((a, b) => b.score - a.score);
  out.length = Math.min(out.length, 400); // diversity pool: beyond top-400 raw score, penalties cannot promote
  // Diversity pass: raw top-N is near-duplicates (same top/coat/scarf).
  // Greedily pick with a penalty per already-shown piece.
  const picked = [], shown = new Map(), used = new Set();
  while(picked.length < Math.min(cap, out.length)){
    let best = null, bestAdj = -Infinity;
    for(const o of out){ if(used.has(o)) continue;
      const adj = o.score - 4 * o.items.reduce((n, id) => n + (shown.get(id) || 0), 0);
      if(adj > bestAdj){ bestAdj = adj; best = o; } }
    used.add(best); picked.push(best);
    for(const id of best.items) shown.set(id, (shown.get(id) || 0) + 1);
  }
  return picked;
}
// "Wore it today": immutable update so UI state and insights stay in sync.
export function markWorn(items, ids){
  const set = new Set(Array.isArray(ids) ? ids : []);
  return (Array.isArray(items) ? items : []).map(i => i && set.has(i.id)
    ? { ...i, wears: (Number.isFinite(i.wears) && i.wears > 0 ? i.wears : 0) + 1, lastWornDays: 0 }
    : i);
}
// Wardrobe check-up from the user's own data only — no invented eco math.
export function wardrobeInsights(items, opts = {}){
  const { idleDays = 90, targetCpw = 2 } = (opts && typeof opts === 'object') ? opts : {};
  const list = cleanItems(items);
  const byCpw = [...list].sort((a, b) => costPerWear(b) - costPerWear(a));
  return {
    total: list.length,
    combinationCount: countCombinations(list),
    totalValueUsd: +list.reduce((n, i) => n + (Number.isFinite(i.price) && i.price > 0 ? i.price : 0), 0).toFixed(2),
    idle: idleItems(list, idleDays).map(i => i.id),
    highestCostPerWear: byCpw.length ? { id: byCpw[0].id, usd: costPerWear(byCpw[0]) } : null,
    // Wears still needed to reach target cost-per-wear (default $2 USD).
    breakEven: list.filter(i => Number.isFinite(i.price) && i.price > 0 && Number.isFinite(targetCpw) && targetCpw > 0)
      .map(i => ({ id: i.id, wearsNeeded: Math.max(0, Math.ceil(i.price / targetCpw) - (i.wears > 0 ? i.wears : 0)) }))
      .filter(x => x.wearsNeeded > 0).sort((a, b) => a.wearsNeeded - b.wearsNeeded),
  };
}
// DESIGN §6 budget, encoded so wiring cannot drift from the table:
// construct the guard as new CreditGuard({budget:100, judgeReserve:40}).
export const CREDIT_BUDGET = { total: 100, smoke: 3, chainTest: 3, seedLooks: 24, video: 10, judgeReserve: 40, buffer: 20 };
// Credit guard: mock-first. Live try-on only after explicit confirm + budget
// check. Encodes DESIGN §6: judgeReserve credits (40 of 100) stay untouched
// until judgePhase, so dev/demo work can never burn the judging allowance.
export class CreditGuard{
  constructor(opts = {}){
    const { budget = 100, mock = true, judgeReserve = 0, judgePhase = false, spent = 0 } =
      (opts && typeof opts === 'object') ? opts : {};
    this.budget = Number.isFinite(budget) && budget > 0 ? Math.floor(budget) : 0;
    this.judgeReserve = Math.min(this.budget, Math.max(0, Math.floor(judgeReserve) || 0));
    this.judgePhase = !!judgePhase;
    // Restore spent from the persisted ledger: a page reload must not reset
    // the count and reopen the whole budget.
    this.spent = Math.min(this.budget, Math.max(0, Math.floor(spent) || 0));
    this.mock = mock;
    this.cache = new Map();       // key -> {url, expiresAt, selfStored}
    this.reservations = new Map(); // key -> idempotencyKey (in-flight live calls)
  }
  get reserved(){ return this.reservations.size; }
  key(personId, garmentId){ return (this.mock ? 'mock' : 'live') + '\u0000' + String(personId) + '\u0000' + String(garmentId); } // String(): Symbol ids must not throw // mock result must never pose as live
  remaining(){ return this.budget - this.spent - this.reserved; }
  plan(personId, garmentId, now = Date.now()){
    if(!Number.isFinite(now) || Math.abs(now) > 8.64e15) now = Date.now(); // NaN/huge clock must not turn a cache hit into a re-spend or blow the 128-char key cap
    const hit = this.cache.get(this.key(personId, garmentId));
    // resultUrl dies after 24h: an expired, non-self-stored cache entry is a
    // miss, never a dead image served as a result.
    if(hit && (hit.selfStored || now < hit.expiresAt)) return { action: 'cache', credits: 0 };
    if(this.mock) return { action: 'mock', credits: 0 };
    if(this.remaining() <= 0) return { action: 'blocked-budget', credits: 0 };
    if(!this.judgePhase && this.remaining() <= this.judgeReserve)
      return { action: 'blocked-judge-reserve', credits: 0, remaining: this.remaining() };
    return { action: 'live', credits: 1, remaining: this.remaining() };
  }
  reserve(personId, garmentId, now = Date.now()){
    if(!Number.isFinite(now) || Math.abs(now) > 8.64e15) now = Date.now();
    const k = this.key(personId, garmentId);
    // Retry of the same in-flight call reuses its Idempotency-Key and does
    // not reserve (or charge) twice — mirrors the official API contract.
    if(this.reservations.has(k)) return { action: 'live', credits: 1, remaining: this.remaining(), idempotencyKey: this.reservations.get(k) };
    const p = this.plan(personId, garmentId, now);
    if(p.action !== 'live') return p;
    // Hash the full pair: truncating long ids could collide two garments
    // into one key and make the API return the wrong original result.
    // Two independent FNV seeds (~64-bit): a single 32-bit hash collides
    // often enough across a judging week to return a wrong cached result.
    let h1 = 0x811c9dc5, h2 = 0x01000193; const raw = String(personId) + '\u0000' + String(garmentId) + '\u0000' + now;
    for(let i = 0; i < raw.length; i++){ const c = raw.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0; h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0; }
    const idempotencyKey = 'rewear-' + h1.toString(36) + h2.toString(36) + '-' + now.toString(36); // 8-128 chars
    this.reservations.set(k, idempotencyKey);
    return { ...p, remaining: this.remaining(), idempotencyKey };
  }
  record(personId, garmentId, resultUrl, opts = {}){
    let { now = Date.now(), ttlMs = 24 * 3600e3, selfStored = false } =
      (opts && typeof opts === 'object') ? opts : {};
    if(!Number.isFinite(now) || Math.abs(now) > 8.64e15) now = Date.now();
    if(!Number.isFinite(ttlMs) || ttlMs < 0) ttlMs = 24 * 3600e3; // NaN ttl would lose the cache and re-spend
    const k = this.key(personId, garmentId);
    if(this.cache.has(k) && (this.cache.get(k).selfStored || now < this.cache.get(k).expiresAt)) return; // idempotent
    this.cache.set(k, { url: resultUrl, expiresAt: now + ttlMs, selfStored: !!selfStored });
    if(!this.mock){
      this.reservations.delete(k); // only this call's reservation is settled,
      this.spent = Math.min(this.budget, this.spent + 1); // never another's
    }
  }
  release(personId, garmentId){ // failed try-on: credit auto-refunded upstream
    if(personId === undefined){ const first = this.reservations.keys().next(); if(!first.done) this.reservations.delete(first.value); return; }
    this.reservations.delete(this.key(personId, garmentId));
  }
}
