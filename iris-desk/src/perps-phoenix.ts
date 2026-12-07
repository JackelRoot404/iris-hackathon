// Phoenix perps wire parser and fixed-origin reader. OFFLINE SLICE.
//
// Standalone: nothing imports this module yet, the Flash adapter in
// perps.ts is untouched, and no route, envelope or mobile contract uses it.
// It validates three documented Phoenix REST bodies and exposes one reader
// that can only issue three fixed GETs through an explicitly injected fetch.
//
//   - Read only. No auth header, no login, no signature, no transaction, no
//     account derivation, no SDK runtime, no retries, no logs, no storage.
//   - Exact. Lot sizes are shifted as decimal strings from a BigInt-checked
//     i64; nothing with fifteen or more digits passes through a double.
//     Margin TokenAmount value/decimals read through the reader are judged
//     on their original JSON number text, not on JSON.parse's rounded double.
//   - Fail closed. Malformed, truncated, duplicated (rows, and raw JSON
//     member names after escape decoding) or over-cap input is a 502
//     PHOENIX_BAD_RESPONSE for the whole body, never a shorter list. An
//     absent array is "not shown", never "proven empty", unless the caller
//     explicitly selects the pinned SDK wire profile (see
//     PHOENIX_WIRE_PROFILES), which whitelists a few omissions.
//   - No freshness claim. Phoenix documents no account wall-clock time:
//     `sourceAt` is always null, the mark's `observedAt` is always null, and
//     `liveScenarioEnabled` is always false. Slots are carried as provenance
//     only; no slot-coherence gate is applied here.
//   - No risk maths. Venue risk fields are shown as reported or null;
//     leverage is never computed and subaccount PnL is never attributed to a
//     position.

import { SeekerError } from "./seeker.ts";

const bad = () => new SeekerError(502, "PHOENIX_BAD_RESPONSE");
const badRequest = () => new SeekerError(400, "PHOENIX_BAD_REQUEST");

type R = Record<string, unknown>;
const isRec = (v: unknown): v is R => typeof v === "object" && v !== null && !Array.isArray(v);
const has = (o: R, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** Market and asset symbols: "SOL", "SOL-PERP", "CBBTC". */
const SYMBOL = /^[A-Za-z0-9][A-Za-z0-9-]{0,31}$/;
/** Venue decimal wire grammar (same as the Flash adapter's). */
const DECIMAL = /^-?\d{1,30}(\.\d{1,30})?$/;
const UINT = /^(?:0|[1-9][0-9]{0,19})$/;
const TOKEN = /^[A-Za-z0-9_-]{1,64}$/;
const ERROR_CODE = /^[a-z][a-z0-9_]{0,63}$/;
const U8_MAX = 255;
const U32_MAX = 4_294_967_295;
const I32_MAX = 2_147_483_647;
const U64_MAX = 18446744073709551615n;

// ---------------------------------------------------------------- integers + lots

export const I64_MAX = 9223372036854775807n;
export const I64_MIN = -9223372036854775808n;
/** i8: the on-chain type of `base_lots_decimals` (rise accounts/orderbook/header.rs). */
const I8_MIN = -128;
const I8_MAX = 127;
/** Product bound shared with the existing venue-decimal grammar. */
export const MAX_INT_DIGITS = 15;
export const MAX_FRAC_DIGITS = 30;

const SIGNED_INT = /^-?(?:0|[1-9][0-9]{0,18})$/;

/** A signed i64 lot count sent as a JSON string (JsSafeI64). Strict base-10
 *  integer, no sign on zero, no padding; the range is checked as a BigInt. */
export function parseSignedLots(v: unknown): bigint {
  if (typeof v !== "string" || !SIGNED_INT.test(v) || v === "-0") throw bad();
  const n = BigInt(v);
  if (n < I64_MIN || n > I64_MAX) throw bad();
  return n;
}

/** |lots| / 10^decimals as an exact decimal string, trailing fraction zeros
 *  trimmed. Null when the result is outside the product bound (more than 15
 *  integer digits or 30 fraction digits). The sign is the caller's: this is a
 *  size, and side is taken from the lot sign. */
export function lotsToBaseUnits(lots: bigint, decimals: number): string | null {
  if (typeof lots !== "bigint" || lots < I64_MIN || lots > I64_MAX) throw bad();
  if (typeof decimals !== "number" || !Number.isInteger(decimals) || decimals < I8_MIN || decimals > I8_MAX) throw bad();
  const digits = (lots < 0n ? -lots : lots).toString();
  if (digits === "0") return "0";
  let int: string;
  let frac: string;
  if (decimals <= 0) {
    int = digits + "0".repeat(-decimals);
    frac = "";
  } else {
    const padded = digits.padStart(decimals + 1, "0");
    int = padded.slice(0, padded.length - decimals);
    frac = padded.slice(padded.length - decimals);
  }
  int = int.replace(/^0+(?=\d)/, "");
  frac = frac.replace(/0+$/, "");
  if (int.length > MAX_INT_DIGITS || frac.length > MAX_FRAC_DIGITS) return null;
  return frac ? `${int}.${frac}` : int;
}

// ---------------------------------------------------------------- scalar validators

/** A JSON number that is a safe, non-negative integer no larger than `max`.
 *  REST slots and sequences are numbers; a WS-style string is drift. */
function uint(v: unknown, max: number = Number.MAX_SAFE_INTEGER): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0 || v > max) throw bad();
  return v;
}

/** An unsigned u64 sent as a decimal string (JsSafeU64). */
function u64s(v: unknown): bigint {
  if (typeof v !== "string" || !UINT.test(v)) throw bad();
  const n = BigInt(v);
  if (n > U64_MAX) throw bad();
  return n;
}

const bool = (v: unknown): boolean => {
  if (typeof v !== "boolean") throw bad();
  return v;
};
const optBool = (o: R, k: string) => {
  if (has(o, k)) bool(o[k]);
};
function oneOf<T extends string>(v: unknown, allowed: readonly T[]): T {
  if (typeof v !== "string" || !(allowed as readonly string[]).includes(v)) throw bad();
  return v as T;
}
function text(v: unknown, re: RegExp = TOKEN): string {
  if (typeof v !== "string" || !re.test(v)) throw bad();
  return v;
}
const symbol = (v: unknown) => text(v, SYMBOL);
const finite = (v: unknown) => {
  if (typeof v !== "number" || !Number.isFinite(v)) throw bad();
};

/** A venue decimal string. Grammar violations fail the body; a well-formed
 *  value beyond 15 significant integer digits is out of the product bound
 *  and comes back null, never rounded. Zero is normalised to "0". */
function dec(v: unknown): string | null {
  if (typeof v !== "string" || !DECIMAL.test(v)) throw bad();
  const negative = v.startsWith("-");
  const [int, frac = ""] = (negative ? v.slice(1) : v).split(".");
  if (int.replace(/^0+/, "").length > MAX_INT_DIGITS) return null;
  if (/^0+$/.test(int) && /^0*$/.test(frac)) return "0";
  return v;
}
const isNeg = (v: string) => v.startsWith("-");

/** Original JSON number text of the numeric `value` and `decimals` members of
 *  every object phoenixReader parsed, keyed by that parsed object (PHX-NUM-1).
 *  JSON.parse rounds 0.99999999999999999999 to 1 and underflows 1e-400 to 0
 *  before any typed check runs, so marginText judges these lexemes instead.
 *  null: the runtime gave no source text, and the TokenAmount fails closed.
 *  An object built by a caller has no entry: a typed parse cannot recover
 *  text JSON.parse already discarded, so the reader path is the exact one. */
const RAW_NUMBERS = new WeakMap<object, { value?: string | null; decimals?: string | null }>();
const MAX_SAFE = 9007199254740991n;
const RAW_NUMBER = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?(?:[eE]([+-]?)([0-9]+))?$/;

/** The exact integer a JSON number lexeme denotes, or null when the lexeme is
 *  not exactly an integer or its magnitude exceeds `maxAbs`. Every spelling of
 *  zero is 0n (the sign is the caller's rule). Bounded string work only: no
 *  Number value, no rounding, no 10^exponent allocation. */
function rawInteger(lexeme: unknown, maxAbs: bigint): bigint | null {
  if (typeof lexeme !== "string") return null;
  const m = RAW_NUMBER.exec(lexeme);
  if (m === null) return null;
  const [, sign, int, frac = "", expSign, expText = ""] = m;
  const digits = (int + frac).replace(/^0+/, "");
  if (digits === "") return 0n;
  // Trailing zeros by a plain scan (an unanchored /0+$/ backtracks
  // quadratically over a long interior run of zeros).
  let end = digits.length;
  while (digits.charCodeAt(end - 1) === 0x30) end -= 1;
  const kept = digits.slice(0, end);
  const exp = expText.replace(/^0+/, "");
  // A 16+ digit exponent outweighs any digit count a string can hold: a
  // non-zero value is then either fractional or far beyond maxAbs.
  if (exp.length > 15) return null;
  // value = kept * 10^shift, and `kept` has no trailing zero, so it is an
  // integer exactly when shift >= 0. Counts only; all far below 2^53.
  const shift = (expSign === "-" ? -Number(exp || "0") : Number(exp || "0")) - frac.length + (digits.length - kept.length);
  if (shift < 0 || kept.length + shift > maxAbs.toString().length) return null;
  const n = BigInt(kept + "0".repeat(shift));
  if (n > maxAbs) return null;
  return sign === "-" ? -n : n;
}

/** A MARGIN decimal, in either documented encoding, as its exact venue text.
 *
 *  The captured OpenAPI types every TraderStateMargin / TraderStatePositionMargin
 *  value as a decimal string. The pinned rise-public SDK (930d6004,
 *  rust/types/src/core.rs `Decimal {value: i64, decimals: i8, ui: String}`;
 *  ts TokenAmountSchema) and its REST fixture send `{value, decimals, ui}`.
 *  Both are accepted here, and only here: no other field takes an object.
 *
 *  An object must have exactly those three keys; `value` a safe JSON integer
 *  (an unsafe one may already have been rounded by JSON.parse, so it is
 *  rejected rather than trusted), `decimals` an i8, and `ui` the venue decimal
 *  grammar. When the object came through phoenixReader, the ORIGINAL number
 *  tokens must themselves be exactly that integer: a fraction, underflow or
 *  unsafe magnitude that JSON.parse rounded into range is a bad body (1, 1.0,
 *  1e3 and 100e-2 are integers; 0.99999999999999999999 and 1e-400 are not).
 *  `ui` must equal value / 10^decimals EXACTLY, checked by BigInt
 *  cross-multiplication (negative exponents included). No Number arithmetic,
 *  no rounding. The returned text is `ui`, still subject to dec(). */
function marginText(v: unknown): string {
  if (typeof v === "string") {
    if (!DECIMAL.test(v)) throw bad();
    return v;
  }
  if (!isRec(v)) throw bad();
  const keys = Object.keys(v);
  if (keys.length !== 3 || !has(v, "value") || !has(v, "decimals") || !has(v, "ui")) throw bad();
  const { value, decimals, ui } = v;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || Object.is(value, -0)) throw bad();
  if (typeof decimals !== "number" || !Number.isInteger(decimals) || decimals < I8_MIN || decimals > I8_MAX) throw bad();
  const lexemes = RAW_NUMBERS.get(v);
  if (lexemes !== undefined) {
    const rawValue = rawInteger(lexemes.value, MAX_SAFE);
    if (rawValue === null || rawValue !== BigInt(value)) throw bad();
    if (rawValue === 0n && (lexemes.value as string).startsWith("-")) throw bad(); // -0, in any spelling
    const rawDecimals = rawInteger(lexemes.decimals, BigInt(-I8_MIN));
    if (rawDecimals === null || rawDecimals > BigInt(I8_MAX) || rawDecimals !== BigInt(decimals)) throw bad();
  }
  if (typeof ui !== "string" || !DECIMAL.test(ui)) throw bad();
  const negative = ui.startsWith("-");
  const [int, frac = ""] = (negative ? ui.slice(1) : ui).split(".");
  const digits = BigInt(int + frac);
  const shown = negative ? -digits : digits;
  const raw = BigInt(value);
  // ui = shown / 10^frac.length must equal raw / 10^decimals.
  const e = decimals - frac.length;
  const same = e >= 0 ? shown * 10n ** BigInt(e) === raw : shown === raw * 10n ** BigInt(-e);
  if (!same) throw bad();
  return ui;
}
const marginDec = (v: unknown): string | null => dec(marginText(v));

// ---------------------------------------------------------------- bounds

/** Hard caps. More than any of these is a bad response, never a truncation. */
export const MAX_SUBACCOUNTS = 64;
export const MAX_POSITIONS_PER_SUBACCOUNT = 32;
export const MAX_ORDER_GROUPS = 32;
export const MAX_ORDERS_PER_GROUP = 64;
export const MAX_TRIGGER_GROUPS = 32;
export const MAX_TRIGGERS_PER_LIST = 32;
export const MAX_SPOT_COLLATERALS = 16;
export const MAX_SPLINES = 16;
export const MAX_SPLINE_REGIONS = 64;
export const MAX_ESCROW_REQUESTS = 32;
export const MAX_ESCROW_ACTIONS = 8;
export const MAX_MARGIN_POSITIONS = 64;
/** Every array element and map entry in one body, at every level. */
export const MAX_ROWS = 1024;

class Budget {
  private n = 0;
  take(k: number) {
    this.n += k;
    if (this.n > MAX_ROWS) throw bad();
  }
}

function list(v: unknown, cap: number, budget: Budget): unknown[] {
  if (!Array.isArray(v) || v.length > cap) throw bad();
  budget.take(v.length);
  return v;
}

// ---------------------------------------------------------------- wire profiles

/** How omitted arrays are read. Chosen by the CALLER, never detected from the
 *  body.
 *   - "openapi-v1" (default): every omitted array is "not shown" (unknown).
 *   - "sdk-930d6004-v1": offline SDK fixtures only. The pinned rise-public
 *     serializer (commit 930d6004, rust/types/src/trader.rs:125-132 and
 *     304-311) omits EMPTY subaccount positions/orders/splines/triggers and
 *     EMPTY position-row TP/SL/conditional trigger lists
 *     (`skip_serializing_if = "Vec::is_empty"`), and both SDK clients read
 *     the absence as []. Under this profile exactly those paths, and nothing
 *     else, are read as empty, and each one is recorded in `omittedAsEmpty`.
 *     spotCollaterals, escrowRequests (always serialized), margin and the
 *     canonical trigger-group lists stay unknown when absent. No live
 *     Phoenix response has been validated against either profile. */
export const PHOENIX_WIRE_PROFILES = ["openapi-v1", "sdk-930d6004-v1"] as const;
export type PhoenixWireProfile = (typeof PHOENIX_WIRE_PROFILES)[number];
export interface PhoenixParseOptions {
  wireProfile?: PhoenixWireProfile;
}

function profileOf(options: unknown): PhoenixWireProfile {
  if (options === undefined) return "openapi-v1";
  if (!isRec(options)) throw badRequest();
  for (const k of Object.keys(options)) if (k !== "wireProfile") throw badRequest();
  const p = options.wireProfile;
  if (p === undefined) return "openapi-v1";
  if (typeof p !== "string" || !(PHOENIX_WIRE_PROFILES as readonly string[]).includes(p)) throw badRequest();
  return p as PhoenixWireProfile;
}

interface Ctx {
  budget: Budget;
  /** Omitted and unknown. */
  missing: string[];
  /** Omitted and read as empty under the caller-selected SDK profile. */
  omitted: string[];
  sdk: boolean;
}

/** An array that may be omitted. Omitted is recorded as missing context and
 *  read as "not shown", never as an empty set, unless the caller selected the
 *  SDK profile AND this path is on its omission whitelist. Present-but-wrong
 *  (null included) is bad under every profile. */
function optList(o: R, k: string, cap: number, ctx: Ctx, path: string, sdkOmittable: boolean): unknown[] | null {
  if (!has(o, k)) {
    if (sdkOmittable && ctx.sdk) {
      ctx.omitted.push(`${path}.${k}`);
      return [];
    }
    ctx.missing.push(`${path}.${k}`);
    return null;
  }
  return list(o[k], cap, ctx.budget);
}

const unique = <T>(seen: Set<T>, v: T) => {
  if (seen.has(v)) throw bad();
  seen.add(v);
};

// ---------------------------------------------------------------- trader state rows

const SIDES = ["bid", "ask"] as const;
const TRIGGER_KINDS = ["ioc", "limit"] as const;
const ACTIVITY = ["uninitialized", "cold", "active", "reduceOnly", "frozen"] as const;
const RISK_STATES = ["healthy", "unhealthy", "underwater", "zeroCollateralNoPositions"] as const;
const RISK_TIERS = ["safe", "atRisk", "cancellable", "liquidatable", "backstopLiquidatable", "highRisk"] as const;
const CAPABILITY_KEYS = ["placeLimitOrder", "placeMarketOrder", "riskIncreasingTrade", "riskReducingTrade", "depositCollateral", "withdrawCollateral"] as const;
const MARGIN_DECIMALS = [
  "effectiveCollateral",
  "effectiveCollateralForWithdrawals",
  "withdrawableQuoteCollateral",
  "lockedDepositRemaining",
  "unrealizedPnl",
  "discountedUnrealizedPnl",
  "unsettledFundingOwed",
  "accumulatedFunding",
  "portfolioValue",
  "maintenanceMargin",
  "cancelMargin",
  "initialMargin",
  "initialMarginForWithdrawals",
] as const;
const POSITION_MARGIN_DECIMALS = ["positionValue", "positionInitialMargin", "initialMargin", "maintenanceMargin", "backstopMargin", "limitOrderMargin", "liquidationPrice"] as const;
/** [list key, id key, conditional]. The four trigger lists on a trigger group
 *  and (deprecated but still sent) on a position row. */
const TRIGGER_LISTS = [
  ["takeProfitTriggers", "takeProfitId", false],
  ["stopLossTriggers", "stopLossId", false],
  ["conditionalTakeProfitTriggers", "conditionalTakeProfitId", true],
  ["conditionalStopLossTriggers", "conditionalStopLossId", true],
] as const;

function capabilitiesOf(v: unknown) {
  if (!isRec(v)) throw bad();
  uint(v.flags, I32_MAX);
  oneOf(v.state, ACTIVITY);
  const c = v.capabilities;
  if (!isRec(c)) throw bad();
  for (const k of CAPABILITY_KEYS) {
    const a = c[k];
    if (!isRec(a)) throw bad();
    bool(a.immediate);
    optBool(a, "viaColdActivation");
  }
}

function triggerOf(v: unknown, conditional: boolean) {
  if (!isRec(v)) throw bad();
  dec(v.triggerPriceTicks);
  dec(v.executionPriceTicks);
  oneOf(v.side, SIDES);
  oneOf(v.kind, TRIGGER_KINDS);
  if (!conditional) return;
  u64s(v.maxSizeLots);
  u64s(v.fillableSizeLots);
  u64s(v.filledSizeLots);
  bool(v.usePercent);
  uint(v.percent, I32_MAX);
  if (has(v, "attachedOrderSequenceNumber") && v.attachedOrderSequenceNumber !== null) u64s(v.attachedOrderSequenceNumber);
}

/** The four trigger lists on one object; returns the number of trigger rows.
 *  `sdkOmittable` is true only for the deprecated position-row lists. */
function triggerLists(o: R, ctx: Ctx, path: string, sdkOmittable: boolean): number | null {
  let n = 0;
  let known = true;
  for (const [key, idKey, conditional] of TRIGGER_LISTS) {
    const ids = new Set<string>();
    const rows = optList(o, key, MAX_TRIGGERS_PER_LIST, ctx, path, sdkOmittable);
    if (rows === null) known = false;
    for (const row of rows ?? []) {
      if (!isRec(row)) throw bad();
      unique(ids, text(row[idKey]));
      triggerOf(row.trigger, conditional);
      text(row.status);
      n += 1;
    }
  }
  return known ? n : null;
}

function orderOf(v: unknown, seqs: Set<bigint>) {
  if (!isRec(v)) throw bad();
  unique(seqs, u64s(v.orderSequenceNumber));
  oneOf(v.side, SIDES);
  text(v.orderType);
  dec(v.priceTicks);
  dec(v.priceUsd);
  u64s(v.sizeRemainingLots);
  u64s(v.initialSizeLots);
  bool(v.reduceOnly);
  text(v.status);
  if (has(v, "change") && v.change !== null) oneOf(v.change, ["updated", "closed"] as const);
  if (has(v, "conditionalKind") && v.conditionalKind !== null) text(v.conditionalKind);
  for (const k of ["isConditionalOrder", "isStopLoss", "isStopLossDirection"]) optBool(v, k);
  if (has(v, "scaleSetId") && v.scaleSetId !== null) uint(v.scaleSetId, I32_MAX);
}

function splineOf(v: unknown, budget: Budget) {
  if (!isRec(v)) throw bad();
  dec(v.midPriceTicks);
  dec(v.bidFilledAmountLots);
  dec(v.askFilledAmountLots);
  for (const side of ["bidRegions", "askRegions"]) {
    if (!has(v, side)) continue; // detail only: any spline row is already exposure
    for (const r of list(v[side], MAX_SPLINE_REGIONS, budget)) {
      if (!isRec(r)) throw bad();
      for (const k of ["startPriceTicks", "endPriceTicks", "densityLotsPerTick", "totalSizeLots", "filledSizeLots"]) dec(r[k]);
    }
  }
}

function escrowOf(v: unknown, budget: Budget, seqs: Set<bigint>) {
  if (!isRec(v)) throw bad();
  unique(seqs, u64s(v.sequenceNumber));
  text(v.senderAuthority, B58);
  uint(v.senderPdaIndex, U8_MAX);
  uint(v.senderSubaccountIndex, U8_MAX);
  u64s(v.initialSlot);
  if (has(v, "expirationOffset") && v.expirationOffset !== null) uint(v.expirationOffset, U32_MAX);
  if (has(v, "expirationSlot") && v.expirationSlot !== null) u64s(v.expirationSlot);
  for (const a of list(v.actions, MAX_ESCROW_ACTIONS, budget)) {
    if (!isRec(a)) throw bad();
    const kind = oneOf(a.kind, ["noop", "cash", "lockedDeposit"] as const);
    if (kind !== "noop") u64s(a.amount);
  }
}

interface PositionMargin {
  /** Signed venue positionValue as sent; null beyond the product bound. */
  positionValueUsd: string | null;
  /** Sign of positionValue from its exact text, whatever its magnitude. */
  valueSign: -1n | 0n | 1n;
  liquidationPriceUsd: string | null;
  liquidation: Liquidation;
}

/** Exactly -1 in the venue decimal grammar: optional leading zeros, optional all-zero fraction. */
const NEG_ONE = /^-0*1(?:\.0+)?$/;

function positionMarginOf(v: unknown): PositionMargin {
  if (!isRec(v)) throw bad();
  for (const k of POSITION_MARGIN_DECIMALS) marginDec(v[k]);
  const valueText = marginText(v.positionValue);
  const value = dec(valueText);
  const valueSign = /^-?[0.]+$/.test(valueText) ? 0n : isNeg(valueText) ? -1n : 1n;
  const liq = marginText(v.liquidationPrice);
  let liquidationPriceUsd: string | null = null;
  let liquidation: Liquidation = "unknown";
  // Documented: -1 when no boundary can be computed. Recognised by exact
  // decimal value on grammar-checked text (-1, -1.0, -1.000000, -01; the SDK
  // Decimal renders -1 at scale 6 as "-1.000000"), never via a float.
  if (NEG_ONE.test(liq)) {
    liquidation = "no_boundary";
  } else if (isNeg(liq)) {
    throw bad(); // an undocumented negative is drift, not a sentinel
  } else {
    liquidationPriceUsd = dec(liq);
    if (liquidationPriceUsd !== null) liquidation = "reported";
  }
  // positionValue is SIGNED (rise-public rust/math/src/market_math.rs
  // position_value_for_position: unsigned value times the lot sign). It is
  // carried as sent; the row checks its sign against the lots.
  return { positionValueUsd: value, valueSign, liquidationPriceUsd, liquidation };
}

// ---------------------------------------------------------------- trader state

export type Liquidation = "reported" | "no_boundary" | "unknown";
export type PhoenixAccountState = "no_account" | "positions" | "empty" | "incomplete_context";

export interface PhoenixRawPosition {
  subaccountIndex: number;
  symbol: string;
  /** Signed i64 base lots exactly as sent. */
  basePositionLots: string;
  /** From the lot sign; null for a zero-lot row. */
  side: "long" | "short" | null;
  entryPriceUsd: string | null;
  /** margin.positions[symbol].positionValue as reported: SIGNED venue
   *  notional (negative for a short); null when unknown or out of bound. */
  positionValueUsd: string | null;
  /** |positionValue| exactly (the venue's sign stripped, no arithmetic). Null
   *  when unknown, out of bound, or when its sign contradicts the lots. */
  sizeUsd: string | null;
  liquidationPriceUsd: string | null;
  liquidation: Liquidation;
  /** True only when margin is ok AND margin.positions has this row's symbol. */
  marginEntry: boolean;
  /** Deprecated position-row TP/SL plus conditional triggers; null when a list is not shown. */
  triggerCount: number | null;
}

export interface PhoenixSubaccountMargin {
  /** ok: margin object present; error: marginError set; absent: neither. */
  status: "ok" | "error" | "absent";
  errorCode: string | null;
  /** The SUBACCOUNT's aggregate unrealized PnL. Never a position's PnL. */
  subaccountUnrealizedPnlUsd: string | null;
}

export interface PhoenixSubaccount {
  subaccountIndex: number;
  kind: "cross" | "isolated";
  sequence: number;
  collateralUsd: string | null;
  positions: PhoenixRawPosition[];
  /** Null when the source array is not shown: unknown, never zero. */
  orderCount: number | null;
  /** Canonical trigger groups (TP/SL and conditional). */
  triggerCount: number | null;
  splineCount: number | null;
  escrowRequestCount: number | null;
  /** Spot assets with a non-zero native balance. */
  nonZeroSpot: string[] | null;
  margin: PhoenixSubaccountMargin;
  /** margin.positions keys with no row and no non-empty order group in this
   *  subaccount. Null when rows or orders are not shown, so it cannot be judged. */
  orphanMarginSymbols: string[] | null;
  /** Rows whose per-market positionValue sign contradicts their lot sign. */
  signMismatchSymbols: string[];
}

export interface PhoenixAccount {
  authority: string;
  traderPdaIndex: 0;
  /** Response `slot` / `slotIndex`: provenance only, not a wall-clock time. */
  slot: number;
  slotIndex: number;
  snapshotVersion: typeof PHOENIX_SNAPSHOT_VERSION;
  /** Always null: Phoenix documents no account wall-clock time. */
  sourceAt: null;
  state: PhoenixAccountState;
  subaccounts: PhoenixSubaccount[];
  /** Paths of omitted arrays: their content is unknown, not empty. */
  incomplete: string[];
  /** The caller-selected wire profile this body was read under (provenance). */
  wireProfile: PhoenixWireProfile;
  /** Paths read as empty only because the caller chose the SDK profile. */
  omittedAsEmpty: string[];
  /** Paths where the body contradicts itself (orphan margin entries, sign
   *  mismatches). Any entry blocks support account-wide. */
  inconsistent: string[];
}

/** The only snapshot schema version seen in source (rise-public
 *  rust/types/src/trader.rs fixtures and rust/sdk/tests/trader_state_tests.rs). */
export const PHOENIX_SNAPSHOT_VERSION = 1;

function subaccountOf(v: unknown, ctx: Ctx): PhoenixSubaccount {
  const budget = ctx.budget;
  if (!isRec(v)) throw bad();
  const subaccountIndex = uint(v.subaccountIndex, U8_MAX);
  const sequence = uint(v.sequence);
  const collateralUsd = dec(v.collateral);
  const path = `subaccount:${subaccountIndex}`;

  // Margin first: per-market values are attached to position rows below.
  const marginRaw = has(v, "margin") ? v.margin : null;
  const errRaw = has(v, "marginError") ? v.marginError : null;
  if (errRaw !== null && (typeof errRaw !== "string" || !ERROR_CODE.test(errRaw))) throw bad();
  if (marginRaw !== null && errRaw !== null) throw bad(); // documented as exclusive
  let margin: PhoenixSubaccountMargin = { status: "absent", errorCode: null, subaccountUnrealizedPnlUsd: null };
  let byMarket: Map<string, PositionMargin> | null = null;
  if (errRaw !== null) margin = { status: "error", errorCode: errRaw, subaccountUnrealizedPnlUsd: null };
  if (marginRaw !== null) {
    if (!isRec(marginRaw)) throw bad();
    for (const k of MARGIN_DECIMALS) marginDec(marginRaw[k]);
    oneOf(marginRaw.riskState, RISK_STATES);
    oneOf(marginRaw.riskTier, RISK_TIERS);
    const mp = marginRaw.positions;
    if (!isRec(mp)) throw bad();
    const keys = Object.keys(mp);
    if (keys.length > MAX_MARGIN_POSITIONS) throw bad();
    budget.take(keys.length);
    byMarket = new Map();
    for (const k of keys) byMarket.set(symbol(k), positionMarginOf(mp[k]));
    margin = { status: "ok", errorCode: null, subaccountUnrealizedPnlUsd: marginDec(marginRaw.unrealizedPnl) };
  }

  const spots = optList(v, "spotCollaterals", MAX_SPOT_COLLATERALS, ctx, path, false);
  const nonZeroSpot: string[] | null = spots === null ? null : [];
  const spotIdx = new Set<number>();
  const spotSym = new Set<string>();
  for (const s of spots ?? []) {
    if (!isRec(s)) throw bad();
    unique(spotIdx, uint(s.assetIndex, U32_MAX));
    const sym = symbol(s.symbol);
    unique(spotSym, sym);
    const balance = u64s(s.balance);
    uint(s.decimals, U8_MAX);
    if (has(s, "maxBalance")) u64s(s.maxBalance);
    if (balance !== 0n) nonZeroSpot?.push(sym);
  }
  nonZeroSpot?.sort();

  const positions: PhoenixRawPosition[] = [];
  const posSym = new Set<string>();
  const signMismatchSymbols: string[] = [];
  for (const r of optList(v, "positions", MAX_POSITIONS_PER_SUBACCOUNT, ctx, path, true) ?? []) {
    if (!isRec(r)) throw bad();
    const sym = symbol(r.symbol);
    unique(posSym, sym);
    u64s(r.positionSequenceNumber);
    const lots = parseSignedLots(r.basePositionLots);
    dec(r.entryPriceTicks);
    const entry = dec(r.entryPriceUsd);
    if (entry !== null && isNeg(entry)) throw bad();
    for (const k of ["virtualQuotePositionLots", "unsettledFundingQuoteLots", "accumulatedFundingQuoteLots"]) dec(r[k]);
    const triggerCount = triggerLists(r, ctx, `${path}.positions.${sym}`, true);
    const pm = byMarket?.get(sym) ?? null;
    const lotSign = lots > 0n ? 1n : lots < 0n ? -1n : 0n;
    const signOk = pm === null || pm.valueSign === lotSign;
    if (!signOk) signMismatchSymbols.push(sym);
    const signed = pm?.positionValueUsd ?? null;
    positions.push({
      subaccountIndex,
      symbol: sym,
      basePositionLots: r.basePositionLots as string,
      side: lots > 0n ? "long" : lots < 0n ? "short" : null,
      entryPriceUsd: entry,
      positionValueUsd: signed,
      sizeUsd: signOk && signed !== null ? (isNeg(signed) ? signed.slice(1) : signed) : null,
      liquidationPriceUsd: pm?.liquidationPriceUsd ?? null,
      liquidation: pm?.liquidation ?? "unknown",
      marginEntry: pm !== null,
      triggerCount,
    });
  }
  positions.sort((a, b) => (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0));

  const groups = optList(v, "orders", MAX_ORDER_GROUPS, ctx, path, true);
  let orderCount: number | null = groups === null ? null : 0;
  const groupSym = new Set<string>();
  const activeGroupSym = new Set<string>();
  const orderSeq = new Set<bigint>();
  for (const g of groups ?? []) {
    if (!isRec(g)) throw bad();
    const sym = symbol(g.symbol);
    unique(groupSym, sym);
    for (const o of list(g.orders, MAX_ORDERS_PER_GROUP, budget)) {
      orderOf(o, orderSeq);
      orderCount = (orderCount ?? 0) + 1;
      activeGroupSym.add(sym);
    }
  }

  // Reconcile margin.positions with what this subaccount visibly holds: a
  // per-market entry is documented for "a market with a position or open
  // orders". An entry with neither is reported exposure that the rows do not
  // show. It can only be judged when rows and orders are both known.
  const shown = (k: string) => has(v, k) || ctx.sdk; // positions/orders are SDK-whitelisted
  let orphanMarginSymbols: string[] | null = [];
  if (byMarket !== null) {
    if (shown("positions") && shown("orders")) orphanMarginSymbols = [...byMarket.keys()].filter((k) => !posSym.has(k) && !activeGroupSym.has(k)).sort();
    else orphanMarginSymbols = null;
  }

  const trigGroups = optList(v, "triggers", MAX_TRIGGER_GROUPS, ctx, path, true);
  let triggerCount: number | null = trigGroups === null ? null : 0;
  const trigSym = new Set<string>();
  for (const g of trigGroups ?? []) {
    if (!isRec(g)) throw bad();
    const sym = symbol(g.symbol);
    unique(trigSym, sym);
    const n = triggerLists(g, ctx, `${path}.triggers.${sym}`, false);
    triggerCount = n === null || triggerCount === null ? null : triggerCount + n;
  }

  const splineSym = new Set<string>();
  const splines = optList(v, "splines", MAX_SPLINES, ctx, path, true);
  for (const s of splines ?? []) {
    if (!isRec(s)) throw bad();
    unique(splineSym, symbol(s.symbol));
    splineOf(s, budget);
  }

  const escrowSeq = new Set<bigint>();
  const escrow = optList(v, "escrowRequests", MAX_ESCROW_REQUESTS, ctx, path, false);
  for (const e of escrow ?? []) escrowOf(e, budget, escrowSeq);

  if (has(v, "lockedDeposit") && v.lockedDeposit !== null) {
    const d = v.lockedDeposit;
    if (!isRec(d)) throw bad();
    dec(d.lockedQuoteLots);
    dec(d.consumedQuoteLots);
  }
  if (has(v, "cooldownStatus") && v.cooldownStatus !== null) {
    const c = v.cooldownStatus;
    if (!isRec(c)) throw bad();
    uint(c.lastDepositSlot);
    uint(c.cooldownPeriodInSlots);
  }
  if (has(v, "capabilities") && v.capabilities !== null) capabilitiesOf(v.capabilities);

  return {
    subaccountIndex,
    kind: subaccountIndex === 0 ? "cross" : "isolated",
    sequence,
    collateralUsd,
    positions,
    orderCount,
    triggerCount,
    splineCount: splines === null ? null : splines.length,
    escrowRequestCount: escrow === null ? null : escrow.length,
    nonZeroSpot,
    margin,
    orphanMarginSymbols,
    signMismatchSymbols: signMismatchSymbols.sort(),
  };
}

/** GET /v1/trader/state/{wallet}?traderPdaIndex=0 → every subaccount of
 *  portfolio 0. The body must name the wallet and PDA index asked about. An
 *  empty subaccount list is the documented "no trader account"; anything
 *  malformed is an error, never an empty account. */
export function parseTraderState(body: unknown, wallet: string, options?: PhoenixParseOptions): PhoenixAccount {
  if (typeof wallet !== "string" || !B58.test(wallet)) throw badRequest();
  const wireProfile = profileOf(options);
  if (!isRec(body) || body.authority !== wallet) throw bad();
  if (body.traderPdaIndex !== 0) throw bad();
  const slot = uint(body.slot);
  const slotIndex = uint(body.slotIndex, U32_MAX);
  const snap = body.snapshot;
  if (!isRec(snap)) throw bad();
  if (snap.version !== PHOENIX_SNAPSHOT_VERSION) throw bad();
  capabilitiesOf(snap.capabilities);
  finite(snap.makerFeeOverrideMultiplier);
  finite(snap.takerFeeOverrideMultiplier);
  const budget = new Budget();
  const raw = list(snap.subaccounts, MAX_SUBACCOUNTS, budget);
  const missing: string[] = [];
  const omitted: string[] = [];
  const ctx: Ctx = { budget, missing, omitted, sdk: wireProfile === "sdk-930d6004-v1" };
  const seen = new Set<number>();
  const subaccounts = raw.map((s) => {
    const sub = subaccountOf(s, ctx);
    unique(seen, sub.subaccountIndex);
    return sub;
  });
  subaccounts.sort((a, b) => a.subaccountIndex - b.subaccountIndex);
  const inconsistent: string[] = [];
  for (const s of subaccounts) {
    for (const k of s.orphanMarginSymbols ?? []) inconsistent.push(`subaccount:${s.subaccountIndex}.margin.positions.${k}`);
    for (const k of s.signMismatchSymbols) inconsistent.push(`subaccount:${s.subaccountIndex}.margin.positions.${k}.positionValue`);
  }
  const any = subaccounts.some((s) => s.positions.length > 0);
  const state: PhoenixAccountState = subaccounts.length === 0 ? "no_account" : any ? "positions" : missing.length || inconsistent.length ? "incomplete_context" : "empty";
  return { authority: wallet, traderPdaIndex: 0, slot, slotIndex, snapshotVersion: PHOENIX_SNAPSHOT_VERSION, sourceAt: null, state, subaccounts, incomplete: missing, wireProfile, omittedAsEmpty: omitted, inconsistent };
}

// ---------------------------------------------------------------- market

export const MARKET_STATUSES = ["uninitialized", "active", "postOnly", "paused", "closed", "tombstoned"] as const;
export type PhoenixMarketStatus = (typeof MARKET_STATUSES)[number];

export interface PhoenixMarket {
  symbol: string;
  /** i8 exponent: lots per base unit = 10^baseLotsDecimals. May be negative. */
  baseLotsDecimals: number;
  marketStatus: PhoenixMarketStatus;
  isolatedOnly: boolean;
}

const MAX_LEVERAGE_TIERS = 16;
const RISK_FACTOR_KEYS = ["maintenance", "backstop", "highRisk", "upnl", "upnlForWithdrawals", "cancelOrder"] as const;

const localSymbol = (v: unknown): string => {
  if (typeof v !== "string" || !SYMBOL.test(v)) throw badRequest();
  return v;
};

/** JsSafeU64 fields Iris does not use: documented as a string, and the
 *  server type also reads a number. Either form, bounded; never used. */
const safeU64 = (v: unknown) => (typeof v === "number" ? uint(v) : u64s(v));

/** GET /v1/view/exchange/market/{symbol} → lot exponent and status. The
 *  body must be the configured market. Every required field is type-checked
 *  so a drifted schema fails rather than half-parsing. */
export function parsePhoenixMarket(body: unknown, expectedSymbol: string): PhoenixMarket {
  const want = localSymbol(expectedSymbol);
  if (!isRec(body) || body.symbol !== want) throw bad();
  const d = body.baseLotsDecimals;
  if (typeof d !== "number" || !Number.isInteger(d) || d < I8_MIN || d > I8_MAX) throw bad();
  const marketStatus = oneOf(body.marketStatus, MARKET_STATUSES);
  const isolatedOnly = bool(body.isolatedOnly);
  uint(body.assetId, I32_MAX);
  text(body.marketPubkey, B58);
  text(body.splinePubkey, B58);
  uint(body.tickSize);
  finite(body.takerFee);
  finite(body.makerFee);
  uint(body.fundingIntervalSeconds, I32_MAX);
  uint(body.fundingPeriodSeconds, I32_MAX);
  // Schema conflict, recorded: the captured OpenAPI says integer/int64, the
  // pinned rise-public SDK (930d6004 rust/types/src/exchange.rs:231) says
  // f64 and its fixture sends 0.001. Any finite number is accepted. The
  // value is unused and never displayed; this is not a live-response claim.
  finite(body.maxFundingRatePerInterval);
  safeU64(body.openInterestCapBaseLots);
  safeU64(body.maxLiquidationSizeBaseLots);
  const tiers = body.leverageTiers;
  if (!Array.isArray(tiers) || tiers.length > MAX_LEVERAGE_TIERS) throw bad();
  for (const t of tiers) {
    if (!isRec(t)) throw bad();
    finite(t.maxLeverage);
    uint(t.maxSizeBaseLots);
    finite(t.limitOrderRiskFactor);
  }
  const rf = body.riskFactors;
  if (!isRec(rf)) throw bad();
  for (const k of RISK_FACTOR_KEYS) finite(rf[k]);
  return { symbol: want, baseLotsDecimals: d, marketStatus, isolatedOnly };
}

// ---------------------------------------------------------------- mark

export interface PhoenixMark {
  symbol: string;
  /** ok: a usable price; no_mark: markPrice null/absent; out_of_range: a
   *  valid double whose String form is outside the product grammar. */
  status: "ok" | "no_mark" | "out_of_range";
  priceUsd: string | null;
  /** The venue sends a JSON double, not an exact venue decimal. */
  priceEncoding: "json_number";
  /** markPrice.slot: provenance only; its meaning beyond the type is undocumented. */
  priceSlot: number | null;
  responseSlot: number;
  responseSlotIndex: number;
  /** Always null: no wall-clock time is documented for the mark. */
  observedAt: null;
}

/** String(double) inside the 15-integer / 30-fraction grammar: no sign, no
 *  exponent form. */
const MARK_STRING = /^\d{1,15}(\.\d{1,30})?$/;

/** GET /v1/market/{symbol}/mark-price → the venue mark. A null mark is
 *  "no mark"; a mistyped one is a bad response. */
export function parsePhoenixMark(body: unknown, expectedSymbol: string): PhoenixMark {
  const want = localSymbol(expectedSymbol);
  if (!isRec(body) || body.symbol !== want) throw bad();
  const responseSlot = uint(body.slot);
  const responseSlotIndex = uint(body.slotIndex, U32_MAX);
  const base = { symbol: want, priceEncoding: "json_number" as const, responseSlot, responseSlotIndex, observedAt: null };
  const mp = has(body, "markPrice") ? body.markPrice : null;
  if (mp === null) return { ...base, status: "no_mark", priceUsd: null, priceSlot: null };
  if (!isRec(mp)) throw bad();
  const price = mp.price;
  if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) throw bad();
  const priceSlot = uint(mp.slot);
  const text = String(price);
  if (!MARK_STRING.test(text)) return { ...base, status: "out_of_range", priceUsd: null, priceSlot };
  return { ...base, status: "ok", priceUsd: text, priceSlot };
}

// ---------------------------------------------------------------- classification

/** Fixture pins only: the live SOL market symbol is not yet known. */
export const PHOENIX_SOL_SYMBOLS = ["SOL", "SOL-PERP"] as const;
export type PhoenixSolSymbol = (typeof PHOENIX_SOL_SYMBOLS)[number];

export const solSymbolOf = (v: unknown): PhoenixSolSymbol => {
  if (typeof v !== "string" || !(PHOENIX_SOL_SYMBOLS as readonly string[]).includes(v)) throw badRequest();
  return v as PhoenixSolSymbol;
};

/** In priority order; `unsupportedReason` is the first that applies. */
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

export interface PhoenixPosition {
  /** `${subaccountIndex}:${symbol}` — unique per parsed body. */
  id: string;
  subaccountIndex: number;
  marginMode: "cross" | "isolated";
  symbol: string;
  side: "long" | "short" | null;
  sizeLots: string;
  /** |lots| / 10^baseLotsDecimals for the configured SOL market; else null. */
  sizeSol: string | null;
  entryPriceUsd: string | null;
  /** |venue positionValue|: the reported signed notional with its sign
   *  stripped (side comes from the lots). Never price x size, never
   *  computed; null when unknown, out of bound or sign-contradictory. */
  sizeUsd: string | null;
  /** The subaccount's quote collateral. */
  collateralUsd: string | null;
  liquidationPriceUsd: string | null;
  liquidation: Liquidation;
  /** Always null: Phoenix reports PnL per subaccount, not per position. */
  pnlUsd: null;
  /** Always null: not reported, and never computed here. */
  leverage: null;
  /** Labelled aggregate for the whole subaccount; not this position's PnL. */
  subaccountUnrealizedPnlUsd: string | null;
  supported: boolean;
  unsupportedReason: PhoenixReason | null;
  unsupportedReasons: PhoenixReason[];
}

export interface PhoenixPositionsView {
  state: PhoenixAccountState;
  positions: PhoenixPosition[];
  /** true: an order is shown; false: every subaccount's orders are shown (or
   *  SDK-profile defaulted) and empty; null: not shown, so unknown. */
  hasOpenOrders: boolean | null;
  incomplete: string[];
  /** Paths read as empty under the caller-selected SDK profile (see PHOENIX_WIRE_PROFILES). */
  omittedAsEmpty: string[];
  /** Self-contradictions in the body; any entry blocks every position. */
  inconsistent: string[];
  account: { authority: string; traderPdaIndex: 0; asOfSlot: number; asOfSlotIndex: number; snapshotVersion: typeof PHOENIX_SNAPSHOT_VERSION; wireProfile: PhoenixWireProfile };
  /** Always null: no account wall-clock time exists to bind. */
  sourceAt: null;
  /** Always false in this slice: no freshness gate has been accepted. */
  liveScenarioEnabled: false;
}

/** Labels every position row. Supported means exactly one non-zero position
 *  across portfolio 0, in an isolated subaccount, on the configured SOL
 *  market while it is active, with every risk array shown and nothing else
 *  open anywhere: no orders, triggers (canonical, legacy or conditional),
 *  splines, escrow or non-zero spot collateral, margin computed WITH the
 *  row's own per-market entry, and no self-contradiction anywhere in the
 *  body (orphan per-market margin entries, positionValue/lot sign mismatch). */
export function classifyPhoenix(account: PhoenixAccount, market: PhoenixMarket | null, solSymbol: string): PhoenixPositionsView {
  const sol = solSymbolOf(solSymbol);
  if (market !== null && market.symbol !== sol) throw badRequest();
  const subs = account.subaccounts;
  const rows = subs.flatMap((s) => s.positions.map((p) => ({ s, p })));
  const nonZero = rows.filter(({ p }) => p.side !== null).length;
  const incomplete = account.incomplete.length > 0;
  const inconsistent = account.inconsistent.length > 0;
  // A null count is unknown and already blocks support as incomplete_context;
  // these flags only record exposure that is actually shown.
  const pos = (n: number | null) => n !== null && n > 0;
  const anySpot = subs.some((s) => (s.nonZeroSpot?.length ?? 0) > 0);
  const anyOrders = subs.some((s) => pos(s.orderCount));
  const anyTriggers = subs.some((s) => pos(s.triggerCount) || s.positions.some((p) => pos(p.triggerCount)));
  const anySplines = subs.some((s) => pos(s.splineCount));
  const anyEscrow = subs.some((s) => pos(s.escrowRequestCount));
  const hasOpenOrders = anyOrders ? true : subs.every((s) => s.orderCount === 0) ? false : null;

  const positions = rows.map(({ s, p }): PhoenixPosition => {
    const isSol = p.symbol === sol;
    const sizeSol = isSol && market !== null ? lotsToBaseUnits(parseSignedLots(p.basePositionLots), market.baseLotsDecimals) : null;
    const reasons: PhoenixReason[] = [];
    if (incomplete) reasons.push("incomplete_context");
    if (inconsistent) reasons.push("margin_inconsistent");
    if (!isSol) reasons.push("unsupported_market");
    else if (market === null) reasons.push("market_unknown");
    else if (market.marketStatus !== "active") reasons.push("market_inactive");
    if (p.side === null || (isSol && market !== null && sizeSol === null)) reasons.push("missing_size");
    if (s.kind === "cross") reasons.push("cross_margin");
    if (nonZero > 1) reasons.push("multiple_positions");
    // Aggregate margin is not enough: the row's own per-market entry must exist.
    if (s.margin.status !== "ok" || !p.marginEntry) reasons.push("margin_unavailable");
    if (anySpot) reasons.push("spot_collateral");
    if (anyOrders) reasons.push("open_orders");
    if (anyTriggers) reasons.push("triggers");
    if (anySplines) reasons.push("splines");
    if (anyEscrow) reasons.push("escrow");
    return {
      id: `${p.subaccountIndex}:${p.symbol}`,
      subaccountIndex: p.subaccountIndex,
      marginMode: s.kind,
      symbol: p.symbol,
      side: p.side,
      sizeLots: p.basePositionLots,
      sizeSol,
      entryPriceUsd: p.entryPriceUsd,
      sizeUsd: p.sizeUsd,
      collateralUsd: s.collateralUsd,
      liquidationPriceUsd: p.liquidationPriceUsd,
      liquidation: p.liquidation,
      pnlUsd: null,
      leverage: null,
      subaccountUnrealizedPnlUsd: s.margin.subaccountUnrealizedPnlUsd,
      supported: reasons.length === 0,
      unsupportedReason: reasons[0] ?? null,
      unsupportedReasons: reasons,
    };
  });

  return {
    state: account.state,
    positions,
    hasOpenOrders,
    incomplete: [...account.incomplete],
    omittedAsEmpty: [...account.omittedAsEmpty],
    inconsistent: [...account.inconsistent],
    account: { authority: account.authority, traderPdaIndex: 0, asOfSlot: account.slot, asOfSlotIndex: account.slotIndex, snapshotVersion: account.snapshotVersion, wireProfile: account.wireProfile },
    sourceAt: null,
    liveScenarioEnabled: false,
  };
}

// ---------------------------------------------------------------- reader

/** Most nested objects/arrays a Phoenix body may have (bodies use under 10). */
export const MAX_JSON_DEPTH = 32;

const JSON_NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
const HEX4 = /^[0-9A-Fa-f]{4}$/;
const SIMPLE_ESCAPES = "\"\\/bfnrt";

/** Strict RFC 8259 validator run on the (already byte-capped) text BEFORE
 *  JSON.parse, which would silently keep only the last of two equal member
 *  names. Rejects, as a 502 bad response: any grammar error, trailing data,
 *  nesting deeper than MAX_JSON_DEPTH, and any object with two members whose
 *  names are equal AFTER escape decoding ("a" and "\u0061" are the same
 *  name). Names are compared per object only: the same name in sibling or
 *  nested objects, or inside a string value, is fine. It never accepts text
 *  that JSON.parse rejects. No dependency, no recursion beyond the depth cap. */
export function scanPhoenixJson(text: string): void {
  if (typeof text !== "string") throw bad();
  const n = text.length;
  let i = 0;
  const ws = () => {
    for (; i < n; i++) {
      const c = text.charCodeAt(i);
      if (c !== 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) return;
    }
  };
  const str = (): string => {
    const start = i;
    i += 1; // opening quote
    let escaped = false;
    for (;;) {
      if (i >= n) throw bad();
      const c = text.charCodeAt(i);
      if (c === 0x22) break;
      if (c < 0x20) throw bad();
      if (c === 0x5c) {
        escaped = true;
        const e = text[i + 1];
        if (e === "u") {
          if (!HEX4.test(text.slice(i + 2, i + 6))) throw bad();
          i += 6;
        } else if (e !== undefined && SIMPLE_ESCAPES.includes(e)) {
          i += 2;
        } else {
          throw bad();
        }
      } else {
        i += 1;
      }
    }
    i += 1; // closing quote
    return escaped ? (JSON.parse(text.slice(start, i)) as string) : text.slice(start + 1, i - 1);
  };
  const literal = (word: string) => {
    if (text.slice(i, i + word.length) !== word) throw bad();
    i += word.length;
  };
  const value = (depth: number): void => {
    ws();
    const c = text[i];
    if (c === "{" || c === "[") {
      if (depth >= MAX_JSON_DEPTH) throw bad();
      const object = c === "{";
      const close = object ? "}" : "]";
      const names = new Set<string>();
      i += 1;
      ws();
      if (text[i] === close) {
        i += 1;
        return;
      }
      for (;;) {
        if (object) {
          ws();
          if (text[i] !== '"') throw bad();
          const name = str();
          if (names.has(name)) throw bad();
          names.add(name);
          ws();
          if (text[i] !== ":") throw bad();
          i += 1;
        }
        value(depth + 1);
        ws();
        if (text[i] === ",") {
          i += 1;
          continue;
        }
        if (text[i] === close) {
          i += 1;
          return;
        }
        throw bad();
      }
    }
    if (c === '"') {
      str();
      return;
    }
    if (c === "t") return literal("true");
    if (c === "f") return literal("false");
    if (c === "n") return literal("null");
    JSON_NUMBER.lastIndex = i;
    if (!JSON_NUMBER.test(text)) throw bad();
    i = JSON_NUMBER.lastIndex;
  };
  value(0);
  ws();
  if (i !== n) throw bad();
}

export const PHOENIX_ORIGIN = "https://perp-api.phoenix.trade";
export const PHOENIX_MAX_BYTES = 262_144;
export const PHOENIX_TIMEOUT_MS = 8_000;

const unavailable = () => new SeekerError(503, "PHOENIX_UNAVAILABLE");

export interface PhoenixReaderConfig {
  /** Required. There is deliberately no default and no global fallback. */
  fetchImpl: typeof fetch;
  /** Fixture pin. Live use needs an authorized symbol check first. */
  solSymbol: PhoenixSolSymbol;
}

export interface PhoenixSources {
  /** Parsed JSON of GET /v1/trader/state/{wallet}?traderPdaIndex=0. */
  traderState(wallet: string): Promise<unknown>;
  /** Parsed JSON of GET /v1/view/exchange/market/{solSymbol}. */
  market(): Promise<unknown>;
  /** Parsed JSON of GET /v1/market/{solSymbol}/mark-price. */
  markPrice(): Promise<unknown>;
}

class BadBody extends Error {}
class Aborted extends Error {}
const CONTENT_LENGTH = /^[0-9]{1,15}$/;

/** JSON.parse reviver (PHX-NUM-1): records the source text of every numeric
 *  `value` / `decimals` member in RAW_NUMBERS (JSON.parse source text access;
 *  null when the runtime does not supply it). Every value is returned
 *  unchanged, so the parsed result is identical; only marginText reads the
 *  record, so finite f64 fields and generic fractions are unaffected. */
function keepRawNumbers(this: unknown, key: string, value: unknown, context?: { source?: unknown }): unknown {
  if (typeof value === "number" && (key === "value" || key === "decimals") && typeof this === "object" && this !== null) {
    let entry = RAW_NUMBERS.get(this);
    if (entry === undefined) {
      entry = {};
      RAW_NUMBERS.set(this, entry);
    }
    entry[key] = typeof context?.source === "string" ? context.source : null;
  }
  return value;
}

/** Best-effort stream cleanup that can never hold a rejection. A cancel()
 *  that throws, rejects or never settles is ignored: nothing awaits it, and
 *  the caller's deadline still bounds the whole GET. */
function release(target: { cancel(): Promise<void> } | null | undefined): void {
  try {
    const p = target?.cancel();
    if (p && typeof p.then === "function") p.then(undefined, () => {});
  } catch {
    // ignored: cleanup is never allowed to change or delay the outcome
  }
}

async function readCapped(res: Response, aborted: Promise<never>): Promise<string> {
  const body = res.body;
  const declared = res.headers.get("content-length");
  if (declared !== null && (!CONTENT_LENGTH.test(declared) || Number(declared) > PHOENIX_MAX_BYTES)) {
    release(body);
    throw new BadBody();
  }
  if (!body) throw new BadBody();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), aborted]);
      if (done) break;
      if (!(value instanceof Uint8Array)) throw new BadBody();
      size += value.byteLength;
      if (size > PHOENIX_MAX_BYTES) throw new BadBody();
      chunks.push(value);
    }
  } catch (e) {
    release(reader);
    throw e;
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    throw new BadBody();
  }
}

/** The only code that talks to Phoenix: three fixed GET paths on one origin
 *  through the injected fetch. No auth, no redirects, no retries, no logs. */
export function phoenixReader(config: PhoenixReaderConfig): PhoenixSources {
  if (!isRec(config) || typeof config.fetchImpl !== "function") throw badRequest();
  const sol = solSymbolOf(config.solSymbol);
  const fetchImpl = config.fetchImpl; // called unbound: Workers' fetch rejects a foreign `this`

  const get = (path: string): Promise<unknown> => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // One deadline for the whole GET: headers, body, parse and cleanup.
    const aborted = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Aborted());
      }, PHOENIX_TIMEOUT_MS);
    });
    aborted.catch(() => {});
    const work = async (): Promise<unknown> => {
      let res: Response;
      try {
        res = await Promise.race([
          fetchImpl(`${PHOENIX_ORIGIN}${path}`, {
            method: "GET",
            headers: { accept: "application/json" },
            redirect: "manual",
            signal: controller.signal,
          }),
          aborted,
        ]);
        if (res.status !== 200) {
          // Redirects included: never a hop to a host nobody vetted.
          release(res.body);
          throw unavailable();
        }
      } catch (e) {
        throw e instanceof SeekerError ? e : unavailable();
      }
      let text: string;
      try {
        text = await readCapped(res, aborted);
      } catch (e) {
        throw e instanceof BadBody ? bad() : unavailable();
      }
      try {
        scanPhoenixJson(text); // duplicate names, depth and grammar, before JSON.parse
        return JSON.parse(text, keepRawNumbers);
      } catch {
        throw bad();
      }
    };
    return Promise.race([work(), aborted])
      .catch((e: unknown) => {
        throw e instanceof SeekerError ? e : unavailable();
      })
      .finally(() => clearTimeout(timer));
  };

  return {
    async traderState(wallet) {
      if (typeof wallet !== "string" || !B58.test(wallet)) throw badRequest();
      return get(`/v1/trader/state/${wallet}?traderPdaIndex=0`);
    },
    async market() {
      return get(`/v1/view/exchange/market/${sol}`);
    },
    async markPrice() {
      return get(`/v1/market/${sol}/mark-price`);
    },
  };
}
