// Client side of the Iris board contract (iris-desk/src/types.ts, schemaVersion 2).
//
// The app trusts nothing it receives: every instrument is re-validated, a bad
// one is dropped (never zero-filled), links must be https, and freshness is
// judged from each value's own observation or publication time.

export type Group = "crypto" | "rates" | "fx" | "macro" | "odds";
export type Cadence = "realtime" | "daily" | "monthly";
export type Unit = "usd" | "percent" | "rate" | "probability" | "index" | "thousands";

export interface Instrument {
  id: string;
  group: Group;
  symbol: string;
  name: string;
  value: number;
  unit: Unit;
  changeKind: "pct" | "bp" | "pts" | "abs";
  change: { h1: number | null; h24: number | null; prior: number | null };
  cadence: Cadence;
  asOf: string;
  observedAt: string;
  source: string;
  sourceUrl: string;
  derived?: boolean;
  note?: string;
  market?: {
    liquidityUsd: number | null;
    volume24hUsd: number | null;
    volume1hUsd: number | null;
    buys1h: number | null;
    sells1h: number | null;
  };
}

export interface CalendarEvent {
  id: string;
  kind: "macro" | "fomc";
  title: string;
  at: string;
  source: string;
  sourceUrl: string;
  note?: string;
}

export interface Filing {
  id: string;
  ticker: string;
  company: string;
  form: string;
  filedAt: string;
  items: string;
  url: string;
}

export interface ContextItem {
  kind: string;
  text: string;
  at: string | null;
  source: string;
  sourceUrl: string | null;
}

export interface MoveCard {
  id: string;
  instrumentId: string;
  symbol: string;
  window: "1h" | "24h";
  movePct: number;
  observedAt: string;
  headline: string;
  context: ContextItem[];
  caveat: string;
}

export interface SourceStatus {
  source: string;
  ok: boolean;
  observedAt: string | null;
  error?: string;
}

export interface Board {
  generatedAt: string;
  generatedAtMs: number;
  environment: "staging" | "demo";
  instruments: Instrument[];
  calendar: CalendarEvent[];
  filings: Filing[];
  moves: MoveCard[];
  sources: SourceStatus[];
  attribution: string[];
}

export const BOARD_STALE_MS = 10 * 60_000;
export const REALTIME_STALE_MS = 10 * 60_000;
const MAX_FUTURE_SKEW_MS = 2 * 60_000;
const GROUPS: Group[] = ["crypto", "rates", "fx", "macro", "odds"];
const UNITS: Unit[] = ["usd", "percent", "rate", "probability", "index", "thousands"];

type R = Record<string, any>;
const isRec = (v: unknown): v is R => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 400): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const nul = (v: unknown): number | null => (fin(v) ? v : null);
const https = (v: unknown): v is string => str(v, 600) && /^https:\/\/[^\s]+$/.test(v);
const isoMs = (v: unknown): number | null => {
  if (!str(v, 40)) return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
};

function instrument(v: unknown): Instrument | null {
  if (!isRec(v)) return null;
  if (!str(v.id, 120) || !GROUPS.includes(v.group) || !str(v.symbol, 60) || !str(v.name, 200)) return null;
  if (!fin(v.value) || !UNITS.includes(v.unit)) return null;
  if (v.unit === "usd" && v.value <= 0) return null;
  if (v.unit === "probability" && (v.value < 0 || v.value > 1)) return null;
  if (!["pct", "bp", "pts", "abs"].includes(v.changeKind) || !isRec(v.change)) return null;
  if (!["realtime", "daily", "monthly"].includes(v.cadence) || !str(v.asOf, 40) || isoMs(v.observedAt) === null) return null;
  if (!str(v.source, 40) || !https(v.sourceUrl)) return null;
  const m = isRec(v.market)
    ? {
        liquidityUsd: nul(v.market.liquidityUsd),
        volume24hUsd: nul(v.market.volume24hUsd),
        volume1hUsd: nul(v.market.volume1hUsd),
        buys1h: nul(v.market.buys1h),
        sells1h: nul(v.market.sells1h),
      }
    : undefined;
  return {
    id: v.id,
    group: v.group,
    symbol: v.symbol,
    name: v.name,
    value: v.value,
    unit: v.unit,
    changeKind: v.changeKind,
    change: { h1: nul(v.change.h1), h24: nul(v.change.h24), prior: nul(v.change.prior) },
    cadence: v.cadence,
    asOf: v.asOf,
    observedAt: v.observedAt,
    source: v.source,
    sourceUrl: v.sourceUrl,
    derived: v.derived === true ? true : undefined,
    note: str(v.note, 400) ? v.note : undefined,
    market: m,
  };
}

function event(v: unknown): CalendarEvent | null {
  if (!isRec(v) || !str(v.id, 120) || !["macro", "fomc"].includes(v.kind) || !str(v.title, 80) || isoMs(v.at) === null) return null;
  if (!str(v.source, 40) || !https(v.sourceUrl)) return null;
  return { id: v.id, kind: v.kind, title: v.title, at: v.at, source: v.source, sourceUrl: v.sourceUrl, note: str(v.note) ? v.note : undefined };
}

function filing(v: unknown): Filing | null {
  if (!isRec(v) || !str(v.id, 120) || !str(v.ticker, 10) || !str(v.company, 120) || !str(v.form, 20) || isoMs(v.filedAt) === null) return null;
  if (!https(v.url) || typeof v.items !== "string") return null;
  return { id: v.id, ticker: v.ticker, company: v.company, form: v.form, filedAt: v.filedAt, items: v.items.slice(0, 120), url: v.url };
}

function move(v: unknown): MoveCard | null {
  if (!isRec(v) || !str(v.id, 200) || !str(v.instrumentId, 120) || !str(v.symbol, 60) || !["1h", "24h"].includes(v.window)) return null;
  if (!fin(v.movePct) || isoMs(v.observedAt) === null || !str(v.headline, 200) || !str(v.caveat, 200) || !Array.isArray(v.context)) return null;
  const context: ContextItem[] = v.context
    .filter((c: unknown) => isRec(c) && str(c.kind, 20) && str(c.text, 400) && str(c.source, 40))
    .map((c: R) => ({ kind: c.kind, text: c.text, at: isoMs(c.at) === null ? null : c.at, source: c.source, sourceUrl: https(c.sourceUrl) ? c.sourceUrl : null }))
    .slice(0, 12);
  return { id: v.id, instrumentId: v.instrumentId, symbol: v.symbol, window: v.window, movePct: v.movePct, observedAt: v.observedAt, headline: v.headline, context, caveat: v.caveat };
}

function keep<T>(xs: unknown, f: (x: unknown) => T | null, max: number): T[] {
  if (!Array.isArray(xs)) return [];
  const out: T[] = [];
  for (const x of xs.slice(0, max * 2)) {
    const y = f(x);
    if (y) out.push(y);
    if (out.length >= max) break;
  }
  return out;
}

export function parseBoard(payload: unknown, nowMs: number): Board | null {
  if (!isRec(payload) || payload.schemaVersion !== 2 || payload.kind !== "iris_board") return null;
  if (payload.environment !== "staging" && payload.environment !== "demo") return null;
  const generatedAtMs = isoMs(payload.generatedAt);
  if (generatedAtMs === null || generatedAtMs > nowMs + MAX_FUTURE_SKEW_MS) return null;
  const instruments = keep(payload.instruments, instrument, 200);
  const seen = new Set<string>();
  return {
    generatedAt: payload.generatedAt as string,
    generatedAtMs,
    environment: payload.environment,
    instruments: instruments.filter((i) => (seen.has(i.id) ? false : (seen.add(i.id), true))),
    calendar: keep(payload.calendar, event, 20),
    filings: keep(payload.filings, filing, 20),
    moves: keep(payload.moves, move, 10),
    sources: keep(
      payload.sources,
      (s) =>
        isRec(s) && str(s.source, 40) && typeof s.ok === "boolean"
          ? { source: s.source, ok: s.ok, observedAt: isoMs(s.observedAt) === null ? null : s.observedAt, error: str(s.error, 80) ? s.error : undefined }
          : null,
      20,
    ),
    attribution: Array.isArray(payload.attribution) ? payload.attribution.filter((a: unknown) => str(a, 400)).slice(0, 20) : [],
  };
}

export type Freshness = "fresh" | "published" | "stale";

/** Realtime values age from their observation; daily/monthly from publication. */
export function instrumentFreshness(i: Instrument, nowMs: number): Freshness {
  if (i.cadence === "realtime") return nowMs - Date.parse(i.observedAt) > REALTIME_STALE_MS ? "stale" : "fresh";
  // Daily series publish on business days; allow a long weekend plus a holiday.
  const asOfMs = Date.parse(i.cadence === "monthly" ? `${i.asOf}-01T00:00:00Z` : `${i.asOf}T00:00:00Z`);
  if (!Number.isFinite(asOfMs)) return "stale";
  const limit = i.cadence === "daily" ? 5 * 86400_000 : 75 * 86400_000;
  return nowMs - asOfMs > limit ? "stale" : "published";
}

export function boardFreshness(b: Board, nowMs: number): "fresh" | "stale" {
  return nowMs - b.generatedAtMs > BOARD_STALE_MS ? "stale" : "fresh";
}

/** Observation used by price alerts, derived from a board instrument. */
export interface Observation {
  instrumentId: string;
  observationId: string;
  observedAt: string;
  observedAtMs: number;
  value: number;
  source: string;
}

export function observationOf(i: Instrument): Observation {
  return {
    instrumentId: i.id,
    observationId: `${i.source}:${i.id}:${i.observedAt}`,
    observedAt: i.observedAt,
    observedAtMs: Date.parse(i.observedAt),
    value: i.value,
    source: i.source,
  };
}
