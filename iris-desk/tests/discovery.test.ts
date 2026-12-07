import { test } from 'node:test';
import assert from 'node:assert/strict';
import { invocationEvidence } from '../src/discovery.ts';
const wallet = '11111111111111111111111111111111';
const program = 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C';
const signature = '2'.repeat(88);
export function wire() { return { slot: 42, blockTime: null, transaction: { signatures: [signature], message: { accountKeys: [{ pubkey: wallet, signer: true }, { pubkey: program, signer: false }], instructions: [{ programId: program }] } }, meta: { err: null, innerInstructions: [{ index: 0, instructions: [{ programIdIndex: 1 }] }] } }; }
test('validates signed direct and inner compiled invocations without an invented date', () => {
 assert.deepEqual(invocationEvidence(wire(), signature), { signers: [wallet], slot: 42, invocations: [{programId: program, level: 'top'}, {programId: program, level: 'inner'}] });
});
import { discoveryFor, setDiscoveryConsent } from '../src/discovery.ts';
import { mem, seedSession, NOW } from './support.ts';
test('discovery consent is separate and a denied scan neither reads nor writes', async () => {
 const store = mem(), {s} = await seedSession(store); const before = [...store.m]; let calls = 0;
 const source = {transactions: async () => { calls++; return {requested: 0, failed: 0, txs: []}; }};
 await assert.rejects(discoveryFor({DISCOVERY_ENABLED:'true'},store,s,source,NOW), /DISCOVERY_CONSENT_REQUIRED/);
 assert.equal(calls,0); assert.deepEqual([...store.m],before);
 await setDiscoveryConsent({DISCOVERY_ENABLED:'true'},store,s,{granted:true,scope:'wallet_activity_v1'},NOW);
 const r = await discoveryFor({DISCOVERY_ENABLED:'true'},store,s,source,NOW);
 assert.equal(r.state,'empty'); assert.equal(calls,1);
});
import worker from '../src/worker.ts';
test('route exists and requires authentication', async () => {
 const r = await worker.fetch(new Request('https://iris.test/v1/discovery'), {BOARD:mem()} as any, {waitUntil(){}});
 assert.equal(r.status,401);
});
import { parseTx } from '../src/review.ts';
test('attribution excludes key mentions, unsigned, failed and malformed instructions and deduplicates', async () => {
 const store=mem(), {s}=await seedSession(store); s.wallet=wallet;
 await setDiscoveryConsent({DISCOVERY_ENABLED:'true'},store,s,{granted:true,scope:'wallet_activity_v1'},NOW);
 const make=(i:number, change:(r:any)=>void=()=>{}) => {const r:any=wire();r.meta={...r.meta,fee:0,preBalances:[0,0],postBalances:[0,0]};r.transaction.signatures=['3'.repeat(86)+String(i+1).replace(/0/g,'1')]; change(r);return parseTx(r,r.transaction.signatures[0])!;};
 const good=make(1), keys=make(2,r=>{r.transaction.message.instructions=[{programId:wallet}];r.meta.innerInstructions=[];}), unsigned=make(3,r=>{r.transaction.message.accountKeys[0].signer=false;r.transaction.message.accountKeys[1].signer=true;}), failed=make(4,r=>r.meta.err={x:1}), bad=make(5,r=>delete r.transaction.message.instructions);
 const r=await discoveryFor({DISCOVERY_ENABLED:'true'},store,s,{transactions:async()=>({requested:5,failed:0,txs:[good,good,keys,unsigned,failed,bad]})},NOW);
 assert.equal(r.protocols[0].evidence.length,1); assert.equal(r.window.scanned,2);assert.equal(r.window.unsigned,1);assert.equal(r.window.failed,1);assert.equal(r.window.unreadable,1);assert.equal(r.state,'partial');
});
test('zero budget, retired sessions and revocation during request never release a report',async()=>{
 const store=mem(),{s}=await seedSession(store),env={DISCOVERY_ENABLED:'true'};
 const body={granted:true,scope:'wallet_activity_v1'};
 await setDiscoveryConsent(env,store,s,body,NOW);
 const before=[...store.m];let calls=0;
 await assert.rejects(discoveryFor({...env,DISCOVERY_LOOKUPS_PER_MIN:'0'},store,s,{transactions:async()=>{calls++;return {requested:0,failed:0,txs:[]};}},NOW),/RATE_LIMITED/);
 assert.equal(calls,0);assert.deepEqual([...store.m],before);
 let release!:()=>void; const wait=new Promise<void>(r=>release=r);let entered!:()=>void;const started=new Promise<void>(r=>entered=r);
 const flight=discoveryFor(env,store,s,{transactions:async()=>{entered();await wait;return {requested:0,failed:0,txs:[]};}},NOW);
 await started;await setDiscoveryConsent({},store,s,{granted:false,scope:'wallet_activity_v1'},NOW);release();await assert.rejects(flight,/DISCOVERY_CONSENT_REQUIRED/);
 store.m.set(`current:${s.mint}`,'replacement');
 await assert.rejects(setDiscoveryConsent(env,store,s,body,NOW),/UNAUTHORIZED/);
});
import {parseSignatures} from '../src/review.ts';
test('discovery signature window deduplicates before RPC fetches and counters',()=>{
 const row={signature,err:null,blockTime:null};
 assert.deepEqual(parseSignatures([row,row],60,true),{requested:1,sigs:[{signature,failed:false,blockTime:null}]});
});
test('missing success provenance is unreadable rather than a successful invocation',()=>{
 const raw:any=wire();delete raw.meta.err;assert.equal(invocationEvidence(raw,signature),undefined);
});
test('SEC-01 revoked grant generation cannot be revived by regrant; fresh manual scan works',async()=>{
 const store=mem(),{s}=await seedSession(store),env={DISCOVERY_ENABLED:'true'},body={granted:true,scope:'wallet_activity_v1'};
 await setDiscoveryConsent(env,store,s,body,NOW);
 let release!:()=>void,entered!:()=>void;const wait=new Promise<void>(r=>release=r),started=new Promise<void>(r=>entered=r);
 const flight=discoveryFor(env,store,s,{transactions:async()=>{entered();await wait;return {requested:0,failed:0,txs:[]};}},NOW);
 await started;await setDiscoveryConsent(env,store,s,{...body,granted:false},NOW);await setDiscoveryConsent(env,store,s,body,NOW);release();
 await assert.rejects(flight,/DISCOVERY_CONSENT_REQUIRED/);
 assert.equal((await discoveryFor(env,store,s,{transactions:async()=>({requested:0,failed:0,txs:[]})},NOW+60001)).state,'empty');
});
