// Seeker perps companion, schema v2: Phoenix, private, fixture-only path.
//
//   - Off unless PERPS_ENABLED is exactly "true", and even then no Phoenix
//     transport exists by default: the only source is an explicitly injected,
//     trusted configuration (fetchImpl + symbol pin + wire profile, all
//     required). No global fetch fallback, no production binding, no SDK/RPC
//     call, no profile auto-selection and no fallback to another venue.
//   - Venue-bound consent. The Phoenix grant lives under its own namespaced
//     key and must name `venue: "phoenix"`, the current wallet and the current
//     session. Historical Flash rows (consent:perps:<mint>) and untagged rows
//     are inert: they never authorize a Phoenix read.
//   - Only the session's own wallet is read; the request names no owner.
//   - Positions are never stored and logs carry no wallet, market or amount.
//
// Nothing here builds, signs or submits a transaction.

import {
  classifyPhoenix,
  parsePhoenixMark,
  parsePhoenixMarket,
  parseTraderState,
  phoenixReader,
  PHOENIX_ORIGIN,
  PHOENIX_WIRE_PROFILES,
  solSymbolOf,
  type Liquidation,
  type PhoenixAccount,
  type PhoenixAccountState,
  type PhoenixMarket,
  type PhoenixMarketStatus,
  type PhoenixPositionsView,
  type PhoenixReason,
  type PhoenixSolSymbol,
  type PhoenixWireProfile,
} from "./perps-phoenix.ts";
import { perpsConsentKey, phoenixPerpsConsentKey, rateLimit, SeekerError, type LiveSession, type SeekerStore } from "./seeker.ts";

export const PHOENIX_VENUE = "phoenix" as const;

export interface PhoenixPerpsEnv {
  PERPS_ENABLED?: string;
}

/** Exactly "true". Anything else, unset included, keeps perps off. */
export const phoenixPerpsEnabled = (env: PhoenixPerpsEnv): boolean => env.PERPS_ENABLED === "true";

type R = Record<string, unknown>;
const isRec = (v: unknown): v is R => typeof v === "object" && v !== null && !Array.isArray(v);
const has = (o: R, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");

// ---------------------------------------------------------------- consent

/** Does *this session* hold a Phoenix grant for *this wallet*? The device's
 *  current session must be the granting one, and the row must name Phoenix. */
export async function hasPhoenixConsent(store: SeekerStore, session: LiveSession): Promise<boolean> {
  if ((await store.get(`current:${session.mint}`)) !== session.id) return false;
  const raw = await store.get(phoenixPerpsConsentKey(session.mint));
  if (!raw) return false;
  try {
    const row = JSON.parse(raw) as { venue?: unknown; wallet?: unknown; session?: unknown };
    return row.venue === PHOENIX_VENUE && row.wallet === session.wallet && row.session === session.id;
  } catch {
    return false;
  }
}

export interface PhoenixConsentResult {
  perpsConsent: boolean;
  venue: typeof PHOENIX_VENUE;
}

/** POST /v1/perp/consent. A grant must say `venue: "phoenix"`. Withdrawal is
 *  free, never limited and works with the feature off; it accepts the old
 *  venue-less body too, and clears the Phoenix row and any historical Flash
 *  row together, compare-and-delete against the current session. */
export async function setPhoenixConsent(env: PhoenixPerpsEnv, store: SeekerStore, session: LiveSession, body: unknown, nowMs = Date.now()): Promise<PhoenixConsentResult> {
  if (!isRec(body) || typeof body.granted !== "boolean") throw new SeekerError(400, "BAD_REQUEST");
  const current = `current:${session.mint}`;
  if (!body.granted) {
    if (has(body, "venue") && body.venue !== PHOENIX_VENUE) throw new SeekerError(400, "PERPS_VENUE_REQUIRED");
    await store.deleteIfEquals(current, session.id, [phoenixPerpsConsentKey(session.mint), perpsConsentKey(session.mint)]);
    return { perpsConsent: false, venue: PHOENIX_VENUE };
  }
  if (body.venue !== PHOENIX_VENUE) throw new SeekerError(400, "PERPS_VENUE_REQUIRED");
  // No grant may be recorded for a feature that is off: the row names a wallet.
  if (!phoenixPerpsEnabled(env)) throw new SeekerError(503, "PERPS_DISABLED");
  if (!(await rateLimit(store, "perps-consent", session.mint, nowMs))) throw new SeekerError(429, "RATE_LIMITED");
  const row = JSON.stringify({ venue: PHOENIX_VENUE, wallet: session.wallet, session: session.id, grantedAt: iso(nowMs) });
  // Compare-and-set: a grant from a session retired while this request was in
  // flight must not switch a newer sign-in on.
  if (!(await store.putIfEquals(current, session.id, phoenixPerpsConsentKey(session.mint), row))) throw new SeekerError(401, "UNAUTHORIZED");
  return { perpsConsent: true, venue: PHOENIX_VENUE };
}

// ---------------------------------------------------------------- envelope v2

export const PHOENIX_PERPS_SCHEMA_VERSION = 2;
/** Reads per Genesis Token per minute. */
export const PHOENIX_PERPS_PER_MIN = 2;
/** Reads per minute across every caller. Each read is at most three GETs. */
export const PHOENIX_PERPS_ALL_PER_MIN = 6;

export type SourceErrorCode = "PHOENIX_UNAVAILABLE" | "PHOENIX_BAD_RESPONSE" | "PHOENIX_DEADLINE";

export interface PhoenixPerpsSubaccount {
  subaccountIndex: number;
  marginMode: "cross" | "isolated";
  /** The subaccount's quote collateral, as the venue reported it. Shown once
   *  here, never copied onto (or allocated across) position rows. */
  collateralUsd: string | null;
  /** The SUBACCOUNT's aggregate unrealized PnL; not any position's PnL. */
  unrealizedPnlUsd: string | null;
  marginStatus: "ok" | "error" | "absent";
  marginErrorCode: string | null;
  positionCount: number;
}

export interface PhoenixPerpsPosition {
  /** `${subaccountIndex}:${symbol}`. */
  id: string;
  subaccountIndex: number;
  marginMode: "cross" | "isolated";
  symbol: string;
  side: "long" | "short" | null;
  /** Signed i64 base lots exactly as sent. */
  sizeLots: string;
  /** |lots| / 10^baseLotsDecimals for the pinned market; else null. */
  sizeSol: string | null;
  entryPriceUsd: string | null;
  /** |venue positionValue|: the venue-reported absolute value, never price x size. */
  sizeUsd: string | null;
  liquidationPriceUsd: string | null;
  liquidation: Liquidation;
  pnlUsd: null;
  leverage: null;
  supported: boolean;
  unsupportedReason: PhoenixReason | null;
  unsupportedReasons: PhoenixReason[];
}

export type PhoenixMarketSource =
  | { status: "ok"; errorCode: null; symbol: PhoenixSolSymbol; marketStatus: PhoenixMarketStatus; baseLotsDecimals: number; isolatedOnly: boolean }
  | { status: "error"; errorCode: SourceErrorCode; symbol: PhoenixSolSymbol; marketStatus: null; baseLotsDecimals: null; isolatedOnly: null }
  | { status: "not_requested"; errorCode: null; symbol: PhoenixSolSymbol; marketStatus: null; baseLotsDecimals: null; isolatedOnly: null };

export interface PhoenixMarkSource {
  status: "ok" | "no_mark" | "out_of_range" | "error" | "not_requested";
  errorCode: SourceErrorCode | null;
  symbol: PhoenixSolSymbol;
  priceUsd: string | null;
  priceEncoding: "json_number";
  priceSlot: number | null;
  responseSlot: number | null;
  responseSlotIndex: number | null;
  /** Always null: Phoenix documents no wall-clock time for the mark. */
  observedAt: null;
}

export interface PhoenixPerpsReport {
  kind: "iris_perps";
  schemaVersion: typeof PHOENIX_PERPS_SCHEMA_VERSION;
  venue: typeof PHOENIX_VENUE;
  environment: "staging";
  mode: "live";
  source: { provider: typeof PHOENIX_VENUE; origin: typeof PHOENIX_ORIGIN; symbolPin: PhoenixSolSymbol; symbolPinVerified: false };
  /** When the desk collected the read. Observation only: not account time. */
  observedAt: string;
  sourceAt: null;
  liveScenarioEnabled: false;
  state: PhoenixAccountState;
  /** Provenance only; no authority (the session wallet is already pinned). */
  account: { traderPdaIndex: 0; asOfSlot: number; asOfSlotIndex: number; snapshotVersion: number; wireProfile: PhoenixWireProfile };
  hasOpenOrders: boolean | null;
  incomplete: string[];
  omittedAsEmpty: string[];
  inconsistent: string[];
  subaccounts: PhoenixPerpsSubaccount[];
  positions: PhoenixPerpsPosition[];
  market: PhoenixMarketSource;
  mark: PhoenixMarkSource;
}

/** Whitelists the classified view into the client envelope. Every field is
 *  copied by name: nothing else of the parsed account (authority, sequence,
 *  order/trigger internals) can reach the app. */
export function assemblePhoenixPerps(account: PhoenixAccount, view: PhoenixPositionsView, market: PhoenixMarketSource, mark: PhoenixMarkSource, nowMs: number): PhoenixPerpsReport {
  return {
    kind: "iris_perps",
    schemaVersion: PHOENIX_PERPS_SCHEMA_VERSION,
    venue: PHOENIX_VENUE,
    environment: "staging",
    mode: "live",
    source: { provider: PHOENIX_VENUE, origin: PHOENIX_ORIGIN, symbolPin: market.symbol, symbolPinVerified: false },
    observedAt: iso(nowMs),
    sourceAt: null,
    liveScenarioEnabled: false,
    state: view.state,
    account: { traderPdaIndex: 0, asOfSlot: view.account.asOfSlot, asOfSlotIndex: view.account.asOfSlotIndex, snapshotVersion: view.account.snapshotVersion, wireProfile: view.account.wireProfile },
    hasOpenOrders: view.hasOpenOrders,
    incomplete: [...view.incomplete],
    omittedAsEmpty: [...view.omittedAsEmpty],
    inconsistent: [...view.inconsistent],
    subaccounts: account.subaccounts.map((s) => ({
      subaccountIndex: s.subaccountIndex,
      marginMode: s.kind,
      collateralUsd: s.collateralUsd,
      unrealizedPnlUsd: s.margin.subaccountUnrealizedPnlUsd,
      marginStatus: s.margin.status,
      marginErrorCode: s.margin.errorCode,
      positionCount: s.positions.length,
    })),
    positions: view.positions.map((p) => ({
      id: p.id,
      subaccountIndex: p.subaccountIndex,
      marginMode: p.marginMode,
      symbol: p.symbol,
      side: p.side,
      sizeLots: p.sizeLots,
      sizeSol: p.sizeSol,
      entryPriceUsd: p.entryPriceUsd,
      sizeUsd: p.sizeUsd,
      liquidationPriceUsd: p.liquidationPriceUsd,
      liquidation: p.liquidation,
      pnlUsd: null,
      leverage: null,
      supported: p.supported,
      unsupportedReason: p.unsupportedReason,
      unsupportedReasons: [...p.unsupportedReasons],
    })),
    market: { ...market },
    mark: { ...mark, observedAt: null },
  };
}

// ---------------------------------------------------------------- trusted source configuration

/** The ONLY way a Phoenix transport reaches the route: an injected, trusted
 *  configuration (tests today). Every field but the deadline is required;
 *  nothing is defaulted, detected or fetched globally. A Worker var cannot
 *  carry a function, so no deployment config can enable this by itself. */
export interface PhoenixServiceConfig {
  fetchImpl: typeof fetch;
  /** Fixture pin. Not proof of the live symbol. */
  solSymbol: PhoenixSolSymbol;
  /** Caller-pinned; never auto-selected. */
  wireProfile: PhoenixWireProfile;
  /** Aggregate service deadline (ms), at most PHOENIX_SERVICE_DEADLINE_MS. */
  deadlineMs?: number;
}

export interface PhoenixPerpsSourceEnv extends PhoenixPerpsEnv {
  PERPS_PHOENIX?: PhoenixServiceConfig;
}

/** Aggregate cap for one read, below the app's 20 s request timeout. */
export const PHOENIX_SERVICE_DEADLINE_MS = 15_000;
const CONFIG_KEYS = new Set(["fetchImpl", "solSymbol", "wireProfile", "deadlineMs"]);

function configOf(v: unknown): Required<PhoenixServiceConfig> {
  const missing = () => new SeekerError(503, "PERPS_SOURCE_NOT_CONFIGURED");
  if (!isRec(v)) throw missing();
  if (typeof v.fetchImpl !== "function") throw missing();
  const badRequest = () => new SeekerError(400, "PHOENIX_BAD_REQUEST");
  for (const k of Object.keys(v)) if (!CONFIG_KEYS.has(k)) throw badRequest();
  const solSymbol = solSymbolOf(v.solSymbol);
  if (typeof v.wireProfile !== "string" || !(PHOENIX_WIRE_PROFILES as readonly string[]).includes(v.wireProfile)) throw badRequest();
  let deadlineMs = PHOENIX_SERVICE_DEADLINE_MS;
  if (has(v, "deadlineMs")) {
    const d = v.deadlineMs;
    if (typeof d !== "number" || !Number.isSafeInteger(d) || d < 1 || d > PHOENIX_SERVICE_DEADLINE_MS) throw badRequest();
    deadlineMs = d;
  }
  return { fetchImpl: v.fetchImpl as typeof fetch, solSymbol, wireProfile: v.wireProfile as PhoenixWireProfile, deadlineMs };
}

// ---------------------------------------------------------------- deadline

interface Deadline {
  signal: AbortSignal;
  /** Settles with `p`, or rejects once the aggregate deadline passes. */
  race<T>(p: Promise<T>): Promise<T>;
  clear(): void;
}

class DeadlineExceeded extends Error {}

/** A promise that rejects when `signal` aborts. It is pre-caught, so an
 *  abort nobody is waiting on can never surface as an unhandled rejection. */
function abortedBy(signal: AbortSignal): Promise<never> {
  const p = new Promise<never>((_, reject) => {
    if (signal.aborted) reject(new DeadlineExceeded());
    else signal.addEventListener("abort", () => reject(new DeadlineExceeded()), { once: true });
  });
  p.catch(() => {});
  return p;
}

/** One aggregate timer per read. When it fires every outstanding GET is
 *  aborted (see deadlineFetch) and every race rejects, so the read returns
 *  within the deadline whatever the transport does. */
function startDeadline(ms: number): Deadline {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  const aborted = abortedBy(controller.signal);
  return {
    signal: controller.signal,
    race: <T>(p: Promise<T>) => {
      p.then(undefined, () => {}); // a loser that rejects later is not unhandled
      return Promise.race([p, aborted]);
    },
    clear: () => clearTimeout(timer),
  };
}

/** Best-effort cancel that is never awaited and can never reject. */
function release(target: { cancel(): Promise<void> } | null | undefined): void {
  try {
    const p = target?.cancel();
    if (p && typeof p.then === "function") p.then(undefined, () => {});
  } catch {
    // cleanup never changes or delays the outcome
  }
}

/** Wraps the injected fetch so the aggregate deadline reaches the transport
 *  without touching the accepted reader: the request gets a signal that
 *  aborts on the reader's own per-GET signal OR the deadline, a fetch that
 *  ignores its signal is still abandoned at the deadline, and a 200 body is
 *  re-streamed so a stalled body errors at the deadline instead of holding
 *  the reader until its own 8 s timer. Bytes, status and headers pass
 *  through unchanged; the reader still does all parsing and capping. */
function deadlineFetch(inner: typeof fetch, deadline: AbortSignal): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (deadline.aborted || init?.signal?.aborted) abort();
    deadline.addEventListener("abort", abort, { once: true });
    init?.signal?.addEventListener("abort", abort, { once: true });
    const stop = abortedBy(controller.signal);
    const pending = inner(input, { ...init, signal: controller.signal });
    // A response that lands after the deadline won is released, never read.
    pending.then((late) => void (controller.signal.aborted && release(late.body)), () => {});
    const res = await Promise.race([pending, stop]);
    if (res.status !== 200 || !res.body) return res;
    const upstream = res.body.getReader();
    const body = new ReadableStream<Uint8Array>({
      async pull(c) {
        try {
          const { done, value } = await Promise.race([upstream.read(), stop]);
          if (done) c.close();
          else c.enqueue(value);
        } catch (e) {
          release(upstream);
          c.error(e);
        }
      },
      cancel() {
        release(upstream);
      },
    });
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  }) as typeof fetch;
}

// ---------------------------------------------------------------- the read

const consented = async (store: SeekerStore, session: LiveSession) => {
  if (!(await hasPhoenixConsent(store, session))) throw new SeekerError(403, "PERPS_CONSENT_REQUIRED");
};
/** Classified by WHY that GET failed, not by whether the deadline has passed
 *  since: a fast 500 stays unavailable even when a sibling later times out. */
const errorCodeOf = (e: unknown): SourceErrorCode =>
  e instanceof DeadlineExceeded ? "PHOENIX_DEADLINE" : e instanceof SeekerError && e.code === "PHOENIX_BAD_RESPONSE" ? "PHOENIX_BAD_RESPONSE" : "PHOENIX_UNAVAILABLE";

/** The only way to a Phoenix read. Order: switch, consent, configuration (all
 *  three refuse without writing or spending), this device's limit, the
 *  desk-wide limit, then the account GET. Consent is checked again before the
 *  market/mark spend and before the result is handed over. */
export async function phoenixPerpsFor(env: PhoenixPerpsSourceEnv, store: SeekerStore, session: LiveSession, nowMs = Date.now()): Promise<PhoenixPerpsReport> {
  if (!phoenixPerpsEnabled(env)) throw new SeekerError(503, "PERPS_DISABLED");
  await consented(store, session);
  const config = configOf(env.PERPS_PHOENIX);
  if (!(await rateLimit(store, "perps", session.mint, nowMs, PHOENIX_PERPS_PER_MIN))) throw new SeekerError(429, "RATE_LIMITED");
  if (!(await rateLimit(store, "perps-all", "all", nowMs, PHOENIX_PERPS_ALL_PER_MIN))) throw new SeekerError(429, "RATE_LIMITED");
  const deadline = startDeadline(config.deadlineMs);
  try {
    const reader = phoenixReader({ fetchImpl: deadlineFetch(config.fetchImpl, deadline.signal), solSymbol: config.solSymbol });
    let body: unknown;
    try {
      body = await deadline.race(reader.traderState(session.wallet));
    } catch (e) {
      if (e instanceof DeadlineExceeded) throw new SeekerError(503, "PHOENIX_DEADLINE");
      throw e instanceof SeekerError ? e : new SeekerError(503, "PHOENIX_UNAVAILABLE");
    }
    // The exact object the accepted reader returned, unmodified (PHX-NUM-1).
    const account = parseTraderState(body, session.wallet, { wireProfile: config.wireProfile });
    const sym = config.solSymbol;
    let market: PhoenixMarketSource = { status: "not_requested", errorCode: null, symbol: sym, marketStatus: null, baseLotsDecimals: null, isolatedOnly: null };
    let mark: PhoenixMarkSource = { status: "not_requested", errorCode: null, symbol: sym, priceUsd: null, priceEncoding: "json_number", priceSlot: null, responseSlot: null, responseSlotIndex: null, observedAt: null };
    let parsedMarket: PhoenixMarket | null = null;
    if (account.subaccounts.some((s) => s.positions.length > 0)) {
      // The wallet may have withdrawn while the account read ran.
      await consented(store, session);
      // Market and mark are independent: both GETs start together and share
      // what is left of the aggregate deadline. Either may fail alone; its
      // failure is recorded, never turned into a healthy or empty value.
      const [mk, mp] = await Promise.allSettled([
        deadline.race(reader.market()).then((b) => parsePhoenixMarket(b, sym)),
        deadline.race(reader.markPrice()).then((b) => parsePhoenixMark(b, sym)),
      ]);
      if (mk.status === "fulfilled") {
        parsedMarket = mk.value;
        market = { status: "ok", errorCode: null, symbol: sym, marketStatus: parsedMarket.marketStatus, baseLotsDecimals: parsedMarket.baseLotsDecimals, isolatedOnly: parsedMarket.isolatedOnly };
      } else {
        market = { status: "error", errorCode: errorCodeOf(mk.reason), symbol: sym, marketStatus: null, baseLotsDecimals: null, isolatedOnly: null };
      }
      if (mp.status === "fulfilled") {
        const m = mp.value;
        mark = { status: m.status, errorCode: null, symbol: sym, priceUsd: m.priceUsd, priceEncoding: "json_number", priceSlot: m.priceSlot, responseSlot: m.responseSlot, responseSlotIndex: m.responseSlotIndex, observedAt: null };
      } else {
        mark = { status: "error", errorCode: errorCodeOf(mp.reason), symbol: sym, priceUsd: null, priceEncoding: "json_number", priceSlot: null, responseSlot: null, responseSlotIndex: null, observedAt: null };
      }
    }
    const report = assemblePhoenixPerps(account, classifyPhoenix(account, parsedMarket, sym), market, mark, nowMs);
    await consented(store, session);
    return report;
  } finally {
    deadline.clear();
  }
}
