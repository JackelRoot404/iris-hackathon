// Independent wire validation. Labels and links never come from RPC or server text.
export const RECOGNIZED_PROGRAMS = {
 CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: {protocol:'raydium',label:'Raydium CPMM'},
 '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8': {protocol:'raydium',label:'Raydium legacy AMM v4'},
 CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: {protocol:'raydium',label:'Raydium CLMM'},
 JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4: {protocol:'jupiter_v6',label:'Jupiter v6 route program'},
} as const;
export interface DiscoveryReport {
 kind:'iris_discovery'; schemaVersion:1; scope:'wallet_activity_v1'; observedAt:string;
 state:'empty'|'activity'|'partial'|'unknown'; positionStatus:'unavailable';
 window:{limit:60;requested:number;scanned:number;failed:number;unreadable:number;unsigned:number;unknownPrograms:number;from:string|null;to:string|null};
 notes:string[];
 protocols:{protocol:'raydium'|'jupiter_v6';positionStatus:'unavailable';evidence:{signature:string;slot:number|null;blockTime:number|null;programId:keyof typeof RECOGNIZED_PROGRAMS;level:'top'|'inner'}[]}[];
}
const rec=(v:unknown):v is Record<string,any>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,keys:string)=>Object.keys(v).sort().join(',')===keys.split(',').sort().join(',');
const count=(n:unknown):n is number=>Number.isSafeInteger(n)&&(n as number)>=0&&(n as number)<=60;
const date=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(v)&&Number.isFinite(Date.parse(v))&&Date.parse(v)>=0&&Date.parse(v)<=4102444800000&&new Date(Date.parse(v)).toISOString().replace('.000Z','Z')===v.replace('.000Z','Z');
export function parseDiscovery(v:unknown):DiscoveryReport|null {
 if(!rec(v)||!exact(v,'kind,schemaVersion,scope,observedAt,state,positionStatus,window,notes,protocols')||v.kind!=='iris_discovery'||v.schemaVersion!==1||v.scope!=='wallet_activity_v1'||!date(v.observedAt)||!['empty','activity','partial','unknown'].includes(v.state)||v.positionStatus!=='unavailable')return null;
 const w=v.window;
 if(!rec(w)||!exact(w,'limit,requested,scanned,failed,unreadable,unsigned,unknownPrograms,from,to')||w.limit!==60||!['requested','scanned','failed','unreadable','unsigned','unknownPrograms'].every(k=>count(w[k]))||w.scanned+w.failed+w.unreadable+w.unsigned!==w.requested||w.unknownPrograms>w.scanned)return null;
 // Bounds remain unknown in v1; observedAt is never substituted for chain time.
 if(w.from!==null||w.to!==null)return null;
 const notes=['recent_window_only','signing_wallet_only','past_activity_not_positions_or_approval','observed_at_is_read_time'];
 if(!Array.isArray(v.notes)||v.notes.length!==notes.length||v.notes.some((x:any,i:number)=>x!==notes[i]))return null;
 if(!Array.isArray(v.protocols)||v.protocols.length>2)return null;
 const protocols=new Set<string>(),provenance=new Map<string,{slot:number|null;blockTime:number|null}>();
 for(const row of v.protocols){
  if(!rec(row)||!exact(row,'protocol,positionStatus,evidence')||!['raydium','jupiter_v6'].includes(row.protocol)||protocols.has(row.protocol)||row.positionStatus!=='unavailable'||!Array.isArray(row.evidence)||!row.evidence.length||row.evidence.length>w.scanned)return null;
  protocols.add(row.protocol);const signatures=new Set<string>();
  for(const e of row.evidence){
   if(!rec(e)||!exact(e,'signature,slot,blockTime,programId,level')||typeof e.signature!=='string'||! /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(e.signature)||signatures.has(e.signature)||!['top','inner'].includes(e.level))return null;
   if(e.slot!==null&&(!Number.isSafeInteger(e.slot)||e.slot<0))return null;
   if(e.blockTime!==null&&(!Number.isSafeInteger(e.blockTime)||e.blockTime<0||e.blockTime>4102444800))return null;
   if(typeof e.programId!=='string'||!Object.hasOwn(RECOGNIZED_PROGRAMS,e.programId)||RECOGNIZED_PROGRAMS[e.programId as keyof typeof RECOGNIZED_PROGRAMS].protocol!==row.protocol)return null;
   const prior=provenance.get(e.signature);
   if(prior&&(prior.slot!==e.slot||prior.blockTime!==e.blockTime))return null;
   provenance.set(e.signature,{slot:e.slot,blockTime:e.blockTime});
   signatures.add(e.signature);
  }
 }
 if(provenance.size>w.scanned||w.scanned>provenance.size+w.unknownPrograms)return null;
 const partial=w.failed+w.unreadable+w.unsigned>0;
 const expected=partial?'partial':v.protocols.length?'activity':w.requested?'unknown':'empty';
 if(v.state!==expected)return null;
 return v as DiscoveryReport;
}
export function discoverySummary(r:DiscoveryReport):string {
 if(r.state==='empty')return 'No recent signatures returned in this bounded window.';
 if(r.state==='partial')return 'Partial window. Failed, unreadable or unsigned transactions were excluded.';
 if(r.state==='unknown')return 'No recognized invocation in the readable signing-wallet window. Other programs may be present.';
 return 'Historical program activity recognized. Current positions are unavailable.';
}
