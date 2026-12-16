import { SEED_WARDROBE, buildOutfits, countCombinations, costPerWear, markWorn, wardrobeInsights, CreditGuard } from './lib/outfit-engine.js';
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let wardrobe = SEED_WARDROBE.map(i => ({...i}));
// Saved state is untrusted (stale schema / hand-edited): validate shape or
// one bad entry crashes every screen and CSS-injects via the colour swatch.
const okItem = i => i && typeof i.id === 'string' && i.id && typeof i.name === 'string'
  && ['top','bottom','layer','shoes','dress','accessory'].includes(i.slot)
  && Number.isFinite(i.price) && i.price >= 0 && Number.isFinite(i.wears) && i.wears >= 0
  && Number.isFinite(i.lastWornDays) && i.lastWornDays >= 0
  && Array.isArray(i.seasons) && Array.isArray(i.occasions);
const safeColor = c => /^[a-z]+$/i.test(c || '') || /^#[0-9a-f]{6}$/i.test(c || '') ? c : 'grey';
try { const saved = JSON.parse(localStorage.getItem('rewear-wardrobe') || 'null');
  if (Array.isArray(saved)) { const seen = new Set();
    const clean = saved.filter(okItem).filter(i => !seen.has(i.id) && seen.add(i.id))
      .map(i => ({...i, color: safeColor(i.color)}));
    if (clean.length) wardrobe = clean; } } catch {}
let lookbook = [];
try { const saved = JSON.parse(localStorage.getItem('rewear-lookbook') || '[]');
  if (Array.isArray(saved)) lookbook = saved.filter(l => l && Array.isArray(l.items)
    && l.items.length >= 1 && l.items.length <= 5
    && l.items.every(id => typeof id === 'string')
    && new Set(l.items).size === l.items.length).slice(-100); } catch {}
const guard = new CreditGuard({ budget: 100, judgeReserve: 40, mock: true });
const byId = id => wardrobe.find(i => i.id === id);
const SCREENS = ['wardrobe','builder','tryon','lookbook','insights'];
for (const s of SCREENS) {
  const b = document.createElement('button');
  b.textContent = s[0].toUpperCase() + s.slice(1); b.setAttribute('role','tab');
  b.onclick = () => show(s); b.id = 'tab-' + s; $('tabs').append(b);
}
function show(s){ for (const x of SCREENS){ $('screen-'+x).classList.toggle('active', x===s);
  $('tab-'+x).setAttribute('aria-selected', x===s); } }
function persist(){ try{ localStorage.setItem('rewear-wardrobe', JSON.stringify(wardrobe));
  localStorage.setItem('rewear-lookbook', JSON.stringify(lookbook)); }catch{} }
function renderWardrobe(){
  $('combo-line').textContent = `${wardrobe.length} pieces → ${countCombinations(wardrobe)} outfits from what you already own.`;
  $('wardrobe').innerHTML = wardrobe.map(i => `<article class="card">
    <div class="swatch" style="background:${safeColor(i.color)}"></div><strong>${esc(i.name)}</strong>
    <div class="muted">${esc(i.slot)} · $${i.price.toFixed(2)} USD · worn ${i.wears}×</div>
    <div>Cost per wear $${costPerWear(i).toFixed(2)} USD</div>
    ${i.lastWornDays >= 90 ? '<span class="badge">Idle — rescue it</span>' : ''}</article>`).join('');
}
let currentOutfits = [];
function renderOutfits(){
  const tempRaw = $('temp').value.trim(); // blank temp is 'unknown', not 0C cold
  const tempNum = Number(tempRaw);
  const opts = { season: $('season').value, occasion: $('occasion').value,
    tempC: tempRaw === '' || !Number.isFinite(tempNum) ? undefined : Math.max(-10, Math.min(40, tempNum)) };
  currentOutfits = buildOutfits(wardrobe, opts, 6);
  $('outfits').innerHTML = currentOutfits.length ? currentOutfits.map((o, n) => `<article class="card outfit">
    <strong>Look ${n+1}</strong> <span class="badge">score ${o.score}</span>
    <div>${o.items.map(id => esc(byId(id)?.name || id)).join(' + ')}</div>
    ${o.idleRescued.length ? `<div class="muted">Rescues idle: ${o.idleRescued.map(id => esc(byId(id)?.name || id)).join(', ')}</div>` : ''}
    <button data-save="${n}">Save to lookbook</button></article>`).join('')
    : '<p>No outfit fits those filters — try another season or occasion.</p>';
  document.querySelectorAll('[data-save]').forEach(b => b.onclick = () => {
    const items = currentOutfits[+b.dataset.save].items;
    if (lookbook.some(l => l.items.length === items.length && l.items.every(id => items.includes(id)))) { show('lookbook'); return; }
    lookbook.push({ items, savedAt: Date.now() });
    persist(); renderLookbook(); show('lookbook'); });
}
function renderLookbook(){
  $('lookbook').innerHTML = lookbook.length ? lookbook.map((l, n) => `<article class="card outfit">
    <div>${l.items.map(id => esc(byId(id)?.name || id)).join(' + ')}</div>
    <button data-wore="${n}" ${l.lastWornDate === new Date().toDateString() ? 'disabled' : ''}>${l.lastWornDate === new Date().toDateString() ? 'Worn today ✓' : 'Wore it today'}</button></article>`).join('')
    : '<p>No saved looks yet — build one in Outfit Builder.</p>';
  document.querySelectorAll('[data-wore]').forEach(b => b.onclick = () => {
    const look = lookbook[+b.dataset.wore], today = new Date().toDateString();
    if (look.lastWornDate === today) return; // repeat clicks must not inflate wears / CPW
    look.lastWornDate = today;
    wardrobe = markWorn(wardrobe, look.items);
    persist(); renderWardrobe(); renderLookbook(); renderInsights(); });
}
function renderInsights(){
  const ins = wardrobeInsights(wardrobe);
  const name = id => esc(byId(id)?.name || id);
  $('insights').innerHTML = `<p>${ins.total} pieces worth $${ins.totalValueUsd.toFixed(2)} USD → ${ins.combinationCount} outfits.</p>
  <p>Idle 90+ days: ${ins.idle.map(name).join(', ') || 'none'}.</p>
  <p>Highest cost per wear: ${ins.highestCostPerWear ? name(ins.highestCostPerWear.id) + ' at $' + ins.highestCostPerWear.usd.toFixed(2) + ' USD' : '—'}.</p>
  <p>Closest to $2.00 USD/wear break-even: ${ins.breakEven.slice(0,3).map(x => name(x.id) + ' (' + x.wearsNeeded + ' more wears)').join(', ') || 'all there'}.</p>`;
}
$('build').onclick = renderOutfits;
$('consent').onchange = e => { $('tryon').disabled = !e.target.checked; };
$('credit-line').textContent = `Demo mode on — 0 credits. Live budget 100, judge reserve 40 locked until judging; plan: ${guard.plan('demo-person','hero').action}.`;
$('tryon').onclick = () => {
  if (!$('consent').checked) { $('tryon-result').textContent = 'Please confirm consent first.'; return; } // gate in the handler too, not only the disabled button
  const hero = currentOutfits[0]?.items[0] || wardrobe[0]?.id || 'hero';
  $('tryon-result').innerHTML = `<article class="card"><strong>AI-generated try-on (demo preview)</strong>
  <div class="swatch" style="background:${safeColor(byId(hero)?.color)}"></div>
  <p>Hero piece: ${esc(byId(hero)?.name || hero)}. Live mode renders this on your photo via Clothsy; demo uses no credits.</p></article>`;
};
renderWardrobe(); renderOutfits(); renderLookbook(); renderInsights(); show('wardrobe');
