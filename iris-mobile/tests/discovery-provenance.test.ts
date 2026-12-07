import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseDiscovery} from '../src/core/walletDiscovery';
import {discoveryFor,setDiscoveryConsent,PROGRAMS} from '../../iris-desk/src/discovery.ts';
import {parseTx} from '../../iris-desk/src/review.ts';
import {mem,seedSession,NOW} from '../../iris-desk/tests/support.ts';
async function produce(partial=false){
 const store=mem(),{s}=await seedSession(store),signature='2'.repeat(88);
 const tx=parseTx({slot:9,blockTime:null,transaction:{signatures:[signature],message:{accountKeys:[{pubkey:s.wallet,signer:true}],instructions:[{programId:PROGRAMS[0].id},{programId:PROGRAMS[3].id}]}},meta:{err:null,preBalances:[0],postBalances:[0]}},signature)!;
 await setDiscoveryConsent({DISCOVERY_ENABLED:'true'},store,s,{granted:true,scope:'wallet_activity_v1'},NOW);
 return discoveryFor({DISCOVERY_ENABLED:'true'},store,s,{transactions:async()=>({requested:partial?2:1,failed:partial?1:0,txs:[tx]})},NOW);
}
for(const field of ['slot','blockTime','signature'])test(`LOG-01 global evidence rejects conflicting ${field}`,async()=>{
 const r=await produce();Object.assign(r.protocols[1].evidence[0],{[field]:field==='signature'?'3'.repeat(88):123});
 assert.equal(parseDiscovery(r),null,'inconsistent cross-protocol provenance or evidence union must be refused');
});
test('LOG-01 rejects scanned counts unsupported by recognized or unknown-program evidence',async()=>{
 const r=await produce();r.window.requested=2;r.window.scanned=2;assert.equal(parseDiscovery(r),null);
 r.window.unknownPrograms=1;assert.ok(parseDiscovery(r));r.window.unknownPrograms=3;assert.equal(parseDiscovery(r),null);
});
test('LOG-01 actual producer multi-protocol shared signature and partial report remain valid',async()=>{
 for(const partial of [false,true]){const r=await produce(partial);assert.ok(parseDiscovery(r));assert.equal(r.protocols.length,2);assert.equal(r.state,partial?'partial':'activity');}
});
