// Strict private prototype contract. No transaction or signing functionality.
import type { CalendarEvent } from "./board";

export const FLASH_DOCS = "https://docs.flash.trade/flash-trade/flash-trade-protocol/build-on-flash/flash-trade-v2/reference/account-and-positions";
export const CG_URL = "https://www.coingecko.com/en/api";
export interface PerpPosition {
  id: string; symbol: string; collateralSymbol: string; side: "long" | "short";
  entryPriceUsd: string | null; sizeUsd: string | null; sizeSol: string | null;
  collateralUsd: string | null; pnlUsd: string | null; liquidationPriceUsd: string | null;
  leverage: string | null; supported: boolean; unsupportedReason: string | null;
}
export interface PerpsReport {
  kind: "iris_perps"; schemaVersion: 1; environment: "staging"; mode: "live" | "demo";
  venue: "flash"; observedAt: string; sourceAt: string | null; sourceUrl: string;
  state: "positions" | "empty" | "not_indexed"; positions: PerpPosition[];
  mark: { priceUsd: string | null; observedAt: string | null }; hasOpenOrders: boolean; slot: null;
}
export interface HistoryDay { startAt: string; endAt: string; startPriceUsd: string; endPriceUsd: string; changePct: number }
export interface HistoryReport {
  kind: "iris_history"; schemaVersion: 1; asset: "SOL"; provider: "coingecko"; mode: "live" | "demo";
  observedAt: string; asOf: string; attribution: string; sourceUrl: string; days: HistoryDay[]; cacheExpiresAt: string;
}
type R = Record<string, unknown>;
const rec = (v: unknown): v is R => !!v && typeof v === "object" && !Array.isArray(v);
const iso = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(v) && Number.isFinite(Date.parse(v));
const time = (v: unknown, now: number): v is string => iso(v) && Date.parse(v) <= now + 60_000 && Date.parse(v) > 0;
const dec = (v: unknown, signed = false): v is string => typeof v === "string" && v.length <= 60 && (signed ? /^-?\d{1,24}(\.\d{1,24})?$/ : /^\d{1,24}(\.\d{1,24})?$/).test(v) && Number.isFinite(Number(v));
// Venue decimals use exactly the desk grammar (iris-desk/src/perps.ts DECIMAL and
// MAX_INT_DIGITS): up to 30 integer and 30 fractional digits, at most 15
// significant integer digits (the desk turns larger values into null). Checked
// as text, never through Number. History keeps its own `dec` grammar above.
const VENUE_DEC = /^(-?)(\d{1,30})(?:\.(\d{1,30}))?$/;
const VENUE_INT_DIGITS = 15;
const venueDec = (v: unknown, signed: boolean, positive: boolean): v is string => {
  const m = typeof v === "string" ? VENUE_DEC.exec(v) : null;
  return !!m && (signed || !m[1]) && m[2].replace(/^0+/, "").length <= VENUE_INT_DIGITS && (!positive || /[1-9]/.test(v as string));
};
const nullable = (v: unknown, signed = false, positive = false): v is string | null => v === null || venueDec(v, signed, positive);
// Exactly the desk SYMBOL grammar: mixed-case alphanumeric, shown unchanged.
const symbol = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9]{1,16}$/.test(v);
// Exactly the desk's UnsupportedReason enum (iris-desk/src/perps.ts) or null.
const REASONS = ["unsupported_market", "multiple_positions", "open_orders", "missing_size"];

export function parsePerps(v: unknown, now: number): PerpsReport | null {
  if (!rec(v) || v.kind !== "iris_perps" || v.schemaVersion !== 1 || v.environment !== "staging" || v.venue !== "flash" || !["live", "demo"].includes(String(v.mode)) || v.sourceUrl !== FLASH_DOCS || !time(v.observedAt, now) || !(v.sourceAt === null || time(v.sourceAt, now)) || v.slot !== null || typeof v.hasOpenOrders !== "boolean") return null;
  if (v.sourceAt !== null && Date.parse(v.sourceAt as string) > Date.parse(v.observedAt) + 60_000) return null;
  if (!Array.isArray(v.positions) || v.positions.length > 20 || !["positions", "empty", "not_indexed"].includes(String(v.state)) || (v.state === "positions") !== (v.positions.length > 0)) return null;
  if (!rec(v.mark) || !nullable(v.mark.priceUsd, false, true) || !(v.mark.observedAt === null || time(v.mark.observedAt, now))) return null;
  const ids = new Set<string>();
  for (const p of v.positions) {
    if (!rec(p) || typeof p.id !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(p.id) || ids.has(p.id) || !symbol(p.symbol) || !symbol(p.collateralSymbol) || !["long", "short"].includes(String(p.side)) || typeof p.supported !== "boolean" || !(p.unsupportedReason === null || (typeof p.unsupportedReason === "string" && REASONS.includes(p.unsupportedReason)))) return null;
    for (const k of ["entryPriceUsd", "sizeUsd", "sizeSol", "collateralUsd", "liquidationPriceUsd", "leverage"]) if (!nullable(p[k], false, true)) return null;
    if (!nullable(p.pnlUsd, true)) return null;
    ids.add(p.id);
  }
  return v as unknown as PerpsReport;
}

export function parseHistory(v: unknown, now: number): HistoryReport | null {
  if (!rec(v) || v.kind !== "iris_history" || v.schemaVersion !== 1 || v.asset !== "SOL" || v.provider !== "coingecko" || !["live", "demo"].includes(String(v.mode)) || v.sourceUrl !== CG_URL || v.attribution !== "Data provided by CoinGecko" || !time(v.observedAt, now) || !time(v.asOf, now) || !iso(v.cacheExpiresAt) || !Array.isArray(v.days) || !v.days.length || v.days.length > 8) return null;
  if (now - Date.parse(v.asOf) > 48 * 3600_000 || Date.parse(v.cacheExpiresAt) < Date.parse(v.observedAt) || Date.parse(v.cacheExpiresAt) - Date.parse(v.observedAt) > 3600_000) return null;
  let previousEnd = 0;
  for (const d of v.days) {
    if (!rec(d) || !time(d.startAt, now) || !time(d.endAt, now) || !dec(d.startPriceUsd) || Number(d.startPriceUsd) <= 0 || !dec(d.endPriceUsd) || Number(d.endPriceUsd) <= 0 || typeof d.changePct !== "number" || !Number.isFinite(d.changePct)) return null;
    const start = Date.parse(d.startAt), end = Date.parse(d.endAt), duration = end - start;
    if (start < previousEnd || duration < 18 * 3600_000 || duration > 30 * 3600_000 || end > Date.parse(v.asOf) || Math.abs(d.changePct - (Number(d.endPriceUsd) / Number(d.startPriceUsd) - 1) * 100) > 0.0001) return null;
    previousEnd = end;
  }
  if (Date.parse(v.asOf) !== previousEnd) return null;
  return v as unknown as HistoryReport;
}

const fresh = (at: string | null, now: number) => at !== null && time(at, now) && now - Date.parse(at) <= 120_000;
export function scenarioGate(r: PerpsReport, now: number): string | null {
  if (r.state !== "positions" || r.positions.length !== 1) return "One supported SOL position is required.";
  const p = r.positions[0];
  if (!p.supported || p.symbol !== "SOL" || p.collateralSymbol !== "USDC") return "Only one SOL / USDC position is supported for a scenario.";
  if (r.hasOpenOrders) return "Open orders can change exposure. Scenario unavailable.";
  if (!venueDec(p.sizeSol, false, true) || !venueDec(r.mark.priceUsd, false, true)) return "Source position size or mark is unavailable.";
  if (!r.sourceAt) return "The venue does not provide an account timestamp. Live scenario is disabled.";
  if (!fresh(r.sourceAt, now) || !fresh(r.mark.observedAt, now) || !fresh(r.observedAt, now)) return "Snapshot is stale or un-timestamped. Read again before a scenario.";
  return null;
}

// Exact rational display arithmetic: never calculate with account decimal floats.
// Inputs become BigInt numerators over SCALE (it covers every fractional digit
// the venue grammar accepts, 30); anything else is refused, not coerced. The
// target and PnL stay exact numerators over a known denominator: nothing is
// divided before the single half-away-from-zero rounding to 8 decimals, and the
// estimate is compared by cross-multiplication. No margin model.
const FRAC_DIGITS = 30;
const SCALE = 10n ** BigInt(FRAC_DIGITS);
function fixed(s: string): bigint {
  const m = VENUE_DEC.exec(s);
  if (!m) throw new RangeError("not a venue decimal");
  return (BigInt(m[2]) * SCALE + BigInt((m[3] ?? "").padEnd(FRAC_DIGITS, "0"))) * (m[1] ? -1n : 1n);
}
const OUT = 100_000_000n; // 8 output decimals
/** num/den (den > 0) rounded once to 8 decimals, half away from zero; never "-0". */
function display(num: bigint, den: bigint): string {
  const neg = num < 0n; const a = neg ? -num : num;
  const rounded = (2n * a * OUT + den) / (2n * den); // floor(a/den*1e8 + 1/2)
  const frac = (rounded % OUT).toString().padStart(8, "0").replace(/0+$/, "");
  return `${neg && rounded !== 0n ? "-" : ""}${rounded / OUT}${frac ? `.${frac}` : ""}`;
}
const PCT_DEN = 1_000_000n; // pct has 4 decimals: shock factor is k / 1e6
export interface ExactScenario { priceUsd: string; pnlChangeUsd: string; crossesEstimate: boolean | null }
/** The exact-ratio core, shared by the historical v1 scenario and the
 *  explicitly demo-only Phoenix scenario. Inputs are venue decimal strings;
 *  anything outside the grammar (or a pct outside ±50 with more than four
 *  decimals) is refused, never coerced. The mathematical contract is the one
 *  the LE-1 vectors and the rational property tests pin. */
export function exactPriceScenario(i: { markPriceUsd: string | null; sizeBase: string | null; side: "long" | "short"; liquidationPriceUsd: string | null }, pct: number): ExactScenario | null {
  if (!Number.isFinite(pct) || Math.abs(pct) > 50 || Math.abs(pct * 10000 - Math.round(pct * 10000)) > 1e-7) return null;
  if (!venueDec(i.markPriceUsd, false, true) || !venueDec(i.sizeBase, false, true) || !nullable(i.liquidationPriceUsd, false, true)) return null;
  if (i.side !== "long" && i.side !== "short") return null;
  const mark = fixed(i.markPriceUsd), units = fixed(i.sizeBase);
  const k = BigInt(Math.round(pct * 10000));
  const targetNum = mark * (PCT_DEN + k); // target = targetNum / (SCALE*PCT_DEN), exact
  const pnlNum = units * mark * k * (i.side === "long" ? 1n : -1n); // PnL = pnlNum / (SCALE*SCALE*PCT_DEN), exact
  const liq = i.liquidationPriceUsd ? fixed(i.liquidationPriceUsd) * PCT_DEN : null; // liq on the target's denominator
  return {
    priceUsd: display(targetNum, SCALE * PCT_DEN),
    pnlChangeUsd: display(pnlNum, SCALE * SCALE * PCT_DEN),
    crossesEstimate: liq === null ? null : i.side === "long" ? targetNum <= liq : targetNum >= liq,
  };
}
export function scenario(r: PerpsReport, pct: number, now: number): ExactScenario | null {
  if (scenarioGate(r, now)) return null;
  const p = r.positions[0];
  return exactPriceScenario({ markPriceUsd: r.mark.priceUsd, sizeBase: p.sizeSol, side: p.side, liquidationPriceUsd: p.liquidationPriceUsd }, pct);
}

/** A foreground-only status banner, never a notification or background promise. */
export function proximity(r: PerpsReport, now: number): string | null {
  if (r.mode !== "live" || scenarioGate(r, now)) return null;
  const p = r.positions[0];
  if (!venueDec(p.liquidationPriceUsd, false, true)) return null;
  // Exact BigInt comparison: Number would collapse long venue fractions onto mark.
  const mark = fixed(r.mark.priceUsd!), liq = fixed(p.liquidationPriceUsd);
  const gap = p.side === "long" ? mark - liq : liq - mark;
  // A negative gap means mark is already beyond the estimate: stale or inconsistent, not "near".
  if (gap < 0n) return "Mark is already past the venue's liquidation estimate; the estimate may be stale or inconsistent. Read again. Foreground snapshot only.";
  if (gap * 100n > 5n * mark) return null;
  const hundredths = (gap * 20_000n + mark) / (2n * mark); // gap/mark as % with 2 decimals, half-up
  return `Within ${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, "0")}% of the venue's liquidation estimate. Foreground snapshot only.`;
}

export function nearestEvent(events: CalendarEvent[], now: number): CalendarEvent | null {
  return events.filter(e => time(e.at, Number.MAX_SAFE_INTEGER) && Date.parse(e.at) > now && /^https:\/\/(?:www\.)?(?:bls\.gov|federalreserve\.gov)\//.test(e.sourceUrl)).sort((a,b) => Date.parse(a.at)-Date.parse(b.at))[0] ?? null;
}
export function demoPerps(now: number): PerpsReport {
  const at = new Date(now).toISOString();
  return { kind: "iris_perps", schemaVersion: 1, environment: "staging", mode: "demo", venue: "flash", observedAt: at, sourceAt: at, sourceUrl: FLASH_DOCS, state: "positions", slot: null, hasOpenOrders: false,
    mark: { priceUsd: "150", observedAt: at }, positions: [{ id: "11111111111111111111111111111111", symbol: "SOL", collateralSymbol: "USDC", side: "long", entryPriceUsd: "145", sizeUsd: "1500", sizeSol: "10", collateralUsd: "300", pnlUsd: "50", liquidationPriceUsd: "123", leverage: "5", supported: true, unsupportedReason: null }] };
}
export function demoHistory(now: number): HistoryReport {
  const day = 86400_000, end = Math.floor(now / day) * day;
  const values = [154, 150, 153, 148, 151, 149, 150];
  const days = values.slice(1).map((p, i) => ({ startAt: new Date(end - (6-i)*day).toISOString(), endAt: new Date(end - (5-i)*day).toISOString(), startPriceUsd: String(values[i]), endPriceUsd: String(p), changePct: (p/values[i]-1)*100 }));
  return { kind: "iris_history", schemaVersion: 1, asset: "SOL", provider: "coingecko", mode: "demo", observedAt: new Date(now).toISOString(), asOf: new Date(end).toISOString(), attribution: "Data provided by CoinGecko", sourceUrl: CG_URL, days, cacheExpiresAt: new Date(now + 3600_000).toISOString() };
}
