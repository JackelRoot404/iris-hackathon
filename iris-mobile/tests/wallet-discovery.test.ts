import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseDiscovery} from '../src/core/walletDiscovery';
import {discoveryFor,setDiscoveryConsent} from '../../iris-desk/src/discovery.ts';
import {mem,seedSession,NOW} from '../../iris-desk/tests/support.ts';
test('real backend empty report parses strictly and unsupported versions are refused',async()=>{
 const store=mem(),{s}=await seedSession(store);
 await setDiscoveryConsent({DISCOVERY_ENABLED:'true'},store,s,{granted:true,scope:'wallet_activity_v1'},NOW);
 const report=await discoveryFor({DISCOVERY_ENABLED:'true'},store,s,{transactions:async()=>({requested:0,failed:0,txs:[]})},NOW);
 assert.equal(parseDiscovery(report)?.state,'empty');
 assert.equal(parseDiscovery({...report,schemaVersion:2}),null);
 assert.equal(parseDiscovery({...report,window:{...report.window,requested:61}}),null);
});
import {readFileSync} from 'node:fs';
test('primary panel mounts discovery and never mounts Phoenix permission actions',()=>{
 const panel=readFileSync(new URL('../src/PerpsPanel.tsx',import.meta.url),'utf8');
 assert.match(panel,/<WalletDiscoveryPanel/);assert.doesNotMatch(panel,/fetchPerpsConsent\(c\)|Alert.alert\("Read your Phoenix/);
 const ui=readFileSync(new URL('../src/WalletDiscoveryPanel.tsx',import.meta.url),'utf8');
 assert.match(ui,/Scan recent activity/);assert.match(ui,/Revoke discovery/);assert.match(ui,/epoch/);
});
import {parseTx} from '../../iris-desk/src/review.ts';
import {discoverySummary} from '../src/core/walletDiscovery';
test('producer invocation evidence survives consumer parsing; malformed evidence never does',async()=>{
 const store=mem(),{s}=await seedSession(store),signature='2'.repeat(88),programId='JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';
 const tx=parseTx({slot:9,blockTime:null,transaction:{signatures:[signature],message:{accountKeys:[{pubkey:s.wallet,signer:true}],instructions:[{programId}]}},meta:{err:null,preBalances:[0],postBalances:[0]}},signature)!;
 await setDiscoveryConsent({DISCOVERY_ENABLED:'true'},store,s,{granted:true,scope:'wallet_activity_v1'},NOW);
 const report=await discoveryFor({DISCOVERY_ENABLED:'true'},store,s,{transactions:async()=>({requested:1,failed:0,txs:[tx]})},NOW);
 const parsed=parseDiscovery(report)!;assert.equal(parsed.state,'activity');assert.match(discoverySummary(parsed),/Current positions are unavailable/);
 for(const change of [ {slot:-1},{blockTime:NaN},{level:'logs'},{programId:'11111111111111111111111111111111'},{signature:'short'},{pnl:12} ]){
  const bad=structuredClone(report);Object.assign(bad.protocols[0].evidence[0],change);assert.equal(parseDiscovery(bad),null);
 }
 const mismatch=structuredClone(report);mismatch.protocols[0].protocol='raydium';assert.equal(parseDiscovery(mismatch),null);
 const badDate={...report,observedAt:'2026-02-31T12:00:00Z'};assert.equal(parseDiscovery(badDate),null);
});
test('mount and consent never invoke scan; result epochs guard disconnect, revoke and completion',()=>{
 const ui=readFileSync(new URL('../src/WalletDiscoveryPanel.tsx',import.meta.url),'utf8');
 const effect=ui.slice(ui.indexOf('useEffect(()=>'),ui.indexOf('async function consent'));
 assert.doesNotMatch(effect,/fetchDiscovery|setDiscoveryConsent/);
 const consent=ui.slice(ui.indexOf('async function consent'),ui.indexOf('async function scan'));
 assert.doesNotMatch(consent,/fetchDiscovery/);assert.match(consent,/setReport\(null\)/);
 assert.match(ui,/generation!==epoch.current\|\|!granted.current/);
 assert.match(ui,/<Action label="Revoke discovery" onPress=/);
 assert.doesNotMatch(ui,/AsyncStorage|setInterval/);
});
