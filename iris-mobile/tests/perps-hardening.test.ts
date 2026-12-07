import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { demoPerps, demoHistory, parsePerps, parseHistory, scenario, proximity } from '../src/core/perps';
const NOW = Date.parse('2026-12-01T23:00:00Z');

test('scenario boundaries, positive precision and short crossings remain mechanical', () => {
 const r=demoPerps(NOW);
 assert.equal(scenario(r, -50, NOW)?.priceUsd,'75');
 assert.equal(scenario(r, 50, NOW)?.pnlChangeUsd,'750');
 r.positions[0].side='short'; r.positions[0].liquidationPriceUsd='160';
 assert.equal(scenario(r,10,NOW)?.crossesEstimate,true);
 r.positions[0].sizeSol='1.000000000000001';
 assert.equal(scenario(r, 1, NOW)?.pnlChangeUsd,'-1.5');
});
test('positive fields cannot be zero/sentinel; exact signed PnL survives',()=>{
 const raw=demoPerps(NOW); raw.positions[0].pnlUsd='-0.123456789012345678901234';
 assert.equal(parsePerps(raw,NOW)?.positions[0].pnlUsd, raw.positions[0].pnlUsd);
 for(const field of ['sizeSol','sizeUsd','entryPriceUsd','liquidationPriceUsd']) {
   const x=demoPerps(NOW); (x.positions[0] as unknown as Record<string,unknown>)[field]='-1';
   assert.equal(parsePerps(x,NOW),null);
 }
});
test('live foreground status requires account and mark timestamps, never demo',()=>{
 const r=demoPerps(NOW); r.mode='live'; r.positions[0].liquidationPriceUsd='145';
 assert.match(proximity(r,NOW)!,/Foreground snapshot only/);
 r.sourceAt=null; assert.equal(proximity(r,NOW),null);
});
const liveAt=(side:'long'|'short',liq:string)=>{const r=demoPerps(NOW); r.mode='live'; r.positions[0].side=side; r.positions[0].liquidationPriceUsd=liq; return r;};
test('an estimate already past mark is labelled crossed/inconsistent, never "Within 0.00%" (long and short)',()=>{
 for(const r of [liveAt('long','155'),liveAt('short','145')]) {
  const msg=proximity(r,NOW);
  assert.ok(msg,`${r.positions[0].side} crossed estimate must be stated explicitly`);
  assert.doesNotMatch(msg!,/Within/);
  assert.match(msg!,/already past/);
  assert.match(msg!,/Foreground snapshot only/);
 }
 assert.match(proximity(liveAt('long','150'),NOW)!,/^Within 0\.00%/,'exact touch is still a genuine 0% gap');
 assert.match(proximity(liveAt('short','155'),NOW)!,/^Within 3\.33%/);
 assert.equal(proximity(liveAt('long','123'),NOW),null,'far estimate is quiet');
});
test('unsupportedReason accepts exactly the desk enum or null and rejects anything else',()=>{
 for(const reason of ['unsupported_market','multiple_positions','open_orders','missing_size']) {
  const r=demoPerps(NOW); r.positions[0].supported=false; r.positions[0].unsupportedReason=reason;
  assert.equal(parsePerps(r,NOW)?.positions[0].unsupportedReason,reason);
 }
 for(const reason of ['UNSUPPORTED_MARKET','unknown_reason','','missing_size ','open-orders',1]) {
  const r=demoPerps(NOW); r.positions[0].supported=false; (r.positions[0] as unknown as Record<string,unknown>).unsupportedReason=reason;
  assert.equal(parsePerps(r,NOW),null,`reject ${JSON.stringify(reason)}`);
 }
});
test('positive timestamp gate: banner only for live with fresh account, mark and observation; never demo or notifications',()=>{
 assert.ok(proximity(liveAt('long','145'),NOW));
 for(const edit of [
  (r:any)=>r.sourceAt=null,
  (r:any)=>r.sourceAt=new Date(NOW-120_001).toISOString(),
  (r:any)=>r.mark.observedAt=null,
  (r:any)=>r.mark.observedAt=new Date(NOW-120_001).toISOString(),
  (r:any)=>r.observedAt=new Date(NOW-120_001).toISOString(),
  (r:any)=>r.mode='demo',
 ]) { const r=liveAt('long','145'); edit(r); assert.equal(proximity(r,NOW),null); }
 const crossedDemo=liveAt('long','155'); crossedDemo.mode='demo'; assert.equal(proximity(crossedDemo,NOW),null);
 for(const f of ['../App.tsx','../src/notify.ts']) assert.doesNotMatch(readFileSync(new URL(f,import.meta.url),'utf8'),/proximity|core\/perps/,`${f} must not turn perps status into notifications`);
});
test('perps integration remains memory-only, deliberately read, guarded against stale completions',()=>{
 const src=readFileSync(new URL('../src/PerpsPanel.tsx',import.meta.url),'utf8');
 assert.doesNotMatch(src,/AsyncStorage|saveState|notifyEvent|setInterval/);
 assert.match(src,/generation !== epoch.current/);
 assert.match(src,/<WalletDiscoveryPanel/);
 assert.match(src,/sampleRef.current/);
 assert.doesNotMatch(src,/offerConsent\(|readPosition\(/);
 const api=readFileSync(new URL('../src/api.ts',import.meta.url),'utf8');
 assert.match(api,/"\/v1\/perp\/consent"/);
 assert.match(api,/"\/v1\/history"/);
 assert.doesNotMatch(api,/flashapi\.trade|coingecko\.com/,'third party credentials and calls belong on desk');
});

// SYNTHETIC long-fraction fixtures. Expected values were computed independently
// with exact decimal arithmetic (Python decimal, prec 200, ROUND_HALF_UP at 8 dp),
// not by this module; a fixed-point path that mis-scales digits past 24 fails them.
const timed=(mark:string,size:string,side:'long'|'short',liq:string|null)=>{const r=demoPerps(NOW); r.mark.priceUsd=mark; r.positions[0].sizeSol=size; r.positions[0].side=side; r.positions[0].liquidationPriceUsd=liq; return r;};
test('exact long scenario with a 30-digit size and 30-digit estimate boundaries',()=>{
 const size='12.345678901234567890123456789012';
 assert.deepEqual(scenario(timed('150.5',size,'long','123'),-5,NOW),{priceUsd:'142.975',pnlChangeUsd:'-92.90123373',crossesEstimate:false});
 assert.equal(scenario(timed('150.5',size,'long','142.974999999999999999999999999999'),-5,NOW)?.crossesEstimate,false,'1e-30 below target is not crossed');
 assert.equal(scenario(timed('150.5',size,'long','142.975000000000000000000000000001'),-5,NOW)?.crossesEstimate,true,'1e-30 above target is crossed');
 assert.equal(scenario(timed('150.5',size,'long','142.975'),-5,NOW)?.crossesEstimate,true,'exact touch');
 assert.equal(scenario(timed('150.5',size,'long','123'),5,NOW)?.pnlChangeUsd,'92.90123373');
});
test('exact short scenario with a 30-digit mark and size',()=>{
 // 88.123456789012345678901234567891*1.0725=94.5124074062157407406...; -(3.14159...*6.38895061720339...)=-20.0714803231...
 const r=timed('88.123456789012345678901234567891','3.141592653589793238462643383279','short','94.51240741');
 assert.deepEqual(scenario(r,7.25,NOW),{priceUsd:'94.51240741',pnlChangeUsd:'-20.07148032',crossesEstimate:false});
 assert.equal(scenario(timed(r.mark.priceUsd!,r.positions[0].sizeSol!,'short','94.5124074062157407'),7.25,NOW)?.crossesEstimate,true);
});
test('display rounding uses all 30 accepted digits (no premature 24-digit rounding)',()=>{
 assert.equal(scenario(timed('100.000000004999999999999999999999','1','long',null),0,NOW)?.priceUsd,'100');
 assert.equal(scenario(timed('100.000000005','1','long',null),0,NOW)?.priceUsd,'100.00000001');
});
test('proximity compares long fractions exactly instead of through Number',()=>{
 const past=proximity(liveAt('long','150.000000000000000000000000001'),NOW);
 assert.match(past??'',/already past/,'long estimate 1e-27 above mark is crossed');
 assert.match(proximity(liveAt('short','149.999999999999999999999999999'),NOW)??'',/already past/);
 assert.equal(proximity(liveAt('short','157.500000000000000000000000000001'),NOW),null,'just beyond 5% is quiet');
 assert.match(proximity(liveAt('short','157.5'),NOW)!,/^Within 5\.00%/);
});
test('venue grammar: exact desk symbols/decimals accepted, malformed or over-bound rejected, history grammar unchanged',()=>{
 const set=(f:string,v:unknown)=>{const r=demoPerps(NOW); (r.positions[0] as unknown as Record<string,unknown>)[f]=v; return r;};
 for(const v of ['jitoSOL','a','AbCdEfGhIjKlMnOp']) assert.equal(parsePerps(set('symbol',v),NOW)?.positions[0].symbol,v);
 for(const v of ['','A'.repeat(17),'SOL-PERP','jito.SOL','SOL_X','SOL ',' SOL','SÖL',1]) assert.equal(parsePerps(set('symbol',v),NOW),null,`reject symbol ${JSON.stringify(v)}`);
 const ok30='1.'+'1'.repeat(30), int30='0'.repeat(29)+'1';
 for(const v of [ok30,int30,int30+'.'+'0'.repeat(29)+'1','999999999999999.'+'9'.repeat(30)]) assert.equal(parsePerps(set('sizeSol',v),NOW)?.positions[0].sizeSol,v);
 for(const v of ['1.'+'1'.repeat(31),'0'.repeat(30)+'1','1'+'0'.repeat(15),'0','0.'+'0'.repeat(30),'-1','+1','1e5','.5','5.',' 1','1 ','0x10','1,5','NaN','Infinity','',5]) assert.equal(parsePerps(set('sizeSol',v),NOW),null,`reject size ${JSON.stringify(v)}`);
 assert.equal(parsePerps(set('pnlUsd','-'+ok30),NOW)?.positions[0].pnlUsd,'-'+ok30);
 assert.equal(parsePerps(set('pnlUsd','0'),NOW)?.positions[0].pnlUsd,'0');
 for(const v of ['-1.'+'1'.repeat(31),'--1','-','-1'+'0'.repeat(15)]) assert.equal(parsePerps(set('pnlUsd',v),NOW),null,`reject pnl ${JSON.stringify(v)}`);
 const m=demoPerps(NOW); m.mark.priceUsd='150.'+'1'.repeat(30); assert.ok(parsePerps(m,NOW));
 m.mark.priceUsd='150.'+'1'.repeat(31); assert.equal(parsePerps(m,NOW),null);
 const h=demoHistory(NOW); h.days[0].startPriceUsd='154.'+'0'.repeat(25); assert.equal(parseHistory(h,NOW),null,'history decimals keep their own 24-digit grammar');
});
test('scenario on an unparsed report with a malformed or over-bound estimate fails closed (null), never throws or coerces',()=>{
 for(const liq of ['1e5','123.'+'1'.repeat(31),'-1','0','NaN']) assert.equal(scenario(timed('150','10','long',liq),-5,NOW),null,`liq ${liq}`);
 assert.equal(scenario(timed('150','10','long',null),-5,NOW)?.crossesEstimate,null);
});
