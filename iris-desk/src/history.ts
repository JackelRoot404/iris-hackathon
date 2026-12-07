// SOL 7-day daily history from CoinGecko, for user-chosen "what if" moves.
// Private prototype.
//
//   - One fixed request: /api/v3/coins/solana/market_chart?vs_currency=usd
//     &days=7&interval=daily. Keyless by default (api.coingecko.com); a
//     server-side COINGECKO_DEMO_API_KEY or COINGECKO_PRO_API_KEY switches to
//     the matching fixed host and header. Both set is a configuration error,
//     never a silent pick; no env can change the host or path.
//   - Fetched only when a signed-in caller asks (no cron, no poll), shared by
//     every caller through a one-hour cache of the *derived* rows. The raw
//     body is never stored.
//   - At most one outbound call a minute across the desk, failed calls
//     included, reserved atomically before the fetch: an outage cannot turn
//     into a retry storm. An expired cache is never served as live.
//   - Only completed daily intervals (18-30h) are kept; the provider's
//     terminal current-time tick is dropped, and `asOf` is the end of the
//     final completed interval, not the fetch time. Nothing is a forecast.
//
// No wallet is read here.

import { PROTOTYPE_USER_AGENT as USER_AGENT } from "./board.ts";
import { SeekerError, type SeekerStore } from "./seeker.ts";

export const HISTORY_SCHEMA_VERSION = 1;
export const HISTORY_CACHE_KEY = "history:sol:v1";
export const HISTORY_OUTBOUND_KEY = "history:sol:outbound";
export const HISTORY_CACHE_MS = 3600_000;
export const HISTORY_MIN_GAP_MS = 60_000;
export const ATTRIBUTION = "Data provided by CoinGecko";
export const ATTRIBUTION_URL = "https://www.coingecko.com/en/api";
const PATH = "/api/v3/coins/solana/market_chart?vs_currency=usd&days=7&interval=daily";
const PUBLIC_HOST = "https://api.coingecko.com";
const PRO_HOST = "https://pro-api.coingecko.com";
const KEY = /^[A-Za-z0-9_-]{8,128}$/;
const MAX_BYTES = 65_536;
const TIMEOUT_MS = 8_000;
const H = 3600_000;
const DAY = 24 * H;
const MIN_INTERVAL_MS = 18 * H;
const MAX_INTERVAL_MS = 30 * H;
const MAX_POINTS = 9;
const MAX_DAYS = 8;
const MAX_AGE_MS = 48 * H;
const FUTURE_SKEW_MS = 60_000;
/** A provider daily point sits on a UTC midnight; this much drift is allowed. */
const MIDNIGHT_SLACK_MS = 60_000;

const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");
const bad = () => new SeekerError(502, "HISTORY_BAD_RESPONSE");
const unavailable = () => new SeekerError(503, "HISTORY_UNAVAILABLE");
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export interface HistoryDay {
  startAt: string;
  endAt: string;
  startPriceUsd: string;
  endPriceUsd: string;
  changePct: number;
}

export interface HistoryReport {
  kind: "iris_history";
  schemaVersion: typeof HISTORY_SCHEMA_VERSION;
  asset: "SOL";
  provider: "coingecko";
  mode: "live";
  observedAt: string;
  asOf: string;
  attribution: typeof ATTRIBUTION;
  sourceUrl: typeof ATTRIBUTION_URL;
  days: HistoryDay[];
  cacheExpiresAt: string;
}

// ---------------------------------------------------------------- config

export interface HistoryEnv {
  COINGECKO_DEMO_API_KEY?: string;
  COINGECKO_PRO_API_KEY?: string;
}

export interface CoinGeckoConfig {
  url: string;
  headers: Record<string, string>;
  tier: "keyless" | "demo" | "pro";
}

const misconfigured = () => new SeekerError(503, "HISTORY_MISCONFIGURED");

/** The request to make, from server env only. Keys are never logged. */
export function coingeckoConfig(env: HistoryEnv): CoinGeckoConfig {
  const demo = env.COINGECKO_DEMO_API_KEY ?? "";
  const pro = env.COINGECKO_PRO_API_KEY ?? "";
  if (demo && pro) throw misconfigured();
  if (pro) {
    if (!KEY.test(pro)) throw misconfigured();
    return { url: `${PRO_HOST}${PATH}`, headers: { "x-cg-pro-api-key": pro }, tier: "pro" };
  }
  if (demo) {
    if (!KEY.test(demo)) throw misconfigured();
    return { url: `${PUBLIC_HOST}${PATH}`, headers: { "x-cg-demo-api-key": demo }, tier: "demo" };
  }
  return { url: `${PUBLIC_HOST}${PATH}`, headers: {}, tier: "keyless" };
}

// ---------------------------------------------------------------- reader

export interface HistorySource {
  /** Parsed JSON of the market_chart call. Throws SeekerError on failure. */
  marketChart(): Promise<unknown>;
}

class TooLarge extends Error {}

async function readCapped(res: Response, max: number): Promise<string> {
  if (Number(res.headers.get("content-length") ?? "0") > max) throw new TooLarge();
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new TooLarge();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export function coingeckoReader(cfg: CoinGeckoConfig, fetchImpl: typeof fetch = fetch): HistorySource {
  return {
    async marketChart() {
      let res: Response;
      try {
        res = await fetchImpl(cfg.url, {
          method: "GET",
          headers: { "user-agent": USER_AGENT, accept: "application/json", ...cfg.headers },
          signal: AbortSignal.timeout(TIMEOUT_MS),
          redirect: "manual",
        });
      } catch {
        throw unavailable();
      }
      if (res.status !== 200) {
        await res.body?.cancel().catch(() => {});
        throw unavailable();
      }
      let text: string;
      try {
        text = await readCapped(res, MAX_BYTES);
      } catch (e) {
        throw e instanceof TooLarge ? bad() : unavailable();
      }
      try {
        return JSON.parse(text);
      } catch {
        throw bad();
      }
    },
  };
}

// ---------------------------------------------------------------- parsing

const priceText = (p: number): string => {
  const s = String(p);
  if (!/^\d{1,10}(\.\d{1,20})?$/.test(s)) throw bad();
  return s;
};

const onMidnight = (t: number) => {
  const off = ((t % DAY) + DAY) % DAY;
  return off <= MIDNIGHT_SLACK_MS || DAY - off <= MIDNIGHT_SLACK_MS;
};

/** market_chart body → completed daily rows. Only `prices` is read. */
export function parseHistory(body: unknown, nowMs: number): { days: HistoryDay[]; asOf: string } {
  if (!isRec(body) || !Array.isArray(body.prices)) throw bad();
  const raw = body.prices;
  if (raw.length < 2 || raw.length > MAX_POINTS) throw bad();
  const pts: [number, number][] = raw.map((row) => {
    if (!Array.isArray(row) || row.length !== 2) throw bad();
    const [t, p] = row;
    if (typeof t !== "number" || !Number.isSafeInteger(t) || t <= 0) throw bad();
    if (typeof p !== "number" || !Number.isFinite(p) || p <= 0 || p > 1e7) throw bad();
    return [t, p];
  });
  for (let i = 1; i < pts.length; i += 1) if (!(pts[i][0] > pts[i - 1][0])) throw bad();
  if (pts.some(([t]) => t > nowMs + FUTURE_SKEW_MS)) throw bad();
  // The provider appends the current price as a final point. It closes no
  // day, so it is dropped rather than stretched or shrunk into one: off a
  // UTC midnight, or too soon after the previous point to close a day (a
  // tick in the first minute after midnight looks like a daily point).
  const n = pts.length;
  if (!onMidnight(pts[n - 1][0]) || pts[n - 1][0] - pts[n - 2][0] < MIN_INTERVAL_MS) pts.pop();
  if (pts.length < 2 || pts.length - 1 > MAX_DAYS) throw bad();
  const days: HistoryDay[] = [];
  for (let i = 1; i < pts.length; i += 1) {
    const [t0, p0] = pts[i - 1];
    const [t1, p1] = pts[i];
    const span = t1 - t0;
    if (span < MIN_INTERVAL_MS || span > MAX_INTERVAL_MS) throw bad();
    days.push({
      startAt: iso(t0),
      endAt: iso(t1),
      startPriceUsd: priceText(p0),
      endPriceUsd: priceText(p1),
      changePct: Math.round(((p1 - p0) / p0) * 100 * 10_000) / 10_000,
    });
  }
  const last = pts[pts.length - 1][0];
  if (nowMs - last > MAX_AGE_MS) throw new SeekerError(503, "HISTORY_STALE");
  return { days, asOf: days[days.length - 1].endAt };
}

// ---------------------------------------------------------------- cache + budget

function cached(raw: string | null, nowMs: number): HistoryReport | null {
  if (!raw) return null;
  try {
    const r = JSON.parse(raw) as HistoryReport;
    if (!isRec(r) || r.kind !== "iris_history" || r.schemaVersion !== HISTORY_SCHEMA_VERSION || r.mode !== "live" || !Array.isArray(r.days) || r.days.length === 0) return null;
    const expires = Date.parse(r.cacheExpiresAt);
    const asOf = Date.parse(r.asOf);
    const observed = Date.parse(r.observedAt);
    if (!(expires > nowMs) || !(nowMs - asOf <= MAX_AGE_MS) || !(observed <= nowMs + FUTURE_SKEW_MS)) return null;
    return r;
  } catch {
    return null;
  }
}

/** One outbound call per HISTORY_MIN_GAP_MS across the desk. Reserved with a
 *  compare-and-set before the fetch, so concurrent misses spend one call and
 *  a failed call still holds the slot. */
async function reserve(store: SeekerStore, nowMs: number): Promise<boolean> {
  const stamp = `${nowMs}:${crypto.randomUUID()}`;
  const prev = await store.get(HISTORY_OUTBOUND_KEY);
  if (prev === null) return (await store.putIfAbsent(HISTORY_OUTBOUND_KEY, stamp)) === stamp;
  const last = Number(prev.split(":")[0]);
  if (Number.isFinite(last) && Math.abs(nowMs - last) < HISTORY_MIN_GAP_MS) return false;
  return store.putIfEquals(HISTORY_OUTBOUND_KEY, prev, HISTORY_OUTBOUND_KEY, stamp);
}

export async function historyFor(store: SeekerStore, src: HistorySource, nowMs = Date.now()): Promise<HistoryReport> {
  const hit = cached(await store.get(HISTORY_CACHE_KEY), nowMs);
  if (hit) return hit;
  if (!(await reserve(store, nowMs))) throw new SeekerError(429, "RATE_LIMITED");
  let body: unknown;
  try {
    body = await src.marketChart();
  } catch (e) {
    throw e instanceof SeekerError ? e : unavailable();
  }
  const { days, asOf } = parseHistory(body, nowMs);
  const report: HistoryReport = {
    kind: "iris_history",
    schemaVersion: HISTORY_SCHEMA_VERSION,
    asset: "SOL",
    provider: "coingecko",
    mode: "live",
    observedAt: iso(nowMs),
    asOf,
    attribution: ATTRIBUTION,
    sourceUrl: ATTRIBUTION_URL,
    days,
    cacheExpiresAt: iso(nowMs + HISTORY_CACHE_MS),
  };
  await store.put(HISTORY_CACHE_KEY, JSON.stringify(report));
  return report;
}
