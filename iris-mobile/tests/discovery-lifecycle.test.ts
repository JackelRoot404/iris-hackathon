import {test} from 'node:test';
import assert from 'node:assert/strict';
import {harness,deferred,settle} from './componentHarness';
const connection=(wallet='wallet',token='token')=>({token,api:'https://test.invalid',seeker:{wallet,sessionExpiresAt:'2099-01-01T00:00:00.000Z'}});
const ok=(on:boolean)=>({status:200,body:{discoveryConsent:on,discoveryConsentScope:'wallet_activity_v1'}});
function setup(){
 const grant=deferred<any>(),calls:boolean[]=[];let backend=false,scans=0;
 const h=harness(new URL('../src/WalletDiscoveryPanel.tsx',import.meta.url).pathname,{'./api':{setDiscoveryConsent:async(_c:any,on:boolean)=>{calls.push(on);if(on)await grant.promise;backend=on;return ok(on);},fetchDiscovery:async()=>{scans++;return {status:503};}}});
 let c:any=connection();const render=(flush=true)=>h.render('WalletDiscoveryPanel',{connection:c},flush);
 const press=(label:string)=>{const b=h.buttons().find(b=>b.accessibilityLabel===label);assert.ok(b,label);if(!b.disabled)b.onPress();};
 render();render();return {h,grant,calls,render,press,setConnection(v:any){c=v;},get backend(){return backend;},get scans(){return scans;}};
}
test('SEC-02 pending Allow then Revoke wins locally and at the delayed backend',async()=>{
 const x=setup();x.press('Allow wallet activity discovery');x.render();x.press('Revoke discovery');x.render();
 x.grant.resolve(null);await settle();x.render();
 assert.equal(x.backend,false,'late grant must be reconciled to revoked');assert.deepEqual(x.calls,[true,false]);
 assert.equal(x.h.buttons().find(b=>b.accessibilityLabel==='Scan recent activity').disabled,true);x.press('Scan recent activity');assert.equal(x.scans,0);assert.match(x.h.text(),/revoked/i);
});
for(const change of ['disconnect','replace','unmount'])test(`SEC-02 pending Allow revoked across ${change}`,async()=>{
 const x=setup();x.press('Allow wallet activity discovery');x.render();x.press('Revoke discovery');
 if(change==='unmount')x.h.unmount();else{x.setConnection(change==='disconnect'?null:connection('new-wallet'));x.render();}
 x.grant.resolve(null);await settle();assert.equal(x.backend,false);assert.deepEqual(x.calls,[true,false]);assert.equal(x.scans,0);
});
test('SEC-02 revoke during read discards completion and failed revoke offers retry',async()=>{
 const read=deferred<any>();let fail=false,calls=0;
 const h=harness(new URL('../src/WalletDiscoveryPanel.tsx',import.meta.url).pathname,{'./api':{setDiscoveryConsent:async(_c:any,on:boolean)=>{calls++;return !on&&fail?{status:503}:ok(on);},fetchDiscovery:()=>read.promise}});
 const props={connection:connection()},render=()=>h.render('WalletDiscoveryPanel',props),press=(label:string)=>h.buttons().find(b=>b.accessibilityLabel===label).onPress();
 render();render();press('Allow wallet activity discovery');await settle();render();press('Scan recent activity');render();fail=true;press('Revoke discovery');await settle();render();assert.match(h.text(),/Revocation not confirmed; retry/);
 read.resolve({status:200,body:{}});await settle();render();assert.equal(h.buttons().find(b=>b.accessibilityLabel==='Scan recent activity').disabled,true);
 fail=false;press('Revoke discovery');await settle();render();assert.match(h.text(),/Discovery revoked/);assert.equal(calls,3);
});
for(const change of ['disconnect','replace','unmount'])test(`SEC-02 abandoned pending grant is revoked after ${change}`,async()=>{
 const x=setup();x.press('Allow wallet activity discovery');x.render();
 if(change==='unmount')x.h.unmount();else{x.setConnection(change==='disconnect'?null:connection('new-wallet'));x.render();}
 x.grant.resolve(null);await settle();assert.equal(x.backend,false);assert.deepEqual(x.calls,[true,false]);assert.equal(x.scans,0);
});
test('SEC-02 same-token wallet replacement hides report before effects and does not scan',async()=>{
 const report={kind:'iris_discovery',schemaVersion:1,scope:'wallet_activity_v1',observedAt:'2026-12-06T12:00:00.000Z',state:'empty',positionStatus:'unavailable',window:{limit:60,requested:0,scanned:0,failed:0,unreadable:0,unsigned:0,unknownPrograms:0,from:null,to:null},notes:['recent_window_only','signing_wallet_only','past_activity_not_positions_or_approval','observed_at_is_read_time'],protocols:[]};let scans=0;
 const h=harness(new URL('../src/WalletDiscoveryPanel.tsx',import.meta.url).pathname,{'./api':{setDiscoveryConsent:async(_c:any,on:boolean)=>ok(on),fetchDiscovery:async()=>{scans++;return {status:200,body:report};}}});
 let c=connection();const render=(flush=true)=>h.render('WalletDiscoveryPanel',{connection:c},flush);
 render();render();h.buttons().find(b=>b.accessibilityLabel==='Allow wallet activity discovery').onPress();await settle();render();h.buttons().find(b=>b.accessibilityLabel==='Scan recent activity').onPress();await settle();render();assert.match(h.text(),/No recent signatures returned/);
 c=connection('replacement');render(false);assert.doesNotMatch(h.text(),/No recent signatures returned/);assert.equal(h.buttons().find(b=>b.accessibilityLabel==='Scan recent activity').disabled,true);assert.equal(scans,1);
});
