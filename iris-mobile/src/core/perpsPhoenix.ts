// Phoenix schema-v2 perps envelope: the app's strict validator, the explicitly
// synthetic Phoenix-shaped demo, and a demo-only price scenario. No
// transaction, signing, alert, polling or position storage functionality.
//
// The validator re-derives every relation the desk's classifier guarantees
// (iris-desk/src/perps-phoenix.ts classifyPhoenix + perps-phoenix-service.ts)
// and refuses the whole report on any contradiction: unknown versions or
// tags, extra or missing fields, a fabricated clock, a duplicate identity, a
// size that is not the exact lot shift, or a reason list that disagrees with
// the envelope. Venue numbers are checked as text and never through Number.
import { exactPriceScenario, type ExactScenario } from "./perps";

export const PHOENIX_ORIGIN = "https://perp-api.phoenix.trade";
/** Fixture pins accepted by the desk. Neither is proof of the live symbol. */
export const PHOENIX_SYMBOL_PINS = ["SOL", "SOL-PERP"] as const;
export const PHOENIX_WIRE_PROFILES = ["openapi-v1", "sdk-930d6004-v1"] as const;
/** In priority order (iris-desk PHOENIX_REASONS; a contract test pins it). */
export const PHOENIX_REASONS = [
  "incomplete_context",
  "margin_inconsistent",
  "unsupported_market",
  "market_unknown",
  "market_inactive",
  "missing_size",
  "cross_margin",
  "multiple_positions",
  "margin_unavailable",
  "spot_collateral",
  "open_orders",
  "triggers",
  "splines",
  "escrow",
] as const;
export type PhoenixReason = (typeof PHOENIX_REASONS)[number];
export const PHOENIX_REASON_TEXT: Record<PhoenixReason, string> = {
  incomplete_context: "Part of the account was not shown by the source, so it is unknown, not empty.",
  margin_inconsistent: "The source contradicts itself (margin entries or value signs that do not match the rows).",
  unsupported_market: "Not the one configured SOL market; shown as reported, never converted to SOL.",
  market_unknown: "The market details could not be read, so size in SOL and market status are unknown.",
  market_inactive: "The market is not active.",
  missing_size: "No usable size: a zero-lot row or a size outside the exact display bound.",
  cross_margin: "Cross margin: collateral is shared across the subaccount, not tied to this row.",
  multiple_positions: "More than one open position across the account.",
  margin_unavailable: "The venue's margin figures for this row are unavailable.",
  spot_collateral: "Non-zero spot collateral is present.",
  open_orders: "Open orders can change exposure.",
  triggers: "Take-profit, stop-loss or conditional triggers are present.",
  splines: "Liquidity splines are present.",
  escrow: "Escrow requests are present.",
};
const MARKET_STATUSES = ["uninitialized", "active", "postOnly", "paused", "closed", "tombstoned"];
const SOURCE_ERRORS = ["PHOENIX_UNAVAILABLE", "PHOENIX_BAD_RESPONSE", "PHOENIX_DEADLINE"];
const ACCOUNT_WIDE: PhoenixReason[] = ["incomplete_context", "margin_inconsistent", "multiple_positions", "spot_collateral", "open_orders", "triggers", "splines", "escrow"];

export type SourceErrorCode = "PHOENIX_UNAVAILABLE" | "PHOENIX_BAD_RESPONSE" | "PHOENIX_DEADLINE";
export interface PhoenixPerpsSubaccount {
  subaccountIndex: number; marginMode: "cross" | "isolated"; collateralUsd: string | null; unrealizedPnlUsd: string | null;
  marginStatus: "ok" | "error" | "absent"; marginErrorCode: string | null; positionCount: number;
}
export interface PhoenixPerpsPosition {
  id: string; subaccountIndex: number; marginMode: "cross" | "isolated"; symbol: string; side: "long" | "short" | null;
  sizeLots: string; sizeSol: string | null; entryPriceUsd: string | null; sizeUsd: string | null;
  liquidationPriceUsd: string | null; liquidation: "reported" | "no_boundary" | "unknown";
  pnlUsd: null; leverage: null; supported: boolean; unsupportedReason: PhoenixReason | null; unsupportedReasons: PhoenixReason[];
}
export interface PhoenixMarketSource {
  status: "ok" | "error" | "not_requested"; errorCode: SourceErrorCode | null; symbol: string;
  marketStatus: string | null; baseLotsDecimals: number | null; isolatedOnly: boolean | null;
}
export interface PhoenixMarkSource {
  status: "ok" | "no_mark" | "out_of_range" | "error" | "not_requested"; errorCode: SourceErrorCode | null; symbol: string;
  priceUsd: string | null; priceEncoding: "json_number"; priceSlot: number | null; responseSlot: number | null; responseSlotIndex: number | null; observedAt: null;
}
export interface PhoenixPerpsReport {
  kind: "iris_perps"; schemaVersion: 2; venue: "phoenix"; environment: "staging"; mode: "live" | "demo";
  source: { provider: "phoenix"; origin: typeof PHOENIX_ORIGIN; symbolPin: (typeof PHOENIX_SYMBOL_PINS)[number]; symbolPinVerified: false };
  observedAt: string; sourceAt: null; liveScenarioEnabled: false;
  state: "positions" | "empty" | "no_account" | "incomplete_context";
  account: { traderPdaIndex: 0; asOfSlot: number; asOfSlotIndex: number; snapshotVersion: 1; wireProfile: (typeof PHOENIX_WIRE_PROFILES)[number] };
  hasOpenOrders: boolean | null; incomplete: string[]; omittedAsEmpty: string[]; inconsistent: string[];
  subaccounts: PhoenixPerpsSubaccount[]; positions: PhoenixPerpsPosition[]; market: PhoenixMarketSource; mark: PhoenixMarkSource;
}

type R = Record<string, unknown>;
const rec = (v: unknown): v is R => !!v && typeof v === "object" && !Array.isArray(v);
const keys = (o: R, want: string[]) => { const k = Object.keys(o).sort(), w = [...want].sort(); return k.length === w.length && k.every((x, i) => x === w[i]); };
const uint = (v: unknown, max = Number.MAX_SAFE_INTEGER): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= max;
const oneOf = (v: unknown, list: readonly unknown[]) => list.includes(v);
const iso = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(v) && Number.isFinite(Date.parse(v));
const SYMBOL = /^[A-Za-z0-9][A-Za-z0-9-]{0,31}$/;
const ERROR_CODE = /^[a-z][a-z0-9_]{0,63}$/;
const PATH = /^subaccount:(\d{1,3})(\.[A-Za-z0-9][A-Za-z0-9_-]{0,63}){1,6}$/;
const LOTS = /^-?(?:0|[1-9][0-9]{0,18})$/;
const I64_MIN = -(2n ** 63n), I64_MAX = 2n ** 63n - 1n;
const MARK = /^\d{1,15}(\.\d{1,30})?$/;
// The desk decimal grammar: up to 30 integer and 30 fraction digits, at most
// 15 significant integer digits (larger values are null on the desk), and
// zero always normalised to "0".
const DEC = /^(-?)(\d{1,30})(?:\.(\d{1,30}))?$/;
function dec(v: unknown, signed: boolean): v is string {
  const m = typeof v === "string" ? DEC.exec(v) : null;
  if (!m || (m[1] && !signed) || m[2].replace(/^0+/, "").length > 15) return false;
  const zero = !/[1-9]/.test(v as string);
  return !zero || v === "0";
}
const nullableDec = (v: unknown, signed: boolean) => v === null || dec(v, signed);
function lots(v: unknown): bigint | null {
  if (typeof v !== "string" || !LOTS.test(v) || v === "-0") return null;
  const n = BigInt(v);
  return n < I64_MIN || n > I64_MAX ? null : n;
}
/** |lots| / 10^decimals, exactly; null outside 15 integer / 30 fraction digits.
 *  Written independently of the desk's lotsToBaseUnits; contract tests feed both. */
function shift(n: bigint, decimals: number): string | null {
  const digits = (n < 0n ? -n : n).toString();
  if (digits === "0") return "0";
  let int: string, frac: string;
  if (decimals <= 0) { int = digits + "0".repeat(-decimals); frac = ""; }
  else { const p = digits.padStart(decimals + 1, "0"); int = p.slice(0, p.length - decimals); frac = p.slice(p.length - decimals); }
  int = int.replace(/^0+(?=\d)/, ""); frac = frac.replace(/0+$/, "");
  return int.length > 15 || frac.length > 30 ? null : frac ? `${int}.${frac}` : int;
}
// Omission-path bounds, derived from the accepted desk reader
// (iris-desk/src/perps-phoenix.ts, read-only; a contract test pins these
// against its exported caps). One path per omitted list: at most 6
// subaccount lists (spotCollaterals, positions, orders, triggers, splines,
// escrowRequests), plus 4 trigger lists per position row and 4 per canonical
// trigger group, and a row or group only exists when its list is shown.
// Subaccounts, rows and groups all count against one MAX_ROWS (1024)
// element budget, with at most MAX_SUBACCOUNTS (64) subaccounts, so
// incomplete + omittedAsEmpty <= 6*S + 4*(MAX_ROWS - S) <= 4*MAX_ROWS + 2*MAX_SUBACCOUNTS.
// omittedAsEmpty alone never includes spotCollaterals/escrowRequests or the
// trigger-group lists: <= 4*S + 4*(MAX_ROWS - S) = 4*MAX_ROWS. inconsistent
// is one path per margin.positions key, each a budget element, so it stays
// at MAX_ROWS.
export const PHOENIX_DESK_MAX_ROWS = 1024;
export const PHOENIX_DESK_MAX_SUBACCOUNTS = 64;
export const MAX_OMISSION_PATHS = 4 * PHOENIX_DESK_MAX_ROWS + 2 * PHOENIX_DESK_MAX_SUBACCOUNTS; // 4224
export const MAX_OMITTED_AS_EMPTY_PATHS = 4 * PHOENIX_DESK_MAX_ROWS; // 4096
export const MAX_INCONSISTENT_PATHS = PHOENIX_DESK_MAX_ROWS; // 1024
const pathList = (v: unknown, cap: number): v is string[] => Array.isArray(v) && v.length <= cap && v.every((p) => typeof p === "string" && p.length <= 200 && PATH.test(p)) && new Set(v).size === v.length;

const SUB_KEYS = ["subaccountIndex", "marginMode", "collateralUsd", "unrealizedPnlUsd", "marginStatus", "marginErrorCode", "positionCount"];
const POS_KEYS = ["id", "subaccountIndex", "marginMode", "symbol", "side", "sizeLots", "sizeSol", "entryPriceUsd", "sizeUsd", "liquidationPriceUsd", "liquidation", "pnlUsd", "leverage", "supported", "unsupportedReason", "unsupportedReasons"];
const MARKET_KEYS = ["status", "errorCode", "symbol", "marketStatus", "baseLotsDecimals", "isolatedOnly"];
const MARK_KEYS = ["status", "errorCode", "symbol", "priceUsd", "priceEncoding", "priceSlot", "responseSlot", "responseSlotIndex", "observedAt"];
const TOP_KEYS = ["kind", "schemaVersion", "venue", "environment", "mode", "source", "observedAt", "sourceAt", "liveScenarioEnabled", "state", "account", "hasOpenOrders", "incomplete", "omittedAsEmpty", "inconsistent", "subaccounts", "positions", "market", "mark"];

function marketOk(m: unknown, pin: string): m is PhoenixMarketSource {
  if (!rec(m) || !keys(m, MARKET_KEYS) || m.symbol !== pin) return false;
  if (m.status === "ok") return m.errorCode === null && oneOf(m.marketStatus, MARKET_STATUSES) && typeof m.baseLotsDecimals === "number" && Number.isInteger(m.baseLotsDecimals) && m.baseLotsDecimals >= -128 && m.baseLotsDecimals <= 127 && typeof m.isolatedOnly === "boolean";
  const empty = m.marketStatus === null && m.baseLotsDecimals === null && m.isolatedOnly === null;
  if (m.status === "error") return empty && oneOf(m.errorCode, SOURCE_ERRORS);
  return m.status === "not_requested" && empty && m.errorCode === null;
}
function markOk(m: unknown, pin: string): m is PhoenixMarkSource {
  if (!rec(m) || !keys(m, MARK_KEYS) || m.symbol !== pin || m.priceEncoding !== "json_number" || m.observedAt !== null) return false;
  const slots = uint(m.responseSlot) && uint(m.responseSlotIndex, 4_294_967_295);
  switch (m.status) {
    case "ok": return m.errorCode === null && typeof m.priceUsd === "string" && MARK.test(m.priceUsd) && /[1-9]/.test(m.priceUsd) && uint(m.priceSlot) && slots;
    case "no_mark": return m.errorCode === null && m.priceUsd === null && m.priceSlot === null && slots;
    case "out_of_range": return m.errorCode === null && m.priceUsd === null && uint(m.priceSlot) && slots;
    case "error": return oneOf(m.errorCode, SOURCE_ERRORS) && m.priceUsd === null && m.priceSlot === null && m.responseSlot === null && m.responseSlotIndex === null;
    case "not_requested": return m.errorCode === null && m.priceUsd === null && m.priceSlot === null && m.responseSlot === null && m.responseSlotIndex === null;
    default: return false;
  }
}

/** Validates a v2 Phoenix envelope from the desk (mode "live") or the app's
 *  own synthetic demo (mode "demo"). Returns the same object, or null when
 *  ANY field or relation is off. `symbolPin` lets the caller refuse a report
 *  for another pin. */
export function parsePhoenixPerps(v: unknown, now: number, opts: { symbolPin?: string } = {}): PhoenixPerpsReport | null {
  if (!rec(v) || !keys(v, TOP_KEYS)) return null;
  if (v.kind !== "iris_perps" || v.schemaVersion !== 2 || v.venue !== "phoenix" || v.environment !== "staging" || !oneOf(v.mode, ["live", "demo"])) return null;
  // Phoenix documents no account or mark wall-clock time: any value is fabricated.
  if (v.sourceAt !== null || v.liveScenarioEnabled !== false) return null;
  if (!iso(v.observedAt) || Date.parse(v.observedAt) > now + 60_000 || Date.parse(v.observedAt) <= 0) return null;
  const src = v.source;
  if (!rec(src) || !keys(src, ["provider", "origin", "symbolPin", "symbolPinVerified"]) || src.provider !== "phoenix" || src.origin !== PHOENIX_ORIGIN || !oneOf(src.symbolPin, PHOENIX_SYMBOL_PINS) || src.symbolPinVerified !== false) return null;
  const pin = src.symbolPin as string;
  if (opts.symbolPin !== undefined && opts.symbolPin !== pin) return null;
  const acc = v.account;
  if (!rec(acc) || !keys(acc, ["traderPdaIndex", "asOfSlot", "asOfSlotIndex", "snapshotVersion", "wireProfile"]) || acc.traderPdaIndex !== 0 || !uint(acc.asOfSlot) || !uint(acc.asOfSlotIndex, 4_294_967_295) || acc.snapshotVersion !== 1 || !oneOf(acc.wireProfile, PHOENIX_WIRE_PROFILES)) return null;
  if (!oneOf(v.hasOpenOrders, [true, false, null]) || !pathList(v.incomplete, MAX_OMISSION_PATHS) || !pathList(v.omittedAsEmpty, MAX_OMITTED_AS_EMPTY_PATHS) || !pathList(v.inconsistent, MAX_INCONSISTENT_PATHS)) return null;
  if (v.incomplete.length + v.omittedAsEmpty.length > MAX_OMISSION_PATHS) return null; // one path per omitted list, under either profile
  if (new Set([...v.incomplete, ...v.omittedAsEmpty]).size !== v.incomplete.length + v.omittedAsEmpty.length) return null; // an omitted list is unknown or read as empty, never both
  if (v.omittedAsEmpty.length > 0 && acc.wireProfile !== "sdk-930d6004-v1") return null; // only the caller-pinned SDK profile reads omissions as empty
  const ordersUnknown = v.incomplete.some((p) => /^subaccount:\d{1,3}\.orders$/.test(p));
  if (v.hasOpenOrders === false && ordersUnknown) return null;
  if (v.hasOpenOrders === null && !ordersUnknown) return null;
  if (!marketOk(v.market, pin) || !markOk(v.mark, pin)) return null;
  const market = v.market, mark = v.mark;

  const subs = v.subaccounts;
  if (!Array.isArray(subs) || subs.length > 64) return null;
  const byIndex = new Map<number, R>();
  let last = -1, rowTotal = 0;
  for (const s of subs) {
    if (!rec(s) || !keys(s, SUB_KEYS) || !uint(s.subaccountIndex, 255) || s.subaccountIndex <= last) return null;
    last = s.subaccountIndex;
    if (s.marginMode !== (s.subaccountIndex === 0 ? "cross" : "isolated") || !nullableDec(s.collateralUsd, true) || !uint(s.positionCount, 32)) return null;
    if (s.marginStatus === "ok") { if (s.marginErrorCode !== null || !nullableDec(s.unrealizedPnlUsd, true)) return null; }
    else if (s.marginStatus === "error") { if (typeof s.marginErrorCode !== "string" || !ERROR_CODE.test(s.marginErrorCode) || s.unrealizedPnlUsd !== null) return null; }
    else if (s.marginStatus !== "absent" || s.marginErrorCode !== null || s.unrealizedPnlUsd !== null) return null;
    byIndex.set(s.subaccountIndex, s);
    rowTotal += s.positionCount;
  }
  const rows = v.positions;
  if (!Array.isArray(rows) || rows.length > 1024 || rows.length !== rowTotal) return null;

  // State, exactly as the desk derives it.
  const st = v.state;
  if (st === "no_account") { if (subs.length !== 0) return null; }
  else if (st === "positions") { if (rows.length === 0) return null; }
  else if (st === "empty") { if (subs.length === 0 || rows.length || v.incomplete.length || v.inconsistent.length) return null; }
  else if (st === "incomplete_context") { if (subs.length === 0 || rows.length || (!v.incomplete.length && !v.inconsistent.length)) return null; }
  else return null;
  if ((st === "positions") !== (market.status !== "not_requested") || (st === "positions") !== (mark.status !== "not_requested")) return null;

  const ids = new Set<string>();
  const perSub = new Map<number, number>();
  let prev: [number, string] | null = null;
  let nonZero = 0;
  for (const p of rows) {
    if (!rec(p) || !keys(p, POS_KEYS)) return null;
    const s = typeof p.subaccountIndex === "number" ? byIndex.get(p.subaccountIndex) : undefined;
    if (!s || p.marginMode !== s.marginMode || typeof p.symbol !== "string" || !SYMBOL.test(p.symbol) || p.id !== `${p.subaccountIndex}:${p.symbol}` || ids.has(p.id)) return null;
    ids.add(p.id);
    const idx = p.subaccountIndex as number;
    if (prev && (idx < prev[0] || (idx === prev[0] && !(p.symbol > prev[1])))) return null; // desk order: subaccount, then symbol
    prev = [idx, p.symbol];
    perSub.set(idx, (perSub.get(idx) ?? 0) + 1);
    const n = lots(p.sizeLots);
    if (n === null || p.side !== (n > 0n ? "long" : n < 0n ? "short" : null)) return null;
    if (n !== 0n) nonZero += 1;
    const isPin = p.symbol === pin;
    const expectedSize = isPin && market.status === "ok" ? shift(n, market.baseLotsDecimals as number) : null;
    if (p.sizeSol !== expectedSize) return null; // the exact lot shift, or null; never mark-derived
    if (!nullableDec(p.entryPriceUsd, false) || !nullableDec(p.sizeUsd, false)) return null;
    if (p.sizeUsd !== null && (p.sizeUsd === "0") !== (n === 0n)) return null; // |positionValue| carries the lot sign's zeroness
    if (p.liquidation === "reported") { if (!dec(p.liquidationPriceUsd, false)) return null; }
    else if (!oneOf(p.liquidation, ["no_boundary", "unknown"]) || p.liquidationPriceUsd !== null) return null;
    if (p.pnlUsd !== null || p.leverage !== null || typeof p.supported !== "boolean") return null;
    const rs = p.unsupportedReasons;
    if (!Array.isArray(rs) || rs.length > PHOENIX_REASONS.length) return null;
    let order = -1;
    for (const r of rs) { const i = PHOENIX_REASONS.indexOf(r as PhoenixReason); if (i <= order) return null; order = i; }
    if (p.unsupportedReason !== (rs[0] ?? null) || p.supported !== (rs.length === 0)) return null;
    const has = (r: PhoenixReason) => rs.includes(r);
    // Every reason the envelope can witness must agree with it, both ways.
    if (has("incomplete_context") !== v.incomplete.length > 0) return null;
    if (has("margin_inconsistent") !== v.inconsistent.length > 0) return null;
    if (has("unsupported_market") !== !isPin) return null;
    if (has("market_unknown") !== (isPin && market.status !== "ok")) return null;
    if (has("market_inactive") !== (isPin && market.status === "ok" && market.marketStatus !== "active")) return null;
    if (has("missing_size") !== (p.side === null || (isPin && market.status === "ok" && expectedSize === null))) return null;
    if (has("cross_margin") !== (p.marginMode === "cross")) return null;
    if (has("open_orders") !== (v.hasOpenOrders === true)) return null;
    // No per-market margin entry: no venue value and no liquidation figure.
    const noEntry = s.marginStatus !== "ok" || has("margin_unavailable");
    if (s.marginStatus !== "ok" && !has("margin_unavailable")) return null;
    if (noEntry && (p.sizeUsd !== null || p.liquidation !== "unknown")) return null;
  }
  for (const [i, s] of byIndex) if ((perSub.get(i) ?? 0) !== s.positionCount) return null;
  // Account-wide reasons hold for every row or for none.
  for (const r of ACCOUNT_WIDE) {
    const all = (rows as PhoenixPerpsPosition[]).map((p) => p.unsupportedReasons.includes(r));
    if (all.some((x) => x !== all[0])) return null;
  }
  if (rows.length && (rows as PhoenixPerpsPosition[])[0].unsupportedReasons.includes("multiple_positions") !== nonZero > 1) return null;
  return v as unknown as PhoenixPerpsReport;
}

/** Live Phoenix reports never unlock a scenario: no account or mark clock
 *  exists, so freshness cannot be judged. Demo reports state their own gate. */
export function phoenixScenarioGate(r: PhoenixPerpsReport): string | null {
  if (r.mode !== "demo") return "Phoenix reports no account or mark clock (both are unknown), so live scenarios stay disabled. Values are shown as the venue reported them.";
  if (r.state !== "positions" || r.positions.length !== 1) return "The demo scenario needs exactly one position.";
  const p = r.positions[0];
  if (!p.supported) return "This synthetic position is not a supported shape; scenario disabled.";
  if (p.side === null || p.sizeSol === null) return "Synthetic size is unavailable.";
  if (r.mark.status !== "ok" || r.mark.priceUsd === null) return "Synthetic mark is unavailable.";
  return null;
}

/** Explicit assumptions shown with every demo scenario. */
export const DEMO_SCENARIO_ASSUMPTIONS = "Synthetic Phoenix-shaped inputs, not a real account: price-only change from the synthetic mark, synthetic size, no clocks, funding, fees, slippage or margin model.";

/** Demo-only, price-only scenario through the shared exact-ratio core. A live
 *  report (or any report that fails the demo gate) gets null. */
export function demoPhoenixScenario(r: PhoenixPerpsReport, pct: number): ExactScenario | null {
  if (r.mode !== "demo" || r.liveScenarioEnabled !== false || phoenixScenarioGate(r)) return null;
  const p = r.positions[0];
  if (p.side === null) return null;
  return exactPriceScenario({ markPriceUsd: r.mark.priceUsd, sizeBase: p.sizeSol, side: p.side, liquidationPriceUsd: p.liquidation === "reported" ? p.liquidationPriceUsd : null }, pct);
}

/** SYNTHETIC Phoenix-shaped demo. It is exactly the desk assembler's output for
 *  tests/fixtures/phoenix-demo-synthetic.json (a contract test proves it),
 *  relabelled mode "demo". Not a real account, not a Phoenix capture, and no
 *  clock is invented: sourceAt and mark time stay null. */
export function demoPhoenixPerps(now: number): PhoenixPerpsReport {
  return {
    kind: "iris_perps", schemaVersion: 2, venue: "phoenix", environment: "staging", mode: "demo",
    source: { provider: "phoenix", origin: PHOENIX_ORIGIN, symbolPin: "SOL-PERP", symbolPinVerified: false },
    observedAt: new Date(Math.floor(now / 1000) * 1000).toISOString().replace(".000Z", "Z"),
    sourceAt: null, liveScenarioEnabled: false, state: "positions",
    account: { traderPdaIndex: 0, asOfSlot: 300_000_000, asOfSlotIndex: 1, snapshotVersion: 1, wireProfile: "openapi-v1" },
    hasOpenOrders: false, incomplete: [], omittedAsEmpty: [], inconsistent: [],
    subaccounts: [
      { subaccountIndex: 0, marginMode: "cross", collateralUsd: "120", unrealizedPnlUsd: "0", marginStatus: "ok", marginErrorCode: null, positionCount: 0 },
      { subaccountIndex: 1, marginMode: "isolated", collateralUsd: "300", unrealizedPnlUsd: "50", marginStatus: "ok", marginErrorCode: null, positionCount: 1 },
    ],
    positions: [{ id: "1:SOL-PERP", subaccountIndex: 1, marginMode: "isolated", symbol: "SOL-PERP", side: "long", sizeLots: "10000", sizeSol: "10", entryPriceUsd: "145", sizeUsd: "1500", liquidationPriceUsd: "123", liquidation: "reported", pnlUsd: null, leverage: null, supported: true, unsupportedReason: null, unsupportedReasons: [] }],
    market: { status: "ok", errorCode: null, symbol: "SOL-PERP", marketStatus: "active", baseLotsDecimals: 3, isolatedOnly: false },
    mark: { status: "ok", errorCode: null, symbol: "SOL-PERP", priceUsd: "150", priceEncoding: "json_number", priceSlot: 300_000_001, responseSlot: 300_000_002, responseSlotIndex: 0, observedAt: null },
  };
}

/** GET /v1/me → Phoenix consent, or null when the desk does not name Phoenix
 *  as the venue the boolean is about (an older desk, or another venue). */
export function parsePerpsConsentMe(body: unknown): boolean | null {
  if (!rec(body) || body.perpsConsentVenue !== "phoenix" || typeof body.perpsConsent !== "boolean") return null;
  return body.perpsConsent;
}
/** POST /v1/perp/consent → the new state, only when it names Phoenix. */
export function parsePerpsConsentResult(body: unknown): boolean | null {
  if (!rec(body) || body.venue !== "phoenix" || typeof body.perpsConsent !== "boolean") return null;
  return body.perpsConsent;
}
