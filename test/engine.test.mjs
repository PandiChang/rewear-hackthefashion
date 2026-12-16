import assert from 'node:assert';
import { SEED_WARDROBE, buildOutfits, costPerWear, idleItems, CreditGuard, scoreOutfit } from '../lib/outfit-engine.js';
const outfits = buildOutfits(SEED_WARDROBE, {season:'autumn', occasion:'work'});
assert.ok(outfits.length>=3, 'at least 3 outfits');
assert.ok(outfits[0].score>=outfits[1].score, 'sorted by score');
for(const o of outfits){
  const slots=o.items.map(id=>SEED_WARDROBE.find(i=>i.id===id).slot);
  assert.ok(!(slots.includes('dress')&&slots.includes('bottom')), 'no dress+bottom');
  assert.ok(slots.filter(s=>s==='top'||s==='dress').length===1, 'one hero piece');
}
assert.equal(costPerWear({price:100,wears:4}),25);
assert.equal(costPerWear({price:35,wears:0}),35);
assert.ok(idleItems(SEED_WARDROBE).length>=4, 'idle rescue candidates exist');
const g=new CreditGuard({budget:100,mock:true});
assert.deepEqual(g.plan('p1','top-white-tee'),{action:'mock',credits:0});
g.record('p1','top-white-tee','mock://result');
assert.equal(g.plan('p1','top-white-tee').action,'cache');
const live=new CreditGuard({budget:1,mock:false});
assert.equal(live.plan('p','g').action,'live'); live.record('p','g','u');
assert.equal(live.plan('p','g2').action,'blocked-budget');
// regression: off-season penalised, accessory reachable, record idempotent, empty-safe
assert.ok(scoreOutfitCheck(), 'season penalty');
function scoreOutfitCheck(){ const skirt=SEED_WARDROBE.find(i=>i.id==='bottom-cream-skirt'); return scoreOutfit([skirt],{season:'winter'}) < scoreOutfit([skirt],{season:'summer'}); }
assert.ok(buildOutfits(SEED_WARDROBE,{season:'autumn',occasion:'work'},100).some(o=>o.items.includes('acc-silk-scarf')),'accessory in combos');
assert.deepEqual(buildOutfits([],{},6),[]); assert.deepEqual(buildOutfits(SEED_WARDROBE,{},0),[]);
const g2=new CreditGuard({budget:5,mock:false}); g2.record('p','g','u'); g2.record('p','g','u2'); assert.equal(g2.spent,1,'record idempotent');
// B-batch regressions: diversity, explosion prune, malformed, reserve, mock/live cache split
const top6=buildOutfits(SEED_WARDROBE,{season:'autumn',occasion:'work'},6);
assert.ok(new Set(top6.map(o=>o.items[0])).size>=3,'top outfits use >=3 hero pieces, not near-duplicates');
const big=Array.from({length:200},(_,i)=>({id:'i'+i,slot:['top','bottom','layer','shoes','accessory'][i%5],color:'white',seasons:['autumn'],occasions:['work'],price:10,wears:1,lastWornDays:100}));
const t0=Date.now(); assert.equal(buildOutfits(big,{season:'autumn',occasion:'work'},6).length,6); assert.ok(Date.now()-t0<2000,'200-piece wardrobe does not freeze');
assert.deepEqual(buildOutfits([null,{id:1},{}],{},6),[]); assert.equal(costPerWear({price:-5,wears:0}),0); assert.deepEqual(idleItems(null),[]);
const g3=new CreditGuard({budget:1,mock:false}); assert.equal(g3.reserve('p','a').action,'live'); assert.equal(g3.reserve('p','b').action,'blocked-budget','reserved credit blocks parallel overspend'); g3.release(); assert.equal(g3.plan('p','b').action,'live');
const gm=new CreditGuard({budget:5,mock:true}); gm.record('p','g','mock://x'); gm.mock=false; assert.equal(gm.plan('p','g').action,'live','mock cache not served as live');
// 2026-12-16 30-pass regressions: credit safety, design-gap features, robustness
import { countCombinations, markWorn, wardrobeInsights } from '../lib/outfit-engine.js';
assert.equal(buildOutfits(SEED_WARDROBE,{},2.5).length,2,'fractional limit floors, never exceeds');
assert.ok(buildOutfits(SEED_WARDROBE,{},100000).length<=24,'huge limit capped');
assert.equal(scoreOutfit(null,{}),0); assert.ok(Number.isFinite(scoreOutfit([{id:'x'}],{season:'autumn'})),'malformed piece cannot crash scoring');
assert.equal(scoreOutfit([SEED_WARDROBE[0]],{season:'autum'}),scoreOutfit([SEED_WARDROBE[0]],{}),'unknown season ignored, not silent penalty');
assert.equal(countCombinations(SEED_WARDROBE),120,'(3 tops*3 bottoms+1 dress)*3 layer opts*2 shoes*2 acc opts');
assert.equal(countCombinations([...SEED_WARDROBE,SEED_WARDROBE[0]]),120,'duplicate id not double-counted');
const locked=buildOutfits(SEED_WARDROBE,{season:'autumn',occasion:'work',lockedIds:['acc-silk-scarf']},6);
assert.ok(locked.length&&locked.every(o=>o.items.includes('acc-silk-scarf')),'locked piece in every outfit');
assert.deepEqual(buildOutfits(SEED_WARDROBE,{lockedIds:['dress-red-slip','bottom-jeans']},6),[],'dress+bottom lock conflict is explicit empty');
assert.deepEqual(buildOutfits(SEED_WARDROBE,{lockedIds:['nope']},6),[],'unknown lock is explicit empty');
assert.ok(buildOutfits(SEED_WARDROBE,{excludedIds:['top-stripe-shirt']},24).every(o=>!o.items.includes('top-stripe-shirt')),'excluded piece never appears');
const cold=buildOutfits(SEED_WARDROBE,{season:'winter',occasion:'work',tempC:2},6);
assert.ok(cold[0].items.some(id=>id.startsWith('layer-')),'cold band puts a layer on top outfit');
const mk=(id,slot,color,idle)=>({id,slot,color,seasons:['autumn'],occasions:['work'],price:10,wears:1,lastWornDays:idle});
const colourWardrobe=[...Array.from({length:9},(_,i)=>mk('red'+i,'top','red',200)),mk('white-top','top','white',10),mk('red-bottom','bottom','red',200),mk('blk-shoes','shoes','black',10)];
assert.ok(buildOutfits(colourWardrobe,{season:'autumn',occasion:'work'},24).some(o=>o.items[0]==='white-top'),'colour-diverse prune keeps the neutral top');
const worn=markWorn(SEED_WARDROBE,['acc-silk-scarf']);
assert.equal(worn.find(i=>i.id==='acc-silk-scarf').wears,1); assert.equal(SEED_WARDROBE.find(i=>i.id==='acc-silk-scarf').wears,0,'markWorn immutable');
const ins=wardrobeInsights(SEED_WARDROBE);
assert.equal(ins.total,12); assert.equal(ins.combinationCount,120); assert.ok(ins.idle.includes('acc-silk-scarf'));
assert.ok(ins.breakEven.every(x=>x.wearsNeeded>0)); assert.equal(wardrobeInsights([]).highestCostPerWear,null);
// CreditGuard: record must not settle another call's reservation (overspend)
const g4=new CreditGuard({budget:2,mock:false}); g4.reserve('p','a'); g4.record('p','b','u');
assert.equal(g4.reserved,1,'record(b) leaves reservation(a) intact'); assert.equal(g4.plan('p','c').action,'blocked-budget','no third live call on budget 2');
// Judge reserve: dev phase cannot touch last 40 of 100; judge phase can
const g5=new CreditGuard({budget:100,mock:false,judgeReserve:40,spent:60});
assert.equal(g5.plan('p','x').action,'blocked-judge-reserve'); g5.judgePhase=true; assert.equal(g5.plan('p','x').action,'live');
// Idempotent reserve retry: same key, single reservation
const g6=new CreditGuard({budget:5,mock:false}); const r1=g6.reserve('p','g',1000), r2=g6.reserve('p','g',2000);
assert.equal(r1.idempotencyKey,r2.idempotencyKey); assert.equal(g6.reserved,1); assert.ok(r1.idempotencyKey.length>=8&&r1.idempotencyKey.length<=128);
// Cache expiry: 24h resultUrl not served dead; self-stored copy never expires
const g7=new CreditGuard({budget:5,mock:false}); g7.record('p','g','https://x/r.jpg',{now:0});
assert.equal(g7.plan('p','g',3600e3).action,'cache'); assert.equal(g7.plan('p','g',25*3600e3).action,'live','expired cache is a miss');
const g8=new CreditGuard({budget:5,mock:false}); g8.record('p','g','/stored/r.jpg',{now:0,selfStored:true});
assert.equal(g8.plan('p','g',365*24*3600e3).action,'cache','self-stored result survives judging week');
assert.deepEqual(idleItems([{id:'a',lastWornDays:'200'}]),[],'string days not coerced into idle list');
import { CREDIT_BUDGET } from '../lib/outfit-engine.js';
assert.equal(CREDIT_BUDGET.smoke+CREDIT_BUDGET.chainTest+CREDIT_BUDGET.seedLooks+CREDIT_BUDGET.video+CREDIT_BUDGET.judgeReserve+CREDIT_BUDGET.buffer,CREDIT_BUDGET.total,'budget table sums to 100');
// D3 regressions: Infinity price must not yield Infinity wearsNeeded.
assert.deepEqual(wardrobeInsights([{id:'x',slot:'top',seasons:[],occasions:[],lastWornDays:1,price:Infinity,wears:0}]).breakEven,[]);
assert.deepEqual(wardrobeInsights(SEED_WARDROBE,{targetCpw:NaN}).breakEven,[]);
// 2026-12-16 late regressions: garbage opts/clock/ids must not throw or re-spend.
assert.equal(wardrobeInsights(SEED_WARDROBE,null).total,12,'null opts safe');
const g9=new CreditGuard({budget:5,mock:false}); g9.record('p','g','u',{ttlMs:NaN});
assert.equal(g9.plan('p','g',NaN).action,'cache','NaN ttl/clock keeps cache, no re-spend');
assert.equal(new CreditGuard({budget:5,mock:false}).reserve(Symbol('x'),'g').action,'live','Symbol id safe');
assert.equal(new CreditGuard(null).remaining(),100,'null ctor opts safe');
const g10=new CreditGuard({budget:5,mock:false}); g10.record('p','g','u',null);
assert.equal(g10.plan('p','g').action,'cache','null record opts safe');
assert.deepEqual(buildOutfits(SEED_WARDROBE,{},Symbol('x')),[],'Symbol limit safe');
assert.ok(new CreditGuard({budget:5,mock:false}).reserve('p','g',1e308).idempotencyKey.length<=128,'huge clock key within cap');
console.log('OK outfits=',JSON.stringify(outfits.slice(0,3)));
