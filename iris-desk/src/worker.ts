import { discoveryFor, hasDiscoveryConsent, setDiscoveryConsent, DISCOVERY_SCOPE, type DiscoveryEnv } from "./discovery.ts";
// iris-desk-staging Worker.
//
//   GET /v1/board   tester bearer token required; the latest assembled board
//   GET /v1/health  per-source health only, no market data
//   GET /connect    static page that hands a tester token (kept in the URL
//                   fragment, never sent to the server) to the Seeker app
//   POST /v1/auth/nonce   server-issued Sign-in-with-Solana payload
//   POST /v1/auth/seeker  signed payload -> Seeker Genesis Token check -> session
//   GET  /v1/me           who this bearer is (tester or Seeker trial)
//   POST /v1/auth/signout ends a Seeker session and withdraws holdings + perps consent
//   GET  /v1/holdings     Seeker only, opt-in: the session wallet's balances,
//                         priced; refused without consent, before any lookup
//   POST /v1/holdings/consent  {"granted": true|false}
//   GET  /v1/review       Seeker only, opt-in: the session wallet's recent
//                         trading in SOL terms with a trader-type verdict;
//                         same consent as holdings, refused before any RPC
//   GET  /v1/perp         Seeker only, opt-in, off unless PERPS_ENABLED="true":
//                         schema-v2 read-only Phoenix envelope for the session
//                         wallet, only through an explicitly injected source
//                         (PERPS_PHOENIX); its own venue-bound consent, refused
//                         before any provider call
//   POST /v1/perp/consent {"granted": true, "venue": "phoenix"} | {"granted": false}
//   GET  /v1/history      tester or Seeker: SOL 7-day daily moves from
//                         CoinGecko, shared 1h cache, <= 1 outbound call/min
//   cron */2        refresh fast sources + the most overdue slow source

import { authorize } from "./auth.ts";
import { DEFAULT_RPC, issueSiws, networkPrefix, rateLimit, rpcLookup, sessionFor, signIn, signOut, sweep, SeekerError, type LiveSession, type SeekerStore, type SgtLookup } from "./seeker.ts";
import { dexPriceReader, hasConsent, holdingsFor, rpcChainReader, setConsent, type HoldingsSources } from "./holdings.ts";
import { dexNameReader, reviewFor, rpcHistoryReader, type ReviewSources } from "./review.ts";
import { hasPhoenixConsent, phoenixPerpsFor, PHOENIX_VENUE, setPhoenixConsent, type PhoenixServiceConfig } from "./perps-phoenix-service.ts";
import { coingeckoConfig, coingeckoReader, historyFor, type HistorySource } from "./history.ts";

// Minimal structural types for the Workers runtime, so this module also
// type-checks and runs under Node tests.
interface DurableObjectNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): unknown;
}
interface WaitCtx {
  waitUntil(p: Promise<unknown>): void;
}
import { FAST, FEEDS, USER_AGENT, combine, dueSlowFeed, parseFeed, type FeedName, type FeedOptions, type Parsed, type RawFeed } from "./board.ts";
import type { Board, CalendarEvent } from "./types.ts";

export interface Store extends SeekerStore {}

export interface Env {
  DESK?: DurableObjectNamespace;
  /** Test seam: a plain key-value store standing in for the Durable Object. */
  BOARD?: Store;
  TESTER_TOKEN_HASHES?: string;
  BLS_API_KEY?: string;
  /** >= 32 chars; signs stateless SIWS nonces. Unset = Seeker sign-in disabled. */
  SIWS_SECRET?: string;
  /** Mainnet RPC for the SGT check. Defaults to the public endpoint. */
  SOLANA_RPC_URL?: string;
  SEEKER_TRIAL_DAYS?: string;
  /** Cap on Solana token lookups per minute across every caller. */
  SEEKER_LOOKUPS_PER_MIN?: string;
  /** Test seam for the on-chain lookups. */
  SEEKER_LOOKUP?: SgtLookup;
  /** Cap on holdings reads per minute across every caller. */
  HOLDINGS_LOOKUPS_PER_MIN?: string;
  /** Test seam for the holdings reads (chain + prices). */
  HOLDINGS_SOURCES?: HoldingsSources;
  /** Cap on trader reviews per minute across every caller. */
  DISCOVERY_ENABLED?: string;
  DISCOVERY_LOOKUPS_PER_MIN?: string;
  DISCOVERY_HISTORY?: import("./review.ts").HistoryReader;
  REVIEW_LOOKUPS_PER_MIN?: string;
  /** Test seam for the trader review (transaction history + token names). */
  REVIEW_SOURCES?: ReviewSources;
  /** Exactly "true" turns the perps read on. Unset = off. */
  PERPS_ENABLED?: string;
  /** Trusted, explicitly injected Phoenix source (fetchImpl + symbol pin +
   *  wire profile, all required). No default: unset means the enabled route
   *  fails with PERPS_SOURCE_NOT_CONFIGURED and makes no outbound call. A
   *  deployment var cannot carry a function, so this is a test seam only. */
  PERPS_PHOENIX?: PhoenixServiceConfig;
  /** Optional CoinGecko key (server secret). At most one of the two. */
  COINGECKO_DEMO_API_KEY?: string;
  COINGECKO_PRO_API_KEY?: string;
  /** Test seam for the CoinGecko read. */
  HISTORY_SOURCE?: HistorySource;
}

const MAX_AUTH_BODY = 16_384;
const DEFAULT_LOOKUPS_PER_MIN = 120;

type Access = { kind: "tester" } | ({ kind: "seeker_trial" } & LiveSession);

async function accessFor(request: Request, env: Env, store: Store): Promise<Access | null> {
  const header = request.headers.get("authorization");
  if (await authorize(header, env.TESTER_TOKEN_HASHES)) return { kind: "tester" };
  const s = await sessionFor(store, header);
  return s ? { kind: "seeker_trial", ...s } : null;
}

function unauthorized(): Response {
  return new Response(JSON.stringify({ error: "UNAUTHORIZED" }), {
    status: 401,
    headers: { "content-type": "application/json", "www-authenticate": "Bearer", ...SECURITY_HEADERS },
  });
}

/** Reads at most MAX_AUTH_BODY bytes, counting as it goes: a chunked body with
 *  no content-length must not be buffered whole before being refused. */
async function readAuthBody(request: Request): Promise<unknown> {
  const len = Number(request.headers.get("content-length") ?? "0");
  if (len > MAX_AUTH_BODY) throw new SeekerError(413, "TOO_LARGE");
  const reader = request.body?.getReader();
  if (!reader) throw new SeekerError(400, "BAD_REQUEST");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_AUTH_BODY) {
      await reader.cancel().catch(() => {});
      throw new SeekerError(413, "TOO_LARGE");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new SeekerError(400, "BAD_REQUEST");
  }
}

export const BOARD_KEY = "board:v2";
const SEEN_EVENTS_KEY = "calendar:seen";
const MAX_BODY_BYTES = 1_000_000;
const FETCH_TIMEOUT_MS = 8_000;
// home.treasury.gov is slow to start streaming its CSV; fetch waits do not
// count toward Worker CPU time.
const SLOW_SOURCE_TIMEOUT_MS: Partial<Record<FeedName, number>> = { treasury: 25_000, fomc: 15_000, blsCalendar: 15_000, ecb: 20_000, sec: 15_000 };
const KEEP_EVENTS_MS = 48 * 3600_000;
const RETRY_MS = 6 * 60_000;

function storeFor(env: Env): Store {
  if (env.BOARD) return env.BOARD;
  if (!env.DESK) throw new Error("NO_STORE");
  return env.DESK.get(env.DESK.idFromName("desk-v2")) as unknown as Store;
}

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
  "strict-transport-security": "max-age=31536000",
};

function json(body: unknown, status = 200): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...SECURITY_HEADERS },
  });
}

const CONNECT_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Connect Iris</title><style>body{font:16px system-ui,sans-serif;background:#0E0B1A;color:#EEEAF8;margin:0;padding:32px}
a.b{display:inline-block;background:#8B6CF0;color:#fff;padding:14px 20px;border-radius:12px;text-decoration:none;font-weight:700}
p{color:#A79FC2;max-width:34em}</style></head><body><h1>IRIS</h1>
<p>Open this page on your Seeker to connect the Iris staging app. Your access code stays on this device.</p>
<p><a class="b" id="go" href="#">Open in Iris</a></p><p id="m"></p>
<script>var t=(location.hash.match(/[#&]t=([A-Za-z0-9_-]{24,128})/)||[])[1];var g=document.getElementById('go');
if(t){g.href='iris://connect?t='+t;}else{g.style.display='none';document.getElementById('m').textContent='This link has no access code.';}</script>
</body></html>`;

async function fetchFeed(feed: FeedName, nowMs: number, opts: FeedOptions): Promise<RawFeed> {
  const at = new Date(Math.floor(Date.now() / 1000) * 1000).toISOString().replace(".000Z", "Z");
  const spec = FEEDS[feed];
  try {
    const bodies: Record<string, string> = {};
    for (const r of spec.requests(nowMs, opts)) {
      const init: RequestInit = { ...(r.init ?? {}), signal: AbortSignal.timeout(SLOW_SOURCE_TIMEOUT_MS[feed] ?? FETCH_TIMEOUT_MS), redirect: "manual" };
      init.headers = { "user-agent": USER_AGENT, accept: "*/*", ...((r.init?.headers as Record<string, string>) ?? {}) };
      const res = await fetch(r.url, init);
      // Workers only support "follow" | "manual"; treat any redirect as a failure
      // rather than silently following it to a different host.
      if (res.status >= 300 && res.status < 400) return { ok: false, error: `UPSTREAM_REDIRECT ${res.status}`, at };
      if (!res.ok) return { ok: false, error: `UPSTREAM_HTTP ${res.status}`, at };
      const len = Number(res.headers.get("content-length") ?? "0");
      if (len > MAX_BODY_BYTES) return { ok: false, error: "UPSTREAM_TOO_LARGE", at };
      const text = await res.text();
      if (text.length > MAX_BODY_BYTES) return { ok: false, error: "UPSTREAM_TOO_LARGE", at };
      bodies[r.key] = text;
    }
    return { ok: true, body: spec.combine(bodies), at };
  } catch (e) {
    const timeout = e instanceof Error && e.name === "TimeoutError";
    if (!timeout) console.warn(JSON.stringify({ msg: "fetch_failed", feed, error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) }));
    return { ok: false, error: timeout ? "UPSTREAM_TIMEOUT" : "UPSTREAM_NETWORK", at };
  }
}

async function readJson<T>(store: Store, key: string): Promise<T | null> {
  const raw = await store.get(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/** One collection run. Exported for local smoke tests. */
export async function collect(env: Env, nowMs = Date.now()): Promise<Board> {
  const store = storeFor(env);
  const lastAt = (await readJson<Partial<Record<FeedName, number>>>(store, "feeds:lastAt")) ?? {};
  const slow = dueSlowFeed(lastAt, nowMs);
  const run: FeedName[] = slow ? [...FAST, slow] : [...FAST];

  const fresh = await Promise.all(run.map(async (f) => [f, parseFeed(f, await fetchFeed(f, nowMs, { blsKey: env.BLS_API_KEY }), nowMs)] as const));
  for (const [f, parsed] of fresh) {
    // A failed slow source becomes due again in RETRY_MS, not a full interval.
    lastAt[f] = parsed.ok ? nowMs : Math.min(nowMs, nowMs - FEEDS[f].everyMs + RETRY_MS);
    const prev = await readJson<Parsed>(store, `feed:${f}`);
    // Keep the last good data but record the failure, so a blip degrades
    // freshness instead of blanking the board.
    const stored: Parsed = parsed.ok || !prev?.ok ? parsed : { ...prev, ok: true, error: undefined };
    const status = parsed.ok ? { ok: true, at: parsed.at } : { ok: false, at: parsed.at, error: parsed.error };
    await store.put(`feed:${f}`, JSON.stringify(stored));
    await store.put(`feedStatus:${f}`, JSON.stringify(status));
  }
  await store.put("feeds:lastAt", JSON.stringify(lastAt));

  const names = Object.keys(FEEDS) as FeedName[];
  const parsed: Parsed[] = [];
  for (const f of names) {
    const p = await readJson<Parsed>(store, `feed:${f}`);
    const s = await readJson<{ ok: boolean; at: string; error?: string }>(store, `feedStatus:${f}`);
    if (!p) continue;
    // Health reflects the most recent attempt; data reflects the last success.
    parsed.push(s && !s.ok ? { ...p, ok: p.ok, error: s.error } : p);
  }

  const seen = ((await readJson<CalendarEvent[]>(store, SEEN_EVENTS_KEY)) ?? []).filter((e) => nowMs - Date.parse(e.at) <= KEEP_EVENTS_MS);
  const upcoming = parsed.flatMap((p) => p.calendar);
  const merged = [...new Map([...seen, ...upcoming].map((e) => [e.id, e])).values()];
  await store.put(SEEN_EVENTS_KEY, JSON.stringify(merged));
  const recent = merged.filter((e) => Date.parse(e.at) <= nowMs);

  const board = combine(parsed, nowMs, recent);
  // Mark sources whose latest attempt failed even though older data is shown.
  board.sources = board.sources.map((s) => {
    const failed = parsed.find((p) => p.source === s.source && p.error);
    return failed ? { ...s, ok: false, error: failed.error } : s;
  });
  await store.put(BOARD_KEY, JSON.stringify(board));
  return board;
}

export default {
  async fetch(request: Request, env: Env, _ctx: unknown): Promise<Response> {
    const url = new URL(request.url);
    const routes: Record<string, string> = {
      "/v1/board": "GET",
      "/v1/health": "GET",
      "/connect": "GET",
      "/v1/me": "GET",
      "/v1/discovery": "GET",
      "/v1/discovery/consent": "POST",
      "/v1/auth/nonce": "POST",
      "/v1/auth/seeker": "POST",
      "/v1/auth/signout": "POST",
      "/v1/holdings": "GET",
      "/v1/holdings/consent": "POST",
      "/v1/review": "GET",
      "/v1/perp": "GET",
      "/v1/perp/consent": "POST",
      "/v1/history": "GET",
    };
    const method = routes[url.pathname];
    if (!method) return json({ error: "NOT_FOUND" }, 404);
    if (request.method !== method) return new Response(null, { status: 405, headers: { allow: method, ...SECURITY_HEADERS } });

    if (url.pathname === "/connect") {
      return new Response(CONNECT_HTML, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
          ...SECURITY_HEADERS,
        },
      });
    }

    const store = storeFor(env);
    if (url.pathname === "/v1/health") {
      const board = await readJson<Board>(store, BOARD_KEY);
      return json({ status: board ? "ok" : "warming_up", generatedAt: board?.generatedAt ?? null, sources: board?.sources ?? [] });
    }

    if (url.pathname === "/v1/auth/signout") {
      // No external call and nothing to spend, so no limiter: at worst a
      // forged token costs one storage read.
      return json({ signedOut: await signOut(store, request.headers.get("authorization")) });
    }

    if (url.pathname.startsWith("/v1/auth/")) {
      try {
        const ip = networkPrefix(request.headers.get("cf-connecting-ip") ?? "unknown");
        if (url.pathname === "/v1/auth/nonce") return json(await issueSiws(env, url.origin));
        // Bounded before any signature work, so a script can't turn this
        // endpoint into uncapped Helius spend: per caller, then across all
        // callers, because many addresses defeat a per-address limit.
        const now = Date.now();
        if (!(await rateLimit(store, "signin", ip, now))) return json({ error: "RATE_LIMITED" }, 429);
        const lookupsPerMin = Number(env.SEEKER_LOOKUPS_PER_MIN ?? DEFAULT_LOOKUPS_PER_MIN);
        if (!(await rateLimit(store, "lookups", "all", now, lookupsPerMin))) return json({ error: "RATE_LIMITED" }, 429);
        const body = await readAuthBody(request);
        const r = await signIn(env, store, env.SEEKER_LOOKUP ?? rpcLookup(env), url.origin, body);
        // No address or member number: both identify a person on a public
        // chain, and logs outlive the trial.
        console.log(JSON.stringify({ msg: "seeker_sign_in" }));
        return json(r);
      } catch (e) {
        if (e instanceof SeekerError) return json({ error: e.code }, e.status);
        console.error(JSON.stringify({ msg: "auth_failed", error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) }));
        return json({ error: "INTERNAL" }, 500);
      }
    }

    const access = await accessFor(request, env, store);
    if (!access) return unauthorized();
    if (url.pathname === "/v1/me") {
      return json(
        access.kind === "tester"
          ? { access: "tester" }
          : {
              access: "seeker_trial",
              wallet: access.wallet,
              sgtMint: access.mint,
              trialEndsAt: access.trialEndsAt,
              sessionExpiresAt: access.expiresAt,
              discoveryConsent: await hasDiscoveryConsent(store, access),
              discoveryConsentScope: DISCOVERY_SCOPE,
              holdingsConsent: await hasConsent(store, access),
              // The boolean is about Phoenix only; the venue says so explicitly.
              perpsConsent: await hasPhoenixConsent(store, access),
              perpsConsentVenue: PHOENIX_VENUE,
            },
      );
    }
    if (url.pathname === "/v1/discovery" || url.pathname === "/v1/discovery/consent") {
      if (access.kind !== "seeker_trial") return json({error:"SEEKER_ONLY"},403);
      try {
        if (url.search) throw new SeekerError(400,"BAD_REQUEST");
        if (url.pathname.endsWith("/consent")) return json(await setDiscoveryConsent(env,store,access,await readAuthBody(request)));
        // No default public RPC fallback for discovery.
        const source = env.DISCOVERY_HISTORY ?? {transactions: async (wallet: string, limit: number) => {
          if (!env.SOLANA_RPC_URL) throw new SeekerError(503,"DISCOVERY_UNAVAILABLE");
          return rpcHistoryReader(env.SOLANA_RPC_URL, fetch, true).transactions(wallet,limit);
        }};
        return json(await discoveryFor(env,store,access,source));
      } catch (e) {
        return e instanceof SeekerError ? json({error:e.code},e.status) : json({error:"DISCOVERY_UNAVAILABLE"},503);
      }
    }
    if (url.pathname.startsWith("/v1/holdings")) {
      if (access.kind !== "seeker_trial") return json({ error: "SEEKER_ONLY" }, 403);
      try {
        if (url.pathname === "/v1/holdings/consent") return json(await setConsent(store, access, await readAuthBody(request)));
        const started = Date.now();
        // Only the session's wallet is ever read; the request names no address.
        const report = await holdingsFor(env, store, access, env.HOLDINGS_SOURCES ?? { chain: rpcChainReader(env.SOLANA_RPC_URL || DEFAULT_RPC), prices: dexPriceReader() });
        // Timing only: no wallet, mint, amount or count.
        console.log(JSON.stringify({ msg: "holdings_read", ms: Date.now() - started, prices: report.sources.find((s) => s.source === "dexscreener")?.ok ?? false }));
        return json(report);
      } catch (e) {
        if (e instanceof SeekerError) return json({ error: e.code }, e.status);
        console.error(JSON.stringify({ msg: "holdings_failed", error: e instanceof Error ? e.name : "unknown" }));
        return json({ error: "INTERNAL" }, 500);
      }
    }
    if (url.pathname === "/v1/review") {
      if (access.kind !== "seeker_trial") return json({ error: "SEEKER_ONLY" }, 403);
      try {
        const started = Date.now();
        // Only the session's wallet is ever read; the request names no address.
        const report = await reviewFor(env, store, access, env.REVIEW_SOURCES ?? { history: rpcHistoryReader(env.SOLANA_RPC_URL || DEFAULT_RPC), names: dexNameReader() });
        // Timing and the window size only: no wallet, mint or amount.
        console.log(JSON.stringify({ msg: "review_read", ms: Date.now() - started, scanned: report.window.scanned }));
        return json(report);
      } catch (e) {
        if (e instanceof SeekerError) return json({ error: e.code }, e.status);
        console.error(JSON.stringify({ msg: "review_failed", error: e instanceof Error ? e.name : "unknown" }));
        return json({ error: "INTERNAL" }, 500);
      }
    }
    if (url.pathname === "/v1/perp" || url.pathname === "/v1/perp/consent") {
      if (access.kind !== "seeker_trial") return json({ error: "SEEKER_ONLY" }, 403);
      try {
        if (url.pathname === "/v1/perp/consent") return json(await setPhoenixConsent(env, store, access, await readAuthBody(request)));
        const started = Date.now();
        // Only the session's wallet is ever read; the request names no owner.
        // There is no fallback source: no Flash reader, no global fetch.
        const report = await phoenixPerpsFor(env, store, access);
        // Timing only: no wallet, market, amount, count or state.
        console.log(JSON.stringify({ msg: "perps_read", venue: PHOENIX_VENUE, ms: Date.now() - started }));
        return json(report);
      } catch (e) {
        if (e instanceof SeekerError) return json({ error: e.code }, e.status);
        console.error(JSON.stringify({ msg: "perps_failed", error: e instanceof Error ? e.name : "unknown" }));
        return json({ error: "INTERNAL" }, 500);
      }
    }
    if (url.pathname === "/v1/history") {
      try {
        // Config first: two keys, or a malformed one, refuse before any fetch.
        const src = env.HISTORY_SOURCE ?? coingeckoReader(coingeckoConfig(env));
        return json(await historyFor(store, src));
      } catch (e) {
        if (e instanceof SeekerError) return json({ error: e.code }, e.status);
        console.error(JSON.stringify({ msg: "history_failed", error: e instanceof Error ? e.name : "unknown" }));
        return json({ error: "INTERNAL" }, 500);
      }
    }
    const raw = await store.get(BOARD_KEY);
    return raw ? json(raw) : json({ error: "BOARD_NOT_READY" }, 503);
  },

  async scheduled(_event: unknown, env: Env, _ctx: WaitCtx): Promise<void> {
    const started = Date.now();
    // Sign-in housekeeping rides the existing cron: one bounded slice per run.
    try {
      const removed = await sweep(storeFor(env), started);
      if (removed > 0) console.log(JSON.stringify({ msg: "sweep", removed }));
    } catch (e) {
      console.warn(JSON.stringify({ msg: "sweep_failed", error: e instanceof Error ? e.name : "unknown" }));
    }
    try {
      const board = await collect(env);
      console.log(JSON.stringify({ msg: "collected", ms: Date.now() - started, instruments: board.instruments.length, sources: board.sources.map((x) => `${x.source}:${x.ok ? "ok" : x.error}`) }));
    } catch (e) {
      console.error(JSON.stringify({ msg: "collect_failed", ms: Date.now() - started, error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) }));
      throw e;
    }
  },
};
