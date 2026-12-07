// Source registry, per-source parsing and board assembly.
//
// Each cron run refreshes the fast sources plus at most one slow source, so a
// run stays well inside the Workers Free CPU budget. Parsed results are stored
// per source; the board is rebuilt from the latest good result of each.

import { buildMoves } from "./moves.ts";
import { TOKENS, dexScreenerUrl, parseDexScreener } from "./sources/dexscreener.ts";
import { parseTreasuryCsv, treasuryUrl } from "./sources/treasury.ts";
import { NYFED_URLS, parseNyFed } from "./sources/nyfed.ts";
import { ECB_URL, parseEcbCsv } from "./sources/ecb.ts";
import { BLS_API, BLS_ICS, BLS_SERIES, parseBlsApi, parseBlsIcs } from "./sources/bls.ts";
import { FOMC_URL, parseFomc } from "./sources/fomc.ts";
import { POLYMARKET_TAGS, parsePolymarket, polymarketUrl } from "./sources/polymarket.ts";
import { SEC_COMPANIES, parseSecAtom, secAtomUrl } from "./sources/sec.ts";
import { ATTRIBUTION, type Board, type CalendarEvent, type Filing, type Instrument, type SourceId, type SourceStatus } from "./types.ts";

export type FeedName = "dexscreener" | "polymarket" | "treasury" | "nyfed" | "ecb" | "bls" | "blsCalendar" | "fomc" | "sec";

export interface RawFeed {
  ok: boolean;
  body?: string;
  error?: string;
  at: string;
}
export type RawFeeds = Partial<Record<FeedName, RawFeed>>;

export interface Parsed {
  feed: FeedName;
  source: SourceId;
  ok: boolean;
  at: string;
  error?: string;
  instruments: Instrument[];
  calendar: CalendarEvent[];
  filings: Filing[];
}

export const USER_AGENT = "Iris Desk staging iris.xyz.sol@gmail.com";
/** Descriptive, honest User-Agent for the private-prototype readers (Flash,
 *  CoinGecko). CoinGecko's keyless API answers 403 "Please add a descriptive
 *  User-Agent" without one. Never a browser or another client's identity. */
export const PROTOTYPE_USER_AGENT = "IrisPrivatePrototype/0.6 (+https://irisdata.tech; contact iris.xyz.sol@gmail.com)";

export interface Request_ {
  key: string;
  url: string;
  init?: RequestInit;
}

export interface FeedOptions {
  /** Free BLS registration key: lifts the keyless 25-queries/day per-IP cap. */
  blsKey?: string;
}

export interface FeedSpec {
  source: SourceId;
  /** Minimum time between refreshes. 0 = every run. */
  everyMs: number;
  requests: (nowMs: number, opts: FeedOptions) => Request_[];
  /** Combine raw response bodies (by request key) into one feed body. */
  combine: (bodies: Record<string, string>) => string;
}

const one = (b: Record<string, string>) => Object.values(b)[0] ?? "";
const asJsonMap = (b: Record<string, string>) => JSON.stringify(Object.fromEntries(Object.entries(b).map(([k, v]) => [k, safeJson(v)])));
const MIN = 60_000;

export const FEEDS: Record<FeedName, FeedSpec> = {
  dexscreener: { source: "dexscreener", everyMs: 0, requests: () => [{ key: "all", url: dexScreenerUrl(TOKENS) }], combine: one },
  polymarket: {
    source: "polymarket",
    everyMs: 0,
    requests: () => Object.entries(POLYMARKET_TAGS).map(([k, id]) => ({ key: k, url: polymarketUrl(id) })),
    combine: (b) => JSON.stringify(Object.values(b).map(safeJson)),
  },
  sec: {
    source: "sec",
    everyMs: 15 * MIN,
    requests: () => SEC_COMPANIES.map((c) => ({ key: c.ticker, url: secAtomUrl(c.cik), init: { headers: { "user-agent": USER_AGENT } } })),
    combine: (b) => JSON.stringify(b),
  },
  treasury: { source: "treasury", everyMs: 30 * MIN, requests: (now) => [{ key: "csv", url: treasuryUrl(new Date(now).getUTCFullYear()) }], combine: one },
  nyfed: {
    source: "nyfed",
    everyMs: 30 * MIN,
    requests: () => [
      { key: "EFFR", url: NYFED_URLS.EFFR },
      { key: "SOFR", url: NYFED_URLS.SOFR },
    ],
    combine: asJsonMap,
  },
  ecb: { source: "ecb", everyMs: 60 * MIN, requests: () => [{ key: "csv", url: ECB_URL }], combine: one },
  // The keyless BLS API allows 25 queries a day; every 2 hours uses 12.
  bls: {
    source: "bls",
    everyMs: 120 * MIN,
    requests: (_now, { blsKey }) => [
      {
        key: "api",
        url: blsKey ? BLS_API.replace("/v1/", "/v2/") : BLS_API,
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(blsKey ? { seriesid: BLS_SERIES, registrationkey: blsKey } : { seriesid: BLS_SERIES }),
        },
      },
    ],
    combine: one,
  },
  blsCalendar: { source: "bls", everyMs: 360 * MIN, requests: () => [{ key: "ics", url: BLS_ICS }], combine: one },
  fomc: { source: "fed", everyMs: 360 * MIN, requests: () => [{ key: "html", url: FOMC_URL }], combine: one },
};

export const FAST: FeedName[] = ["dexscreener", "polymarket"];
export const SLOW: FeedName[] = ["sec", "treasury", "nyfed", "ecb", "bls", "blsCalendar", "fomc"];

/** Which slow feed (if any) is most overdue at `nowMs`. */
export function dueSlowFeed(lastAt: Partial<Record<FeedName, number>>, nowMs: number): FeedName | null {
  let pick: FeedName | null = null;
  let overdue = -Infinity;
  for (const f of SLOW) {
    const last = lastAt[f];
    const by = last === undefined ? Infinity : nowMs - last - FEEDS[f].everyMs;
    if (by >= 0 && by > overdue) {
      overdue = by;
      pick = f;
    }
  }
  return pick;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function parseFeed(feed: FeedName, raw: RawFeed, nowMs: number): Parsed {
  const base: Parsed = { feed, source: FEEDS[feed].source, ok: false, at: raw.at, instruments: [], calendar: [], filings: [] };
  if (!raw.ok || typeof raw.body !== "string") return { ...base, error: raw.error ?? "UPSTREAM_UNAVAILABLE" };
  try {
    const b = raw.body;
    switch (feed) {
      case "dexscreener":
        base.instruments = parseDexScreener(safeJson(b), TOKENS, raw.at);
        break;
      case "polymarket": {
        const lists = safeJson(b);
        base.instruments = parsePolymarket(Array.isArray(lists) ? lists : [], raw.at);
        break;
      }
      case "treasury":
        base.instruments = parseTreasuryCsv(b, raw.at);
        break;
      case "nyfed": {
        const m = (safeJson(b) ?? {}) as Record<string, unknown>;
        base.instruments = (["EFFR", "SOFR"] as const).map((k) => parseNyFed(m[k], k, raw.at)).filter((x): x is Instrument => x !== null);
        break;
      }
      case "ecb":
        base.instruments = parseEcbCsv(b, raw.at);
        break;
      case "bls":
        base.instruments = parseBlsApi(safeJson(b), raw.at);
        break;
      case "blsCalendar":
        base.calendar = parseBlsIcs(b, nowMs);
        break;
      case "fomc":
        base.calendar = parseFomc(b, nowMs);
        break;
      case "sec": {
        const m = (safeJson(b) ?? {}) as Record<string, unknown>;
        base.filings = SEC_COMPANIES.flatMap((c) => (typeof m[c.ticker] === "string" ? parseSecAtom(m[c.ticker] as string, c.ticker) : []));
        base.filings.sort((x, y) => (x.filedAt < y.filedAt ? 1 : -1));
        break;
      }
    }
  } catch {
    return { ...base, error: "PARSE_FAILED" };
  }
  const empty = !base.instruments.length && !base.calendar.length && !base.filings.length;
  return empty ? { ...base, error: "NO_USABLE_DATA" } : { ...base, ok: true };
}

/** Build the board from the latest parsed result of each feed. */
export function combine(parsed: Parsed[], nowMs: number, recentEvents: CalendarEvent[]): Board {
  const good = parsed.filter((p) => p.ok);
  const instruments = dedupeBy(good.flatMap((p) => p.instruments), (i) => i.id);
  const calendar = dedupeBy(good.flatMap((p) => p.calendar), (e) => e.id)
    .filter((e) => Date.parse(e.at) > nowMs)
    .sort((a, b) => (a.at < b.at ? -1 : 1))
    .slice(0, 8);
  const filings = dedupeBy(good.flatMap((p) => p.filings), (f) => f.id).sort((a, b) => (a.filedAt < b.filedAt ? 1 : -1)).slice(0, 12);
  const bySource = new Map<SourceId, SourceStatus>();
  for (const p of parsed) {
    const prev = bySource.get(p.source);
    // A source is healthy only if every feed it backs is healthy.
    if (!prev) bySource.set(p.source, { source: p.source, ok: p.ok, observedAt: p.ok ? p.at : null, error: p.ok ? undefined : p.error });
    else
      bySource.set(p.source, {
        source: p.source,
        ok: prev.ok && p.ok,
        observedAt: [prev.observedAt, p.ok ? p.at : null].filter(Boolean).sort().pop() ?? null,
        error: prev.error ?? (p.ok ? undefined : p.error),
      });
  }
  return {
    schemaVersion: 2,
    kind: "iris_board",
    generatedAt: new Date(Math.floor(nowMs / 1000) * 1000).toISOString().replace(".000Z", "Z"),
    environment: "staging",
    instruments,
    calendar,
    filings,
    moves: buildMoves({ instruments, calendar, filings, recentEvents, nowMs }),
    sources: [...bySource.values()],
    attribution: ATTRIBUTION,
  };
}

/** Convenience for tests and one-shot builds: parse every raw feed, then combine. */
export function assembleBoard(feeds: RawFeeds, nowMs: number, recentEvents: CalendarEvent[]): Board {
  const parsed = (Object.keys(FEEDS) as FeedName[]).filter((f) => feeds[f]).map((f) => parseFeed(f, feeds[f]!, nowMs));
  return combine(parsed, nowMs, recentEvents);
}

function dedupeBy<T>(xs: T[], key: (x: T) => string): T[] {
  const seen = new Set<string>();
  return xs.filter((x) => (seen.has(key(x)) ? false : (seen.add(key(x)), true)));
}
