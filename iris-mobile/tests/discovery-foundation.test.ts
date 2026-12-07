import {test} from 'node:test';
import assert from 'node:assert/strict';
import {positionLayout} from '../src/briefModel';
import {harness,settle} from './componentHarness';
const c={token:'session',api:'https://test.invalid',seeker:{wallet:'wallet',sessionExpiresAt:'2099-01-01T00:00:00.000Z'}};
for(const connected of [false,true])test(`LOG-02 foundation model connected=${connected} explains unavailable adapters`,()=>{
 const layout=positionLayout({report:null,sample:false,seeker:connected,connected,gate:'Position adapters unavailable. Historical activity is not a position.',note:null,consent:null,busy:false,historyBusy:false});
 assert.match(layout.card!.body,/position adapters.*unavailable/i);assert.doesNotMatch(layout.card!.body,/Phoenix|no open position/i);
});
for(const connected of [false,true])test(`LOG-02 actual reachable render connected=${connected} across tabs`,async()=>{
 let reads=0;
 const empty={kind:'iris_discovery',schemaVersion:1,scope:'wallet_activity_v1',observedAt:'2026-12-06T12:00:00.000Z',state:'empty',positionStatus:'unavailable',window:{limit:60,requested:0,scanned:0,failed:0,unreadable:0,unsigned:0,unknownPrograms:0,from:null,to:null},notes:['recent_window_only','signing_wallet_only','past_activity_not_positions_or_approval','observed_at_is_read_time'],protocols:[]};
 const h=harness(new URL('../src/PerpsPanel.tsx',import.meta.url).pathname,{'./api':{setDiscoveryConsent:async(_c:any,on:boolean)=>({status:200,body:{discoveryConsent:on,discoveryConsentScope:'wallet_activity_v1'}}),fetchDiscovery:async()=>{reads++;return {status:200,body:empty};}}});
 const props:any={connection:connected?c:null,board:null,now:Date.parse(empty.observedAt),page:'position',onNavigate(){},onAccount(){},links:null};
 const render=()=>h.render('PerpsPanel',props);render();render();
 assert.doesNotMatch(h.text(),/Phoenix|Read a position|no open position/i);assert.match(h.text(),/position adapters.*unavailable/i);
 if(connected){h.buttons().find(b=>b.accessibilityLabel==='Allow wallet activity discovery').onPress();await settle();render();h.buttons().find(b=>b.accessibilityLabel==='Scan recent activity').onPress();await settle();render();assert.match(h.text(),/No recent signatures returned/);}
 for(const page of ['context','sources','position']){props.page=page;render();render();if(page!=='context'&&connected)assert.match(h.text(),/No recent signatures returned/);if(page==='sources')assert.doesNotMatch(h.text(),/Phoenix reports no account|Phoenix snapshot/i);}
 assert.equal(reads,connected?1:0);
});
