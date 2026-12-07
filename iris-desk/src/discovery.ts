// Historical program recognition only. No balances, trade decoding or position adapter.
import { SeekerError, rateLimit, discoveryConsentKey, type LiveSession, type SeekerStore } from './seeker.ts';
import type { HistoryReader, RawTx } from './review.ts';
const rec = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x);
const address = (x: unknown): x is string => typeof x === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const signatureOK = (x: unknown): x is string => typeof x === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(x);
const nat = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;
export interface InvocationEvidence { signers: string[]; slot: number | null; invocations: { programId: string; level: 'top' | 'inner' }[] }
/** Missing metadata invalidates discovery alone; financial review remains compatible. */
export function invocationEvidence(raw: unknown, signature: string): InvocationEvidence | undefined {
 if (!rec(raw) || !rec(raw.transaction) || !rec(raw.transaction.message) || !rec(raw.meta)) return;
 const tx = raw.transaction, msg = tx.message, meta = raw.meta;
 if (!Object.hasOwn(meta, "err")) return;
 if (!signatureOK(signature) || !Array.isArray(tx.signatures) || tx.signatures.length < 1 || tx.signatures.length > 64 || tx.signatures[0] !== signature || !tx.signatures.every(signatureOK)) return;
 if (!Array.isArray(msg.accountKeys) || !msg.accountKeys.length || msg.accountKeys.length > 256) return;
 const keys = msg.accountKeys.map((k: any) => typeof k === 'string' ? k : rec(k) ? k.pubkey : null);
 if (!keys.every(address) || (raw.slot !== undefined && !nat(raw.slot))) return;
 let signers: string[];
 if (msg.accountKeys.every((k: any) => rec(k) && typeof k.signer === 'boolean')) signers = msg.accountKeys.filter((k: any) => k.signer).map((k: any) => k.pubkey);
 else if (msg.accountKeys.every((k: any) => typeof k === 'string') && rec(msg.header) && nat(msg.header.numRequiredSignatures) && msg.header.numRequiredSignatures <= keys.length) signers = keys.slice(0, msg.header.numRequiredSignatures);
 else return;
 if (signers.length !== tx.signatures.length) return;
 if (!Array.isArray(msg.instructions) || !msg.instructions.length || msg.instructions.length > 256) return;
 const invocations: InvocationEvidence['invocations'] = [];
 const add = (xs: unknown, level: 'top' | 'inner') => {
  if (!Array.isArray(xs) || xs.length > 256) return false;
  for (const i of xs) {
   if (!rec(i)) return false;
   const p = i.programId !== undefined ? i.programId : nat(i.programIdIndex) && i.programIdIndex < keys.length ? keys[i.programIdIndex] : null;
   if (!address(p) || invocations.length >= 1024) return false;
   invocations.push({programId: p, level});
  } return true;
 };
 if (!add(msg.instructions, 'top')) return;
 if (meta.innerInstructions != null) {
  if (!Array.isArray(meta.innerInstructions) || meta.innerInstructions.length > 256) return;
  const seen = new Set<number>();
  for (const group of meta.innerInstructions) {
   if (!rec(group) || !nat(group.index) || group.index >= msg.instructions.length || seen.has(group.index) || !add(group.instructions, 'inner')) return;
   seen.add(group.index);
  }
 }
 return {signers, slot: raw.slot ?? null, invocations};
}
export const DISCOVERY_SCOPE = 'wallet_activity_v1' as const;
export interface DiscoveryEnv { DISCOVERY_ENABLED?: string; DISCOVERY_LOOKUPS_PER_MIN?: string }
const denied = () => new SeekerError(403, 'DISCOVERY_CONSENT_REQUIRED');
async function discoveryGeneration(store: SeekerStore, s: LiveSession): Promise<string | null> {
 if (await store.get(`current:${s.mint}`) !== s.id) return null;
 try { const r = JSON.parse(await store.get(discoveryConsentKey(s.mint)) ?? 'null'); return r?.scope === DISCOVERY_SCOPE && r?.version === 1 && r?.session === s.id && r?.wallet === s.wallet && typeof r.generation === 'string' ? r.generation : null; } catch { return null; }
}
export async function hasDiscoveryConsent(store: SeekerStore, s: LiveSession): Promise<boolean> {
 return (await discoveryGeneration(store,s)) !== null;
}
export async function setDiscoveryConsent(env: DiscoveryEnv, store: SeekerStore, s: LiveSession, body: unknown, now = Date.now()) {
 if (!rec(body) || typeof body.granted !== 'boolean' || body.scope !== DISCOVERY_SCOPE || Object.keys(body).some(k => !['granted','scope'].includes(k))) throw new SeekerError(400,'BAD_REQUEST');
 const key = discoveryConsentKey(s.mint), current = `current:${s.mint}`;
 if (!body.granted) await store.deleteIfEquals(current,s.id,[key]);
 else {
  if (env.DISCOVERY_ENABLED !== 'true') throw new SeekerError(503,'DISCOVERY_DISABLED');
  if (!await rateLimit(store,'discovery-consent',s.mint,now)) throw new SeekerError(429,'RATE_LIMITED');
  if (!await store.putIfEquals(current,s.id,key,JSON.stringify({scope:DISCOVERY_SCOPE,version:1,wallet:s.wallet,session:s.id,generation:crypto.randomUUID()}))) throw new SeekerError(401,'UNAUTHORIZED');
 }
 return {discoveryConsent:body.granted,discoveryConsentScope:DISCOVERY_SCOPE};
}
export interface DiscoveryReport {
 kind: 'iris_discovery'; schemaVersion: 1; scope: typeof DISCOVERY_SCOPE; observedAt: string;
 state: 'empty' | 'activity' | 'unknown' | 'partial'; positionStatus: 'unavailable';
 window: { limit: 60; requested: number; scanned: number; failed: number; unreadable: number; unsigned: number; unknownPrograms: number; from: string | null; to: string | null };
 notes: ['recent_window_only','signing_wallet_only','past_activity_not_positions_or_approval','observed_at_is_read_time'];
 protocols: { protocol: 'raydium' | 'jupiter_v6'; positionStatus: 'unavailable'; evidence: {signature: string; slot: number | null; blockTime: number | null; programId: string; level: 'top' | 'inner'}[] }[];
}
export const PROGRAMS = [
 {id:'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C', protocol:'raydium', label:'Raydium CPMM', sourceUrl:'https://docs.raydium.io/raydium/protocol/developers/addresses'},
 {id:'675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8', protocol:'raydium', label:'Raydium legacy AMM v4', sourceUrl:'https://docs.raydium.io/raydium/protocol/developers/addresses'},
 {id:'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK', protocol:'raydium', label:'Raydium CLMM', sourceUrl:'https://docs.raydium.io/raydium/protocol/developers/addresses'},
 {id:'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4', protocol:'jupiter_v6', label:'Jupiter v6 route program', sourceUrl:'https://developers.jup.ag/docs/api-reference/swap/v1/swap-instructions'},
].map(p => ({...p,observedDate:'2026-12-06',status:'activity_only',positionIntegration:'unavailable',approval:'not_claimed'})) as readonly {id:string;protocol:'raydium'|'jupiter_v6';label:string;sourceUrl:string;observedDate:string;status:string;positionIntegration:string;approval:string}[];
export async function discoveryFor(env: DiscoveryEnv, store: SeekerStore, s: LiveSession, source: HistoryReader, now = Date.now()): Promise<DiscoveryReport> {
 const generation = await discoveryGeneration(store,s);
 if (!generation) throw denied();
 if (env.DISCOVERY_ENABLED !== 'true') throw new SeekerError(503,'DISCOVERY_DISABLED');
 const configured = env.DISCOVERY_LOOKUPS_PER_MIN ?? '2';
 const limit = /^\d+$/.test(configured) ? Math.min(2,Number(configured)) : 0;
 if (limit <= 0) throw new SeekerError(429,'RATE_LIMITED');
 if (!await rateLimit(store,'discovery-all','all',now,limit) || !await rateLimit(store,'discovery',s.mint,now,2)) throw new SeekerError(429,'RATE_LIMITED');
 if (!generation || await discoveryGeneration(store,s) !== generation) throw denied();
 let history;
 try { history = await source.transactions(s.wallet,60); } catch { if (!generation || await discoveryGeneration(store,s) !== generation) throw denied(); throw new SeekerError(503,'DISCOVERY_UNAVAILABLE'); }
 if (!generation || await discoveryGeneration(store,s) !== generation) throw denied();
 if (!nat(history.requested) || history.requested > 60 || !nat(history.failed) || history.failed > history.requested || !Array.isArray(history.txs) || history.txs.length > 60) throw new SeekerError(502,'DISCOVERY_BAD_RESPONSE');
 const w: DiscoveryReport['window'] = {limit:60,requested:history.requested,failed:history.failed,scanned:0,unreadable:0,unsigned:0,unknownPrograms:0,from:null,to:null};
 const protocols: DiscoveryReport['protocols'] = [], seen = new Set<string>();
 let unique = 0;
 for (const tx of history.txs) {
  if (!signatureOK(tx.signature)) continue;
  if (seen.has(tx.signature)) continue;
  seen.add(tx.signature); unique++;
  if (unique + history.failed > history.requested) throw new SeekerError(502,'DISCOVERY_BAD_RESPONSE');
  if (tx.err != null) { w.failed++; continue; }
  const e = tx.discovery;
  if (!e) { w.unreadable++; continue; }
  if (!e.signers.includes(s.wallet)) { w.unsigned++; continue; }
  w.scanned++;
  const matched = new Set<string>(); let unknown = false;
  for (const invocation of e.invocations) {
   const program = PROGRAMS.find(p => p.id === invocation.programId);
   if (!program) { unknown = true; continue; }
   // One evidence row per signature/protocol. Prefer top-level over inner.
   if (matched.has(program.protocol)) continue;
   matched.add(program.protocol);
   let row = protocols.find(p => p.protocol === program.protocol);
   if (!row) { row = {protocol:program.protocol,positionStatus:'unavailable',evidence:[]}; protocols.push(row); }
   row.evidence.push({signature:tx.signature,slot:e.slot,blockTime:tx.blockTime,programId:program.id,level:invocation.level});
  }
  if (unknown) w.unknownPrograms++;
 }
 w.unreadable += Math.max(0,history.requested-history.failed-unique);
 const partial = w.unreadable + w.failed + w.unsigned > 0;
 return {kind:'iris_discovery',schemaVersion:1,scope:DISCOVERY_SCOPE,observedAt:new Date(now).toISOString(),state:partial?'partial':protocols.length?'activity':w.requested?'unknown':'empty',positionStatus:'unavailable',window:w,notes:['recent_window_only','signing_wallet_only','past_activity_not_positions_or_approval','observed_at_is_read_time'],protocols};
}
