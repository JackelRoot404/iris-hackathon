// "Why did it move?" cards.
//
// Deterministic rules only: when a tracked token makes an outsized move, list
// what Iris could observe in the same window (flow, liquidity, breadth, macro
// releases, FOMC decisions, filings, odds swings), each with its time and
// source. No generated prose and no claim of causation.

import { round } from "./csv.ts";
import type { CalendarEvent, ContextItem, Filing, Instrument, MoveCard } from "./types.ts";

export const MOVE_THRESHOLDS = { h1: 3, h24: 8 } as const;
const MAX_CARDS = 5;
const BREADTH_MIN_PCT = 1;
const THIN_LIQUIDITY_USD = 250_000;
const LOOKBACK_MS = 24 * 3600_000;
const ODDS_SWING_PTS = { h1: 3, h24: 5 } as const;
export const CAVEAT = "Context Iris could see in the same window, not proof of cause.";

export interface MoveInputs {
  instruments: Instrument[];
  calendar: CalendarEvent[];
  filings: Filing[];
  /** Scheduled events that have already happened (kept from earlier boards). */
  recentEvents?: CalendarEvent[];
  nowMs: number;
}

const usdShort = (n: number) =>
  n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}K` : `$${Math.round(n)}`;

export function ago(ms: number): string {
  const mins = Math.max(0, Math.round(ms / 60_000));
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

export function buildMoves({ instruments, calendar, filings, recentEvents = [], nowMs }: MoveInputs): MoveCard[] {
  const crypto = instruments.filter((i) => i.group === "crypto");
  const candidates: { inst: Instrument; window: "1h" | "24h"; pct: number }[] = [];
  for (const inst of crypto) {
    const { h1, h24 } = inst.change;
    if (h1 !== null && Math.abs(h1) >= MOVE_THRESHOLDS.h1) candidates.push({ inst, window: "1h", pct: h1 });
    else if (h24 !== null && Math.abs(h24) >= MOVE_THRESHOLDS.h24) candidates.push({ inst, window: "24h", pct: h24 });
  }
  candidates.sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct));

  const past = dedupe([...calendar, ...recentEvents]).filter((e) => {
    const t = Date.parse(e.at);
    return t <= nowMs && nowMs - t <= LOOKBACK_MS;
  });
  const recentFilings = filings.filter((f) => {
    const t = Date.parse(f.filedAt);
    return t <= nowMs && nowMs - t <= LOOKBACK_MS;
  });

  return candidates.slice(0, MAX_CARDS).map(({ inst, window, pct }) => {
    const key = window === "1h" ? "h1" : "h24";
    const span = window === "1h" ? "this hour" : "over 24 hours";
    const dir = pct > 0 ? "up" : "down";
    const context: ContextItem[] = [];

    const m = inst.market;
    if (m && m.buys1h !== null && m.sells1h !== null) {
      const avgHour = m.volume24hUsd !== null && m.volume24hUsd > 0 ? m.volume24hUsd / 24 : null;
      const vol =
        m.volume1hUsd !== null
          ? `; volume ${usdShort(m.volume1hUsd)}${avgHour ? `, ${(m.volume1hUsd / avgHour).toFixed(1)}× its average hour` : ""}`
          : "";
      context.push({
        kind: "flow",
        text: `${m.buys1h} buys vs ${m.sells1h} sells in the last hour${vol}.`,
        at: inst.observedAt,
        source: inst.source,
        sourceUrl: inst.sourceUrl,
      });
    }
    if (m && m.liquidityUsd !== null && m.liquidityUsd < THIN_LIQUIDITY_USD) {
      context.push({
        kind: "liquidity",
        text: `Thin pool: ${usdShort(m.liquidityUsd)} of liquidity, so modest trades can move the price.`,
        at: inst.observedAt,
        source: inst.source,
        sourceUrl: inst.sourceUrl,
      });
    }

    const tracked = crypto.filter((c) => c.change[key] !== null);
    const same = tracked.filter((c) => {
      const v = c.change[key] as number;
      return pct > 0 ? v >= BREADTH_MIN_PCT : v <= -BREADTH_MIN_PCT;
    });
    let breadth: string;
    if (same.length >= Math.ceil(tracked.length * 0.6)) {
      breadth = `${same.length} of ${tracked.length} tracked tokens are ${dir} more than ${BREADTH_MIN_PCT}% ${span}: a market-wide move.`;
    } else if (same.length <= 1) {
      breadth = `Only ${inst.symbol} is ${dir} more than ${BREADTH_MIN_PCT}% ${span} among ${tracked.length} tracked tokens: the move looks specific to it.`;
    } else {
      breadth = `${same.length} of ${tracked.length} tracked tokens are ${dir} more than ${BREADTH_MIN_PCT}% ${span}.`;
    }
    context.push({ kind: "breadth", text: breadth, at: inst.observedAt, source: "iris", sourceUrl: null });

    for (const e of past) {
      context.push({
        kind: e.kind,
        text: `${e.title} was released ${ago(nowMs - Date.parse(e.at))} before this reading.`,
        at: e.at,
        source: e.source,
        sourceUrl: e.sourceUrl,
      });
    }
    for (const f of recentFilings) {
      context.push({
        kind: "filing",
        text: `${f.ticker} filed an ${f.form}${f.items ? ` (${f.items})` : ""} ${ago(nowMs - Date.parse(f.filedAt))} before this reading.`,
        at: f.filedAt,
        source: "sec",
        sourceUrl: f.url,
      });
    }
    const swingKey = window === "1h" ? "h1" : "h24";
    for (const o of instruments.filter((i) => i.group === "odds")) {
      const swing = o.change[swingKey];
      if (swing === null || Math.abs(swing) < ODDS_SWING_PTS[swingKey]) continue;
      context.push({
        kind: "odds",
        text: `Polymarket “${o.name}” moved ${swing > 0 ? "+" : ""}${swing.toFixed(1)} pts to ${Math.round(o.value * 100)}% ${window === "1h" ? "in the last hour" : "over 24 hours"}.`,
        at: o.asOf,
        source: "polymarket",
        sourceUrl: o.sourceUrl,
      });
    }
    if (!context.some((c) => ["macro", "fomc", "filing", "odds"].includes(c.kind))) {
      context.push({
        kind: "none",
        text: "No scheduled macro release, FOMC decision, tracked filing or large odds swing in the last 24 hours.",
        at: null,
        source: "iris",
        sourceUrl: null,
      });
    }

    return {
      id: `move:${inst.id}:${window}:${inst.observedAt}`,
      instrumentId: inst.id,
      symbol: inst.symbol,
      window,
      movePct: round(pct, 2),
      observedAt: inst.observedAt,
      headline: `${inst.symbol} is ${dir} ${Math.abs(pct).toFixed(1)}% ${window === "1h" ? "in the last hour" : "over 24 hours"}.`,
      context,
      caveat: CAVEAT,
    };
  });
}

function dedupe(events: CalendarEvent[]): CalendarEvent[] {
  const seen = new Set<string>();
  return events.filter((e) => (seen.has(e.id) ? false : (seen.add(e.id), true)));
}
