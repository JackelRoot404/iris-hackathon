// Cross-package regression tests: the real desk assembler, not a copied DTO.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assemblePerps, parseOwner } from '../../iris-desk/src/perps.ts';
import { historyFor } from '../../iris-desk/src/history.ts';
import { parsePerps, parseHistory, scenarioGate, scenario } from '../src/core/perps';
const NOW=Date.parse('2026-12-01T23:00:00Z');
const OWNER='11111111111111111111111111111111';
const market='22222222222222222222222222222222';
const dto={marketSymbol:'SOL',collateralSymbol:'USDC',sideUi:'Long',entryPriceUi:'145',sizeAmountUi:'10',sizeUsdUi:'1500',collateralUsdUi:'300',pnlWithFeeUsdUi:'50',liquidationPriceUi:'123',leverageUi:'5'};
const basket=(p: Record<string,unknown>,data:unknown='AQIDBA==',orders:Record<string,unknown>={})=>({owner:OWNER,basketPubkey:OWNER,basketData:data,positionMetrics:p,orderMetrics:orders});

test('documented base64 basketData string is accepted by the actual desk',()=>{
 const raw=basket({[market]:dto},'AQIDBA==');
 assert.equal(parseOwner(raw,OWNER).positions.length,1);
});
test('all backend unsupported reasons parse in the app rather than hiding positions',()=>{
 const cases = [
  {positions:{[market]:{...dto,collateralSymbol:'SOL'}},orders:{},reason:'unsupported_market'},
  {positions:{[market]:dto,[OWNER]:dto},orders:{},reason:'multiple_positions'},
  {positions:{[market]:dto},orders:{[OWNER]:{}},reason:'open_orders'},
  {positions:{[market]:{...dto,sizeAmountUi:null}},orders:{},reason:'missing_size'},
 ];
 for(const c of cases) {
  const report=assemblePerps(parseOwner(basket(c.positions,'AQIDBA==',c.orders),OWNER),{priceUsd:'150',observedAt:new Date(NOW).toISOString()},NOW);
  assert.equal(report.positions[0].unsupportedReason,c.reason);
  const app=parsePerps(report,NOW);
  assert.ok(app,`desk reason ${c.reason} must survive`);
  assert.equal(app.positions.length,Object.keys(c.positions).length);
  assert.ok(app.positions.every(p=>!p.supported&&p.unsupportedReason===c.reason));
  assert.ok(scenarioGate(app,NOW));
 }
});
test('real backend history cache/assembler output reaches strict mobile parser',async()=>{
 const m=new Map<string,string>();
 const store:any={get:async(k:string)=>m.get(k)??null,put:async(k:string,v:string)=>{m.set(k,v)},putIfAbsent:async(k:string,v:string)=>{if(!m.has(k))m.set(k,v);return m.get(k)!},putIfEquals:async(g:string,e:string,k:string,v:string)=>{if(m.get(g)!==e)return false;m.set(k,v);return true}};
 const day=86400_000,mid=Math.floor(NOW/day)*day;
 const report=await historyFor(store,{marketChart:async()=>({prices:[[mid-day*2,154],[mid-day,150],[mid,153],[NOW,152]]})},NOW);
 assert.ok(parseHistory(report,NOW));
});

// Desk→app venue-string compatibility. All values below are explicitly SYNTHETIC
// fixtures, not Flash receipts. sourceAt is injected only where a test needs the
// scenario path; the desk itself always emits sourceAt:null.
const MARK={priceUsd:'150.5',observedAt:new Date(NOW).toISOString()};
const viaDesk=(row:Record<string,unknown>,mark=MARK)=>assemblePerps(parseOwner(basket({[market]:{...dto,...row}}),OWNER),mark,NOW);
test('mixed-case alphanumeric venue symbols (<=16) pass desk→app unchanged and stay unsupported unless exactly SOL/USDC',()=>{
 for(const [marketSymbol,collateralSymbol] of [['jitoSOL','USDC'],['sol','USDC'],['Sol','USDC'],['SOL','usdc'],['SOL','Usdc'],['AbCdEfGhIjKlMnOp','USDC'],['0123456789abcdef','jitoSOL']]) {
  const report=viaDesk({marketSymbol,collateralSymbol});
  assert.equal(report.positions[0].unsupportedReason,'unsupported_market');
  const app=parsePerps(report,NOW);
  assert.ok(app,`desk symbol ${marketSymbol}/${collateralSymbol} must reach the app`);
  assert.equal(app.positions[0].symbol,marketSymbol,'displayed exactly as the venue sent it');
  assert.equal(app.positions[0].collateralSymbol,collateralSymbol);
  assert.equal(app.positions[0].supported,false);
  assert.equal(app.positions[0].unsupportedReason,'unsupported_market');
  assert.match(scenarioGate({...app,sourceAt:app.observedAt},NOW)!,/Only one SOL \/ USDC/);
 }
 const supported=parsePerps(viaDesk({}),NOW)!;
 assert.equal(supported.positions[0].supported,true,'exact SOL/USDC is still the only modelled market');
});
test('25-30 digit venue fractions survive parseOwner→assemblePerps→parsePerps byte-for-byte and scale exactly',()=>{
 const row={sizeAmountUi:'12.345678901234567890123456789012',entryPriceUi:'145.1234567890123456789012345',sizeUsdUi:'1500.12345678901234567890123456',collateralUsdUi:'300.000000000000000000000000000001',pnlWithFeeUsdUi:'-0.123456789012345678901234567890',liquidationPriceUi:'123.12345678901234567890123456',leverageUi:'5.000000000000000000000000000001'};
 const report=viaDesk(row);
 const app=parsePerps(report,NOW);
 assert.ok(app,'every bounded decimal the desk emits must parse in the app');
 const p=app.positions[0];
 assert.deepEqual([p.sizeSol,p.entryPriceUsd,p.sizeUsd,p.collateralUsd,p.pnlUsd,p.liquidationPriceUsd,p.leverage],[row.sizeAmountUi,row.entryPriceUi,row.sizeUsdUi,row.collateralUsdUi,row.pnlWithFeeUsdUi,row.liquidationPriceUi,row.leverageUi]);
 assert.equal(p.supported,true);
 assert.match(scenarioGate(app,NOW)!,/timestamp/i,'desk sourceAt:null still disables live math');
 assert.equal(scenario(app,-5,NOW),null);
 // Independent expected values (exact decimal arithmetic, half-up at 8 places):
 // 150.5*(1-0.05)=142.975; 12.345678901234567890123456789012*-7.525=-92.9012337317901...
 const s=scenario({...app,sourceAt:app.observedAt},-5,NOW);
 assert.deepEqual(s,{priceUsd:'142.975',pnlChangeUsd:'-92.90123373',crossesEstimate:false});
 // 30 integer digits with leading zeros (15 significant max) are emitted as-is by the desk.
 const padded=parsePerps(viaDesk({sizeAmountUi:'000000000000000000000000000010'},{priceUsd:'150',observedAt:MARK.observedAt}),NOW);
 assert.equal(padded?.positions[0].sizeSol,'000000000000000000000000000010');
 assert.equal(scenario({...padded!,sourceAt:padded!.observedAt},-5,NOW)?.pnlChangeUsd,'-75');
});
test('desk bounds stay authoritative: over-bound fractions fail on desk, >15 significant integer digits become null',()=>{
 assert.throws(()=>viaDesk({sizeAmountUi:'1.'+'1'.repeat(31)}));
 assert.throws(()=>viaDesk({marketSymbol:'A'.repeat(17)}));
 assert.throws(()=>viaDesk({marketSymbol:'SOL-PERP'}));
 const capped=viaDesk({entryPriceUi:'1'+'0'.repeat(15)});
 assert.equal(capped.positions[0].entryPriceUsd,null);
 assert.ok(parsePerps(capped,NOW));
});
