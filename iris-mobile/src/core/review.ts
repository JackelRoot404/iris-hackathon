// Seeker trader review, client side: validate the desk's review report and word
// it. Read-only: nothing here builds, signs or sends a transaction, and nothing
// is stored — the report lives in memory for as long as it is on screen.

import { cleanSymbol } from "./holdings";

/** Every verdict the desk can reach. A test here fails if the desk grows one
 *  this app cannot word. */
export const VERDICTS = ["no_history", "unreadable", "no_trades", "too_few", "flipper", "swing", "accumulator", "active", "mixed"] as const;
export type Verdict = (typeof VERDICTS)[number];

/** Every note the desk can attach, each with wording below. */
export const REVIEW_NOTES = ["window_only", "sol_only", "short_history", "transfers_excluded", "t2t_excluded", "bundle_excluded", "failed_excluded", "unreadable_rows", "not_advice"] as const;
export type ReviewNote = (typeof REVIEW_NOTES)[number];

export interface ReviewPosition {
  symbol: string | null;
  spentSol: string;
  receivedSol: string;
  netSol: string;
  buys: number;
  sells: number;
  firstAtMs: number;
  lastAtMs: number;
  /** Seconds between this position's first buy and last sell, or null when it
   *  was never a round trip. */
  holdSecs: number | null;
  /** True when nothing was sold in this window: an open position, whose net is
   *  not a result. Absent on an older desk's report, and then false. */
  held: boolean;
}

export interface ReviewReport {
  observedAt: string;
  observedAtMs: number;
  window: { requested: number; scanned: number; failed: number; unreadable: number; undated: number; fromMs: number | null; toMs: number | null };
  activity: {
    buys: number;
    sells: number;
    tokenToToken: number;
    complex: number;
    tokensTraded: number;
    transfersIn: number;
    transfersOut: number;
    solSpent: string;
    solReceived: string;
    netSol: string;
    feesSol: string;
    minTradeSol: string;
  };
  positions: ReviewPosition[];
  counts: { positions: number; roundTrips: number; winners: number; losers: number; medianHoldSecs: number | null };
  verdict: Verdict;
  notes: ReviewNote[];
  /** False when the desk could not name tokens: symbols stay hidden rather than
   *  shown wrong. */
  namesOk: boolean;
}

type R = Record<string, any>;
const isRec = (v: unknown): v is R => typeof v === "object" && v !== null && !Array.isArray(v);
const MAX_FUTURE_SKEW_MS = 2 * 60_000;
// Exact decimal SOL, as the desk sends it: never a float, never exponent.
const SOL = /^-?[0-9]{1,15}(?:\.[0-9]{1,9})?$/;
const SOL_POS = /^[0-9]{1,15}(?:\.[0-9]{1,9})?$/;
const MAX_COUNT = 1_000_000;

const int = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= MAX_COUNT ? v : null);
const isoMs = (v: unknown): number | null => {
  if (typeof v !== "string" || v.length > 40) return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
};

/** Strict on every number, tolerant only where a stray field cannot mislead:
 *  unknown notes are dropped, extra positions are cut and a refused symbol
 *  stays null. Anything that would put a wrong number on screen ends the
 *  parse, and the caller keeps whatever it had. */
export function parseReview(payload: unknown, nowMs: number): ReviewReport | null {
  if (!isRec(payload)) return null;
  if (payload.kind !== "iris_review" || payload.schemaVersion !== 1 || payload.environment !== "staging") return null;
  const observedAtMs = isoMs(payload.observedAt);
  if (observedAtMs === null || observedAtMs > nowMs + MAX_FUTURE_SKEW_MS) return null;

  const w = isRec(payload.window) ? payload.window : null;
  if (!w) return null;
  const wNums = [int(w.requested), int(w.scanned), int(w.failed), int(w.unreadable), int(w.undated)];
  if (wNums.some((n) => n === null)) return null;
  const fromMs = w.from === null ? null : isoMs(w.from);
  const toMs = w.to === null ? null : isoMs(w.to);
  if ((w.from !== null && fromMs === null) || (w.to !== null && toMs === null)) return null;

  const a = isRec(payload.activity) ? payload.activity : null;
  if (!a) return null;
  const aNums = [int(a.buys), int(a.sells), int(a.tokenToToken), int(a.complex), int(a.tokensTraded), int(a.transfersIn), int(a.transfersOut)];
  if (aNums.some((n) => n === null)) return null;
  const sols = [a.solSpent, a.solReceived, a.netSol, a.feesSol, a.minTradeSol];
  if (sols.some((s) => typeof s !== "string")) return null;
  if (!SOL_POS.test(a.solSpent) || !SOL_POS.test(a.solReceived) || !SOL.test(a.netSol) || !SOL_POS.test(a.feesSol) || !SOL_POS.test(a.minTradeSol)) return null;

  const c = isRec(payload.counts) ? payload.counts : null;
  if (!c) return null;
  const cNums = [int(c.positions), int(c.roundTrips), int(c.winners), int(c.losers)];
  if (cNums.some((n) => n === null)) return null;
  const medianHoldSecs = c.medianHoldSecs === null ? null : int(c.medianHoldSecs);
  if (c.medianHoldSecs !== null && medianHoldSecs === null) return null;

  const code = isRec(payload.verdict) && typeof payload.verdict.code === "string" ? payload.verdict.code : null;
  if (!code || !(VERDICTS as readonly string[]).includes(code)) return null;

  const notes: ReviewNote[] = [];
  if (Array.isArray(payload.notes)) {
    for (const n of payload.notes) {
      if (typeof n === "string" && (REVIEW_NOTES as readonly string[]).includes(n) && !notes.includes(n as ReviewNote)) notes.push(n as ReviewNote);
    }
  }

  const positions: ReviewPosition[] = [];
  if (Array.isArray(payload.positions)) {
    for (const row of payload.positions.slice(0, 5)) {
      if (!isRec(row)) continue;
      const firstAtMs = isoMs(row.firstAt);
      const lastAtMs = isoMs(row.lastAt);
      const buys = int(row.buys);
      const sells = int(row.sells);
      if (firstAtMs === null || lastAtMs === null || buys === null || sells === null) continue;
      if (typeof row.spentSol !== "string" || !SOL_POS.test(row.spentSol)) continue;
      if (typeof row.receivedSol !== "string" || !SOL_POS.test(row.receivedSol)) continue;
      if (typeof row.netSol !== "string" || !SOL.test(row.netSol)) continue;
      const holdSecs = row.holdSecs === null ? null : int(row.holdSecs);
      if (row.holdSecs !== null && holdSecs === null) continue;
      const held = row.held === true;
      positions.push({ symbol: cleanSymbol(row.symbol), spentSol: row.spentSol, receivedSol: row.receivedSol, netSol: row.netSol, buys, sells, firstAtMs, lastAtMs, holdSecs, held });
    }
  }

  const namesOk = Array.isArray(payload.sources) && payload.sources.some((s: unknown) => isRec(s) && s.source === "dexscreener" && s.ok === true);

  return {
    observedAt: payload.observedAt as string,
    observedAtMs,
    window: { requested: wNums[0]!, scanned: wNums[1]!, failed: wNums[2]!, unreadable: wNums[3]!, undated: wNums[4]!, fromMs, toMs },
    activity: {
      buys: aNums[0]!,
      sells: aNums[1]!,
      tokenToToken: aNums[2]!,
      complex: aNums[3]!,
      tokensTraded: aNums[4]!,
      transfersIn: aNums[5]!,
      transfersOut: aNums[6]!,
      solSpent: a.solSpent,
      solReceived: a.solReceived,
      netSol: a.netSol,
      feesSol: a.feesSol,
      minTradeSol: a.minTradeSol,
    },
    positions,
    counts: { positions: cNums[0]!, roundTrips: cNums[1]!, winners: cNums[2]!, losers: cNums[3]!, medianHoldSecs },
    verdict: code as Verdict,
    notes,
    namesOk,
  };
}

// ---------------------------------------------------------------- wording

/** Exact decimal SOL, shortened for display only. The full value is in the
 *  report; this never changes what the number is. */
export function solLabel(v: string, sign = false): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return v;
  const abs = Math.abs(n);
  const body =
    abs === 0
      ? "0"
      : abs >= 1000
        ? abs.toLocaleString("en-US", { maximumFractionDigits: 2 })
        : abs >= 0.0001
          ? abs.toLocaleString("en-US", { maximumFractionDigits: 6 })
          : "<0.0001";
  return `${n < 0 ? "\u2212" : sign && n > 0 ? "+" : ""}${body} SOL`;
}

export function holdLabel(secs: number): string {
  if (secs < 3600) return `${Math.max(1, Math.round(secs / 60))} min`;
  if (secs < 48 * 3600) return `${Math.round(secs / 3600)} h`;
  return `${Math.round(secs / 86400)} d`;
}

const utcOf = (ms: number) => {
  const s = new Date(ms).toISOString();
  return `${s.slice(0, 10)} ${s.slice(11, 16)} UTC`;
};

export function windowLabel(r: ReviewReport): string {
  const n = r.window.scanned;
  const tx = `${n} transaction${n === 1 ? "" : "s"}`;
  return r.window.fromMs === null || r.window.toMs === null ? tx : `${tx} · ${utcOf(r.window.fromMs)} \u2192 ${utcOf(r.window.toMs)}`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Swaps the report counted: SOL legs, token-to-token, and bundles. One
 *  definition, used by the card and the full review, that matches the desk. */
export const swapCount = (r: ReviewReport) => r.activity.buys + r.activity.sells + r.activity.tokenToToken + r.activity.complex;

export function verdictCopy(r: ReviewReport): { label: string; blurb: string } {
  const a = r.activity;
  const swaps = swapCount(r);
  switch (r.verdict) {
    case "no_history":
      return { label: "No history yet", blurb: "Iris couldn't find any recent transactions for this wallet." };
    case "unreadable":
      return { label: "Couldn't read it", blurb: "Iris couldn't read this wallet's newest transactions, so it is showing nothing rather than a wrong count. Try again in a minute." };
    case "no_trades":
      return { label: "No swaps yet", blurb: `Nothing swapped in the ${plural(r.window.scanned, "transaction")} Iris read \u2014 transfers only, or nothing at all.` };
    case "too_few":
      return { label: "Just getting started", blurb: `Only ${plural(swaps, "swap")} in this window. A few more trades and the answer gets sharper.` };
    case "flipper":
      return { label: "Quick flipper", blurb: "Most round trips here close within hours: you buy and sell quickly." };
    case "swing":
      return { label: "In and out", blurb: "Your round trips run from hours to a few days \u2014 not day-trading, not deep holding." };
    case "accumulator":
      return { label: "Accumulator", blurb: `${plural(a.buys, "buy")} against ${plural(a.sells, "sell")}: you mostly hold what you buy.` };
    case "active":
      return { label: "High activity", blurb: `${plural(swaps, "swap")} across ${plural(a.tokensTraded, "token")} in the window Iris read.` };
    case "mixed":
      return { label: "All-rounder", blurb: "A mix of quick exits and longer holds \u2014 no single style dominates." };
  }
}

export const NOTE_TEXT: Record<ReviewNote, string> = {
  window_only: "This reads only this wallet's most recent transactions. Older history is not in it.",
  sol_only: "Amounts are in SOL, taken from the transactions themselves \u2014 fees and account rent included. Iris has no historical USD prices, so nothing is converted to dollars.",
  short_history: "The window covers less than a week, so the verdict is early.",
  transfers_excluded: "Tokens that arrived or left without a swap count as transfers, not trades.",
  t2t_excluded: "Token-to-token swaps are counted, never valued: Iris has no price for the token that left.",
  bundle_excluded: "Transactions that moved several tokens at once are counted, not split between them.",
  failed_excluded: "Failed transactions are skipped \u2014 they moved nothing.",
  unreadable_rows: "Some transactions couldn't be read and are not counted.",
  not_advice: "This is a read of public chain data. It is not financial advice.",
};
