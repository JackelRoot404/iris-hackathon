import {useEffect,useRef,useState} from 'react';
import {AppState,Pressable,Text,View} from 'react-native';
import type {Connection} from './core/connect';
import {fetchDiscovery,setDiscoveryConsent} from './api';
import {parseDiscovery,discoverySummary,RECOGNIZED_PROGRAMS,type DiscoveryReport} from './core/walletDiscovery';
import {colors,type as t} from './theme';
function Action({label,disabled=false,onPress}:{label:string;disabled?:boolean;onPress:()=>void}){
 return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{disabled}} disabled={disabled} onPress={onPress} style={{paddingVertical:14,opacity:disabled?0.4:1}}><Text style={[t.body2,{color:colors.accent}]}>{label}</Text></Pressable>;
}
export function WalletDiscoveryPanel({connection:c}:{connection:Connection|null}){
 const [allowed,allow]=useState(false),[busy,setBusy]=useState(false),[report,setReport]=useState<DiscoveryReport|null>(null),[note,setNote]=useState<string|null>(null);
 const [pending,setPending]=useState(false);
 // Client wall time is a conservative privacy backstop, never authentication proof.
 const owner=JSON.stringify([c?.api,c?.token,c?.seeker?.wallet,c?.seeker?.sessionExpiresAt]), stateOwner=useRef(owner);
 const lifetime=useRef({owner,expired:false});
 if(lifetime.current.owner!==owner)lifetime.current={owner,expired:false};
 const rawExpiry=c?.seeker?.sessionExpiresAt;
 const deadline=typeof rawExpiry==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(rawExpiry)?Date.parse(rawExpiry):NaN;
 function usable(){
  if(lifetime.current.owner!==owner)return false;
  if(!Number.isFinite(deadline)||new Date(deadline).toISOString()!==(rawExpiry?.length===20?rawExpiry.replace('Z','.000Z'):rawExpiry)||Date.now()>=deadline)lifetime.current.expired=true;
  return !lifetime.current.expired;
 }
 const valid=usable();
 const queue=useRef(Promise.resolve()),pendingGrant=useRef(new Set<Connection>()),revocationQueued=useRef(new Set<Connection>());
 function enqueue(connection:Connection,on:boolean){
  const task=queue.current.then(()=>setDiscoveryConsent(connection,on));
  queue.current=task.then(()=>{},()=>{});return task;
 }
 const epoch=useRef(0),alive=useRef(true),granted=useRef(false),reading=useRef(false),consenting=useRef(false);
 useEffect(()=>{
  stateOwner.current=owner;alive.current=true;epoch.current++;granted.current=false;reading.current=false;consenting.current=false;allow(false);setReport(null);setBusy(false);setPending(false);setNote(null);
  return ()=>{alive.current=false;epoch.current++;granted.current=false;if(c&&pendingGrant.current.has(c)&&!revocationQueued.current.has(c)){revocationQueued.current.add(c);void enqueue(c,false).catch(()=>{});}};
 },[owner]);
 function expire(){
  if(lifetime.current.owner!==owner||!alive.current||stateOwner.current!==owner)return;
  lifetime.current.expired=true;epoch.current++;granted.current=false;reading.current=false;consenting.current=false;
  allow(false);setReport(null);setBusy(false);setPending(false);setNote(null);
  if(c&&pendingGrant.current.has(c)&&!revocationQueued.current.has(c)){
   revocationQueued.current.add(c);void enqueue(c,false).catch(()=>{});
  }
 }
 useEffect(()=>{
  let stopped=false,timer:ReturnType<typeof setTimeout>|undefined;
  function check(){
   if(stopped||lifetime.current.owner!==owner)return;
   if(timer!==undefined)clearTimeout(timer);
   if(!usable()){expire();return;}
   // JS timers overflow above 2^31-1. Recheck wall time at every chunk/resume.
   timer=setTimeout(check,Math.min(2147483647,Math.max(1,deadline-Date.now())));
  }
  check();const sub=AppState.addEventListener('change',state=>{if(state==='active')check();});
  return ()=>{stopped=true;if(timer!==undefined)clearTimeout(timer);sub.remove();};
 },[owner]);
 async function consent(on:boolean){
  if(stateOwner.current!==owner||lifetime.current.owner!==owner)return;
  if(!usable()){expire();return;}
  if(!c?.seeker||(on&&consenting.current))return;
  consenting.current=true;setPending(true);if(on){pendingGrant.current.add(c);revocationQueued.current.delete(c);}else revocationQueued.current.add(c);const generation=++epoch.current;
  // Revoke stays available during reads; already sent RPC reads may continue.
  granted.current=false;allow(false);setReport(null);setBusy(false);reading.current=false;setNote(on?'Allow pending. Nothing read.':'Revocation pending. Local results cleared.');
  try{
   const r=await enqueue(c,on);
   if(!alive.current||generation!==epoch.current||lifetime.current.owner!==owner)return;
   if(!usable()){expire();return;}
   if(on)pendingGrant.current.delete(c);
   const b=r?.body as {discoveryConsent?:unknown;discoveryConsentScope?:unknown}|null;
   if(r?.status===200&&b?.discoveryConsent===on&&b.discoveryConsentScope==='wallet_activity_v1'){granted.current=on;allow(on);setNote(on?'Allowed for this session. Press Scan to read.':'Discovery revoked. Local results cleared.');}
   else setNote(on?'Discovery permission was not confirmed. Nothing read.':'Local results cleared. Revocation not confirmed; retry or sign out.');
  }catch{if(alive.current&&generation===epoch.current&&lifetime.current.owner===owner){if(!usable()){expire();return;}setNote(on?'Discovery permission was not confirmed. Nothing read.':'Local results cleared. Revocation not confirmed; retry or sign out.');}}
  finally{if(alive.current&&generation===epoch.current){consenting.current=false;setPending(false);}}
 }
 async function scan(){
  if(stateOwner.current!==owner||lifetime.current.owner!==owner)return;
  if(!usable()){expire();return;}
  if(!c?.seeker||!granted.current||reading.current||consenting.current)return;
  const generation=epoch.current;reading.current=true;setBusy(true);setReport(null);setNote(null);
  try{
   const r=await fetchDiscovery(c);
   if(!alive.current||generation!==epoch.current||!granted.current||lifetime.current.owner!==owner)return;
   if(!usable()){expire();return;}
   const parsed=r?.status===200?parseDiscovery(r.body):null;
   if(parsed){setReport(parsed);return;}
   if(r?.status===401||r?.status===403){granted.current=false;allow(false);}
   setReport(null);setNote(r?.status===429?'Scan budget reached. Try later.':r?.status===503?'Discovery unavailable or disabled. This does not mean no activity.':'No validated report. Network and authentication failures do not mean no activity.');
  }finally{if(alive.current&&generation===epoch.current){reading.current=false;setBusy(false);}}
 }
 return <View style={{marginVertical:16,padding:16,borderWidth:1,borderColor:colors.border}}>
  <Text style={t.kicker}>WALLET ACTIVITY · READ ONLY</Text>
  <Text style={[t.body2,{marginVertical:8}]}>Discover recent protocol activity</Text>
  <Text style={t.caption}>Manual scan of up to the recent 60 transactions for the signing wallet in your Seeker session. The Iris desk shares that public address with its configured Solana RPC provider. Results are transient, held only in memory. No transaction signing.</Text>
  <Text style={[t.caption,{marginTop:8}]}>Past invocation is not a current position, trade, frontend usage, platform approval or affiliation. Delegated and unsigned activity is excluded. Positions, margin and PnL are unavailable.</Text>
  {!c?.seeker?<Text style={[t.caption,{marginTop:12}]}>Connect through Seeker sign-in in Account. This does not enable arbitrary-wallet authentication.</Text>:!valid?<><Text style={t.caption}>Session expired or lifetime unavailable. Sign in again in Account to use wallet activity discovery.</Text><Action label="Clear local activity" onPress={()=>{allow(false);setReport(null);setNote(null);}}/></>:<>
   <Action label="Allow wallet activity discovery" disabled={stateOwner.current===owner&&(allowed||pending)} onPress={()=>void consent(true)}/>
   <Action label={busy?'Scanning recent activity…':'Scan recent activity'} disabled={stateOwner.current!==owner||!allowed||busy||pending} onPress={()=>void scan()}/>
   <Action label="Revoke discovery" onPress={()=>void consent(false)}/>
   <Text style={t.caption}>Revocation clears results immediately. Cancellation may not stop reads already sent to the RPC provider.</Text>
  </>}
  {valid&&stateOwner.current===owner&&note&&<Text accessibilityLiveRegion="polite" style={t.caption}>{note}</Text>}
  {valid&&stateOwner.current===owner&&report&&<View accessibilityLiveRegion="polite">
   <Text style={[t.body2,{marginTop:12}]}>{discoverySummary(report)}</Text>
   <Text style={t.caption}>Read at {report.observedAt} · not event time or freshness. Window {report.window.requested}/60; readable signed {report.window.scanned}; failed {report.window.failed}; unreadable {report.window.unreadable}; unsigned {report.window.unsigned}; unknown-program transactions {report.window.unknownPrograms}. Time bounds unknown.</Text>
   {report.protocols.map(row=><View key={row.protocol} style={{marginTop:12}}><Text style={t.body2}>{row.protocol==='raydium'?'Raydium activity':'Jupiter v6 route program activity'} · positions unavailable</Text>{row.evidence.map(e=><View key={e.signature} style={{marginTop:8,flexShrink:1}}><Text selectable style={t.caption}>{RECOGNIZED_PROGRAMS[e.programId].label} · {e.level==='top'?'top-level':'inner'} invocation</Text><Text selectable style={t.caption}>Program {e.programId}</Text><Text selectable style={t.caption}>Signature {e.signature}</Text><Text style={t.caption}>Slot {e.slot??'unknown'} · block time {e.blockTime===null?'unknown':new Date(e.blockTime*1000).toISOString()}</Text></View>)}</View>)}
  </View>}
 </View>;
}
