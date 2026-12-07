// Seeker-exclusive access: Sign-in-with-Solana (SIWS) + Seeker Genesis Token.
//
// Follows Solana Mobile's seeker-genesis-token guidance:
//   1. The server issues the *whole* SIWS payload. Nonces are stateless and
//      HMAC-bound to their issue time, so issuing one writes nothing (no
//      storage to spam); a nonce is consumed only after a valid signature.
//   2. The verifying key is derived from the address being acted on, never
//      from the request body.
//   3. The SGT is looked up against that same address on mainnet, via
//      @solana-mobile/skr-genesis-token. RPC failure is a 503, never "not a
//      Seeker".
//   4. One trial per device: the trial is keyed by SGT *mint* with an atomic
//      put-if-absent, so a new wallet or a reinstall never restarts it.
//
// Nothing here builds, signs or submits a transaction. The only signature
// requested from the user is the SIWS message.

import { parseSignInMessage, verifySignIn } from "@solana/wallet-standard-util";
import { getBase58Encoder, address as toAddress, createSolanaRpc } from "@solana/kit";
import { getSeekerGenesisTokens } from "@solana-mobile/skr-genesis-token";
import { getPrimarySkrDomain } from "@solana-mobile/skr-domain";

import { sha256Hex } from "./auth.ts";

export const SIWS_TTL_MS = 5 * 60_000;
export const SESSION_MAX_MS = 30 * 24 * 3600_000;
export const DEFAULT_TRIAL_DAYS = 30;
/** The exact text the wallet displays. Duplicated in iris-mobile
 *  src/core/seeker.ts (SIGN_IN_STATEMENT); a test asserts they agree. */
export const STATEMENT = "Sign in to Iris with your Seeker. This proves you hold this wallet; it is not a transaction and costs nothing.";
// The public endpoint refuses requests from Cloudflare Workers (it 403s any
// request carrying the CF-Worker header, which the runtime always adds), so
// production needs SOLANA_RPC_URL (a keyed mainnet RPC, e.g. a Helius free key)
// as a Worker secret. The default only works off-Cloudflare (tests, scripts).
export const DEFAULT_RPC = "https://api.mainnet-beta.solana.com";

export interface SeekerStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
  /** Atomically store `value` unless `key` exists; returns the stored value. */
  putIfAbsent(key: string, value: string): Promise<string>;
  /** Atomically store `key` only while `guard` still holds `expected`.
   *  Returns whether the write happened. */
  putIfEquals(guard: string, expected: string, key: string, value: string): Promise<boolean>;
  /** Atomically delete `keys` only while `guard` still holds `expected`. */
  deleteIfEquals(guard: string, expected: string, keys: string[]): Promise<boolean>;
  /** Atomically add one to a counter row and return the new value. */
  increment(key: string): Promise<number>;
  /** ≤ `limit` rows at or after `prefix`, ordered by key. */
  list(prefix: string, limit: number): Promise<{ key: string; value: string }[]>;
  delete(keys: string[]): Promise<void>;
}

export const SWEEP_KEY = "maintenance:lastSweep";
const CONSENT_PREFIX = "consent:holdings:";
/** Consent rows checked per sweep. Two reads each, so a small slice keeps one
 *  minute's housekeeping cheap even with a backlog. */
const CONSENT_SWEEP = 25;

/** Holdings consent, one row per Seeker Genesis Token (see holdings.ts), bound
 *  to the session that granted it. It lives here because signing out revokes it. */
export const consentKey = (mint: string) => `${CONSENT_PREFIX}${mint}`;

const PERPS_CONSENT_PREFIX = "consent:perps:";
/** Perps consent (see perps.ts): its own row, never the holdings one, because
 *  the wallet goes to a different third party. Same lifecycle. */
export const perpsConsentKey = (mint: string) => `${PERPS_CONSENT_PREFIX}${mint}`;

const DISCOVERY_CONSENT_PREFIX = "consent:discovery:";
export const discoveryConsentKey = (mint: string) => `${DISCOVERY_CONSENT_PREFIX}${mint}`;

const PHOENIX_PERPS_CONSENT_PREFIX = "consent:perps-phoenix:";
/** Phoenix perps consent (see perps-phoenix-service.ts): a venue-namespaced
 *  row, so a historical Flash row (above) or an untagged row can never
 *  authorize a Phoenix read. Same session-bound lifecycle. */
export const phoenixPerpsConsentKey = (mint: string) => `${PHOENIX_PERPS_CONSENT_PREFIX}${mint}`;

/** The thing a limit is counted against: IPv4 as-is, IPv6 by its /64, since a
 *  single allocation holds 2^64 addresses and counting full addresses would
 *  let one host look like millions of callers. */
export function networkPrefix(ip: string): string {
  const clean = ip.replace(/%.*$/, "");
  if (!clean.includes(":")) return clean;
  const [head, tail] = clean.split("::");
  const h = head.split(":").filter((x) => x.length > 0);
  const t = (tail ?? "").split(":").filter((x) => x.length > 0);
  const hextets = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t];
  return `${hextets.slice(0, 4).map((x) => x.padStart(4, "0")).join(":")}::/64`;
}

const SWEEP_EVERY_MS = 60_000;
const SWEEP_LIMIT = 100;
const RATE_LIMIT_PER_MIN = 10;

/** `siws:used:<expiry, 8 hex secs><nonce>`. The expiry comes from the issue
 *  time inside the (already HMAC-verified) nonce: two nonce lifetimes. */
export function usedNonceKey(nonce: string): string {
  const issuedSec = parseInt(nonce.slice(0, 8), 16);
  const expiresSec = issuedSec + (2 * SIWS_TTL_MS) / 1000;
  return `siws:used:${expiresSec.toString(16).padStart(8, "0")}${nonce}`;
}

/** Fixed-window counter, per bucket and IP. Keeps an unauthenticated endpoint
 *  from turning into uncapped Helius spend or uncapped storage rows. */
export const rateKey = (bucket: string, id: string, nowMs: number): string =>
  `rate:${Math.floor(nowMs / 60_000).toString().padStart(9, "0")}:${bucket}:${id}`;

export async function rateLimit(store: SeekerStore, bucket: string, id: string, nowMs: number, limit = RATE_LIMIT_PER_MIN): Promise<boolean> {
  return (await store.increment(rateKey(bucket, id, nowMs))) <= limit;
}

/** Opportunistic housekeeping: expired single-use nonce markers, expired
 *  sessions, spent rate-limit rows. Bounded per call, runs at most once a
 *  minute, and never bigger than one slice however many rows pile up. */
export async function sweep(store: SeekerStore, nowMs: number): Promise<number> {
  const last = Number((await store.get(SWEEP_KEY)) ?? "0");
  if (nowMs - last < SWEEP_EVERY_MS) return 0;
  await store.put(SWEEP_KEY, String(nowMs));
  const stale: string[] = [];
  // Each prefix gets its own budget, so a backlog in one cannot starve another.
  // A used-nonce marker is keyed by the moment it stops mattering, so expiry is
  // exact rather than inferred from key order.
  for (const { key } of await store.list(`siws:used:`, SWEEP_LIMIT)) {
    const expires = parseInt(key.slice("siws:used:".length, "siws:used:".length + 8), 16);
    if (Number.isFinite(expires) && expires * 1000 <= nowMs) stale.push(key);
  }
  for (const { key, value } of await store.list("session:", Math.max(0, SWEEP_LIMIT - stale.length))) {
    try {
      if (Date.parse((JSON.parse(value) as Session).expiresAt) <= nowMs) stale.push(key);
    } catch {
      stale.push(key);
    }
  }
  const minute = Math.floor(nowMs / 60_000);
  for (const { key } of await store.list("rate:", SWEEP_LIMIT)) {
    const seen = Number(key.split(":")[1]);
    if (Number.isFinite(seen) && minute - seen > 5) stale.push(key);
  }
  // Consent rows are bound to the session that granted them. Once that session
  // is gone, expired, or no longer the device's current one, the row can never
  // be honoured again: it is dead weight, and it names a wallet. Holdings and
  // perps rows (historical Flash and Phoenix) each get their own slice.
  const consentRows: { prefix: string; key: string; value: string }[] = [];
  for (const prefix of [CONSENT_PREFIX, PERPS_CONSENT_PREFIX, PHOENIX_PERPS_CONSENT_PREFIX, DISCOVERY_CONSENT_PREFIX]) {
    for (const row of await store.list(prefix, CONSENT_SWEEP)) consentRows.push({ prefix, ...row });
  }
  for (const { prefix, key, value } of consentRows) {
    const mint = key.slice(prefix.length);
    let sessionId = "";
    try {
      sessionId = String((JSON.parse(value) as { session?: unknown }).session ?? "");
    } catch {
      stale.push(key);
      continue;
    }
    if (!sessionId) {
      stale.push(key);
      continue;
    }
    let live = false;
    try {
      const row = await store.get(`session:${sessionId}`);
      live = !!row && Date.parse((JSON.parse(row) as Session).expiresAt) > nowMs;
    } catch {
      live = false;
    }
    if (!live || (await store.get(`current:${mint}`)) !== sessionId) stale.push(key);
  }
  const deleted = Math.min(stale.length, 4 * SWEEP_LIMIT);
  if (deleted > 0) await store.delete(stale.slice(0, deleted));
  return deleted;
}

export interface SeekerEnv {
  SIWS_SECRET?: string;
  SOLANA_RPC_URL?: string;
  SEEKER_TRIAL_DAYS?: string;
}

export interface SiwsPayload {
  domain: string;
  uri: string;
  statement: string;
  version: "1";
  chainId: "solana:mainnet";
  nonce: string;
  issuedAt: string;
  expirationTime: string;
}

export interface SgtLookup {
  sgtMints(wallet: string): Promise<{ mint: string; memberNumber: string }[]>;
  primarySkr(wallet: string): Promise<string | null>;
}

export interface Trial {
  mint: string;
  memberNumber: string;
  startedAt: string;
  endsAt: string;
}

export interface Session {
  wallet: string;
  mint: string;
  expiresAt: string;
  trialEndsAt: string;
}

/** A session as a request sees it: the stored row plus the hash of its bearer
 *  token, which is what "this session, and no other" means everywhere that
 *  has to be decided (consent, sign-out, a fresh sign-in retiring an old one). */
export interface LiveSession extends Session {
  id: string;
}

export class SeekerError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

/** Which SIWS field a rejected message disagreed on. Field names only; the
 *  values stay out of logs. Uses the library's own parser, so it reads the
 *  message exactly the way the verifier does. */
export function mismatchField(issued: SiwsPayload, signedMessage: unknown): string {
  const msg = bytes(signedMessage, undefined, 1024);
  if (!msg) return "unreadable";
  const parsedInput = parseSignInMessage(msg);
  if (!parsedInput) return "unparseable";
  const parsed = parsedInput as unknown as Record<string, unknown>;
  const fields = ["domain", "statement", "uri", "version", "chainId", "nonce", "issuedAt", "expirationTime"] as const;
  for (const f of fields) if (parsed[f] !== issued[f]) return f;
  for (const f of ["notBefore", "requestId", "resources"] as const) if (parsed[f] !== undefined) return f;
  return "signature";
}

const enc = new TextEncoder();
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

async function hmacHex(secret: string, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(msg))));
}

function sameStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i += 1) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");

function requireSecret(env: SeekerEnv): string {
  const s = env.SIWS_SECRET ?? "";
  if (s.length < 32) throw new SeekerError(503, "SIGN_IN_NOT_CONFIGURED");
  return s;
}

function payloadFor(origin: string, nonce: string, issuedMs: number): SiwsPayload {
  return {
    domain: new URL(origin).host,
    uri: origin,
    statement: STATEMENT,
    version: "1",
    chainId: "solana:mainnet",
    nonce,
    issuedAt: iso(issuedMs),
    expirationTime: iso(issuedMs + SIWS_TTL_MS),
  };
}

/** Nonce = hex(issuedSec, 8) + 32 hex random + 32 hex HMAC. Alphanumeric, 72 chars. */
export async function issueSiws(env: SeekerEnv, origin: string, nowMs = Date.now()): Promise<SiwsPayload> {
  const secret = requireSecret(env);
  const issuedSec = Math.floor(nowMs / 1000);
  const rand = hex(crypto.getRandomValues(new Uint8Array(16)));
  const body = issuedSec.toString(16).padStart(8, "0") + rand;
  const mac = (await hmacHex(secret, `siws|${origin}|${body}`)).slice(0, 32);
  return payloadFor(origin, body + mac, issuedSec * 1000);
}

/** Rebuild the exact payload we issued from the nonce, or null if forged/expired. */
export async function payloadFromNonce(env: SeekerEnv, origin: string, nonce: unknown, nowMs = Date.now()): Promise<SiwsPayload | null> {
  const secret = requireSecret(env);
  if (typeof nonce !== "string" || !/^[0-9a-f]{72}$/.test(nonce)) return null;
  const body = nonce.slice(0, 40);
  const mac = (await hmacHex(secret, `siws|${origin}|${body}`)).slice(0, 32);
  if (!sameStr(mac, nonce.slice(40))) return null;
  const issuedMs = parseInt(body.slice(0, 8), 16) * 1000;
  if (issuedMs > nowMs + 30_000 || nowMs > issuedMs + SIWS_TTL_MS) return null;
  return payloadFor(origin, nonce, issuedMs);
}

function bytes(v: unknown, exact?: number, max = 4096): Uint8Array | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > max) return null;
  if (exact !== undefined && v.length !== exact) return null;
  if (!v.every((x) => Number.isInteger(x) && x >= 0 && x <= 255)) return null;
  return new Uint8Array(v);
}

/** SIWS check with the key derived from `address` (never taken from the client). */
export function verifySiws(issued: SiwsPayload, address: string, signature: unknown, signedMessage: unknown): boolean {
  const sig = bytes(signature, 64);
  // A real SIWS message is ~450 bytes; the cap keeps attacker-sized input from
  // making the library's parser work super-linearly.
  const msg = bytes(signedMessage, undefined, 1024);
  if (!sig || !msg) return false;
  let publicKey: Uint8Array;
  try {
    publicKey = new Uint8Array(getBase58Encoder().encode(address));
  } catch {
    return false;
  }
  if (publicKey.length !== 32) return false;
  try {
    return verifySignIn({ ...issued, address }, { account: { address, publicKey, chains: [], features: [] }, signature: sig, signedMessage: msg });
  } catch {
    return false;
  }
}

export function rpcLookup(env: SeekerEnv): SgtLookup {
  const rpc = createSolanaRpc(env.SOLANA_RPC_URL || DEFAULT_RPC);
  return {
    async sgtMints(wallet) {
      const tokens = await getSeekerGenesisTokens(rpc, toAddress(wallet), { abortSignal: AbortSignal.timeout(10_000) });
      return tokens.map((t) => ({ mint: String(t.mint), memberNumber: String(t.memberNumber) }));
    },
    async primarySkr(wallet) {
      return getPrimarySkrDomain(rpc, toAddress(wallet), { abortSignal: AbortSignal.timeout(5_000) });
    },
  };
}

function trialDays(env: SeekerEnv): number {
  const n = Number(env.SEEKER_TRIAL_DAYS ?? DEFAULT_TRIAL_DAYS);
  return Number.isFinite(n) && n > 0 && n <= 365 ? n : DEFAULT_TRIAL_DAYS;
}

export interface SignInResult {
  token: string;
  wallet: string;
  skr: string | null;
  trial: Trial;
  sessionExpiresAt: string;
  /** When this session was minted. Two sign-ins of the same wallet can share a
   *  trial end, so the app needs this to tell one sign-in from the next. */
  signedInAt: string;
}

export async function signIn(
  env: SeekerEnv,
  store: SeekerStore,
  lookup: SgtLookup,
  origin: string,
  body: unknown,
  nowMs = Date.now(),
): Promise<SignInResult> {
  if (!body || typeof body !== "object") throw new SeekerError(400, "BAD_REQUEST");
  const { address, nonce, signature, signedMessage } = body as Record<string, unknown>;
  if (typeof address !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) throw new SeekerError(400, "BAD_ADDRESS");

  const issued = await payloadFromNonce(env, origin, nonce, nowMs);
  if (!issued) throw new SeekerError(401, "NONCE_INVALID_OR_EXPIRED");
  if (!verifySiws(issued, address, signature, signedMessage)) {
    console.warn(JSON.stringify({ msg: "siws_signature_mismatch", field: mismatchField(issued, signedMessage) }));
    throw new SeekerError(401, "BAD_SIGNATURE");
  }
  // Single use. The marker is reserved in the Durable Object *before* the
  // token lookup, so one signed nonce costs at most one lookup however often
  // or however concurrently it is replayed. Its key is derived from the
  // nonce's own issue time, never from the clock at redemption, so every
  // replay lands on the same key. The prefix is when the marker stops
  // mattering; the cron sweep removes it after that.
  const marker = JSON.stringify({ at: nowMs, id: crypto.randomUUID() });
  if ((await store.putIfAbsent(usedNonceKey(nonce as string), marker)) !== marker) {
    throw new SeekerError(401, "NONCE_ALREADY_USED");
  }

  let sgts: { mint: string; memberNumber: string }[];
  try {
    sgts = await lookup.sgtMints(address);
  } catch (e) {
    console.warn(JSON.stringify({ msg: "sgt_lookup_failed", error: e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 300) : String(e).slice(0, 300) }));
    throw new SeekerError(503, "SOLANA_RPC_UNAVAILABLE");
  }
  if (sgts.length === 0) throw new SeekerError(403, "NO_SEEKER_GENESIS_TOKEN");

  // One trial per device. The first claim fixes its start; later sign-ins
  // (new wallet, reinstall) see the same window.
  const days = trialDays(env);
  let best: Trial | null = null;
  for (const s of sgts) {
    const fresh: Trial = { mint: s.mint, memberNumber: s.memberNumber, startedAt: iso(nowMs), endsAt: iso(nowMs + days * 86_400_000) };
    const stored = JSON.parse(await store.putIfAbsent(`trial:${s.mint}`, JSON.stringify(fresh))) as Trial;
    if (!best || Date.parse(stored.endsAt) > Date.parse(best.endsAt)) best = stored;
  }
  if (!best || Date.parse(best.endsAt) <= nowMs) throw new SeekerError(403, "TRIAL_ENDED");

  let skr: string | null = null;
  try {
    skr = await lookup.primarySkr(address);
  } catch {
    skr = null; // display nicety only; never blocks sign-in
  }

  const raw = crypto.getRandomValues(new Uint8Array(32));
  const token = btoa(String.fromCharCode(...raw)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const expiresMs = Math.min(Date.parse(best.endsAt), nowMs + SESSION_MAX_MS);
  const session: Session = { wallet: address, mint: best.mint, expiresAt: iso(expiresMs), trialEndsAt: best.endsAt };
  const hash = await sha256Hex(token);
  // One live session per wallet, not per Genesis Token: a wallet can hold more
  // than one SGT (a second device seeded from the same wallet), and a sign-in
  // on one of them has to end the others, or a sign-out would leave a session
  // behind that still reads the same wallet. Holdings consent is bound to the
  // session that granted it, so a fresh sign-in asks again rather than
  // inheriting it.
  const retire: string[] = [];
  for (const s of sgts) {
    const prev = await store.get(`current:${s.mint}`);
    if (prev) retire.push(`session:${prev}`);
    retire.push(consentKey(s.mint), perpsConsentKey(s.mint), phoenixPerpsConsentKey(s.mint), discoveryConsentKey(s.mint));
    if (s.mint !== best.mint) retire.push(`current:${s.mint}`);
  }
  if (retire.length) await store.delete(retire);
  await store.put(`current:${best.mint}`, hash);
  await store.put(`session:${hash}`, JSON.stringify(session));
  return { token, wallet: address, skr, trial: best, sessionExpiresAt: session.expiresAt, signedInAt: iso(nowMs) };
}

/** Ends the session behind this bearer and, when it is the device's current
 *  session, withdraws holdings and perps consent with it: signing out means Iris stops
 *  reading that wallet. The check and the delete are one atomic step, so a
 *  fresh sign-in that lands in between keeps its session. Idempotent; an
 *  unknown token is a no-op. */
export async function signOut(store: SeekerStore, header: string | null): Promise<boolean> {
  const m = header ? /^Bearer ([A-Za-z0-9_-]{24,128})$/.exec(header) : null;
  if (!m) return false;
  const hash = await sha256Hex(m[1]);
  const raw = await store.get(`session:${hash}`);
  if (!raw) return false;
  try {
    const s = JSON.parse(raw) as Session;
    await store.deleteIfEquals(`current:${s.mint}`, hash, [`current:${s.mint}`, consentKey(s.mint), perpsConsentKey(s.mint), phoenixPerpsConsentKey(s.mint), discoveryConsentKey(s.mint)]);
  } catch {
    // An unreadable row is deleted all the same.
  }
  await store.delete([`session:${hash}`]);
  return true;
}

/** Bearer → live session, or null. Expiry is checked on every request, and so
 *  is currency: signing in again on the same device retires the previous
 *  session even if two sign-ins raced and left an orphan behind. */
export async function sessionFor(store: SeekerStore, header: string | null, nowMs = Date.now()): Promise<LiveSession | null> {
  const m = header ? /^Bearer ([A-Za-z0-9_-]{24,128})$/.exec(header) : null;
  if (!m) return null;
  const hash = await sha256Hex(m[1]);
  const raw = await store.get(`session:${hash}`);
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as Session;
    if (!(Date.parse(s.expiresAt) > nowMs)) return null;
    return (await store.get(`current:${s.mint}`)) === hash ? { ...s, id: hash } : null;
  } catch {
    return null;
  }
}
