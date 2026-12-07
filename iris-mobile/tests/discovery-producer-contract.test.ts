import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sessionFromServer} from '../src/core/seeker';
import {harness,settle} from './componentHarness';
// Actual mobile parser -> actual panel. Backend seeker.ts iso() emits whole-second Z.
// Hooks/native/transport are source-harness simulations; no native evidence claimed.
const NOW=Date.parse('2026-12-06T12:00:00Z');
for(const expiry of ['2026-12-06T12:00:10Z','2026-12-06T12:00:10.000Z','2026-12-06T12:00:10.123Z']){
 for(const atDeadline of [false,true])test(`producer contract ${expiry} ${atDeadline?'expires at exact boundary':'allows explicit grant'}`,async()=>{
  const s=sessionFromServer({token:'synthetic_producer_contract_token_20261206',wallet:'11111111111111111111111111111111',trial:{endsAt:expiry,memberNumber:'1'},sessionExpiresAt:expiry,signedInAt:'2026-12-06T12:00:00Z'},'https://synthetic.invalid',NOW);
  assert.ok(s,'actual parser must accept canonical server expiry');
  const oldNow=Date.now;Date.now=()=>atDeadline?Date.parse(expiry):NOW;let calls=0;
  const h=harness(new URL('../src/WalletDiscoveryPanel.tsx',import.meta.url).pathname,{'./api':{setDiscoveryConsent:async()=>{calls++;return {status:200,body:{discoveryConsent:true,discoveryConsentScope:'wallet_activity_v1'}};}}});
  try{
   const connection={api:s.api,token:s.token,seeker:{...s}};h.render('WalletDiscoveryPanel',{connection});h.render('WalletDiscoveryPanel',{connection});
   assert.equal(calls,0,'render must never grant automatically');
   const b=h.buttons().find(b=>b.accessibilityLabel==='Allow wallet activity discovery');
   if(atDeadline){assert.ok(!b||b.disabled,'exact deadline must remain locked');}
   else{assert.ok(b&&!b.disabled,'valid real-server session was incorrectly locked');b.onPress();await settle();assert.equal(calls,1);}
  }finally{h.unmount();Date.now=oldNow;}
 });
}
for(const expiry of [undefined,null,'','invalid','2027-02-30T12:00:00Z','2027-02-30T12:00:00.000Z','2027-12-06T12:00:00+00:00','2027-12-06T12:00:00.000+00:00','2027-12-06T12:00:00.1Z','2027-12-06T12:00:00.0000Z','2027-12-06T24:00:00Z','2026-12-06T11:59:59Z','2026-12-06T11:59:59.999Z'])test(`producer contract fails closed for ${expiry}`,async()=>{
 const oldNow=Date.now;Date.now=()=>NOW;let calls=0;
 const h=harness(new URL('../src/WalletDiscoveryPanel.tsx',import.meta.url).pathname,{'./api':{setDiscoveryConsent:async()=>{calls++;return null;},fetchDiscovery:async()=>{calls++;return null;}}});
 try{
  const connection={api:'https://synthetic.invalid',token:'synthetic',seeker:{wallet:'11111111111111111111111111111111',sessionExpiresAt:expiry}};
  h.render('WalletDiscoveryPanel',{connection});h.render('WalletDiscoveryPanel',{connection});
  for(const b of h.buttons())if(!b.disabled)b.onPress();await settle();assert.equal(calls,0,'invalid expiry must send no grant/read');assert.match(h.text(),/sign.in/i);
 }finally{h.unmount();Date.now=oldNow;}
});
