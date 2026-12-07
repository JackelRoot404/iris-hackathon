// Seeker perps companion: an opt-in, read-only snapshot of the signed-in
// wallet's Flash Trade positions. Private prototype; off unless the server
// env sets PERPS_ENABLED to exactly "true".
//
//   - Only the session's own wallet is read; a request carries no owner, and
//     anything in the query string or headers is ignored.
//   - Separate consent. The wallet is sent to Flash, a third party the
//     holdings consent never covered, so holdings consent does not grant it
//     and it does not grant holdings. Bound to the session that granted it,
//     checked before any read and again after, withdrawn at sign-out and at
//     a fresh sign-in.
//   - Two fixed GETs on https://flashapi.trade: /owner/{wallet} and
//     /prices/SOL. No SDK, no transaction builder, no write of any kind.
//     Manual redirects (any 3xx fails), a timeout, a streamed byte cap.
//   - Positions are never stored and logs carry no wallet, market or amount.
//   - Flash's basket documents no account timestamp or slot, so `sourceAt`
//     and `slot` are always null: a fresh fetch is not proof the account
//     snapshot is fresh, and nothing is invented to say otherwise.
//   - An upstream failure is an error, never "no positions"; a basket Flash
//     has not indexed is `not_indexed`, never `empty`.
//
// Nothing here builds, signs or submits a transaction, and nothing here
// recomputes risk: venue fields are shown as the venue reported them.

import { PROTOTYPE_USER_AGENT as USER_AGENT } from "./board.ts";
import { perpsConsentKey, rateLimit, SeekerError, type LiveSession, type SeekerStore } from "./seeker.ts";

export { perpsConsentKey };

export const PERPS_SCHEMA_VERSION = 1;
export const FLASH_ORIGIN = "https://flashapi.trade";
export const PERPS_SOURCE_URL = "https://docs.flash.trade/flash-trade/flash-trade-protocol/build-on-flash/flash-trade-v2/reference/account-and-positions";
/** Reads per Genesis Token per minute. */
export const PERPS_PER_MIN = 2;
/** Reads per minute across every caller. Each read is at most two Flash GETs. */
export const PERPS_ALL_PER_MIN = 6;
/** More positions than this is an error, never a truncated list. */
export const MAX_POSITIONS = 20;
export const MAX_ORDERS = 50;
const MAX_FLASH_BYTES = 262_144;
const FLASH_TIMEOUT_MS = 8_000;
/** Clock skew tolerated on Flash's price timestamp. */
const FUTURE_SKEW_MS = 60_000;

type R = Record<string, unknown>;
const isRec = (v: unknown): v is R => typeof v === "object" && v !== null && !Array.isArray(v);
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SYMBOL = /^[A-Za-z0-9]{1,16}$/;
const DECIMAL = /^-?\d{1,30}(\.\d{1,30})?$/;
/** Canonical, padded, non-empty standard base64: Flash's documented basketData. */
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{4}|[A-Za-z0-9+/]{3}=|[A-Za-z0-9+/]{2}==)$/;
const SENTINELS = new Set(["", "-", "nan", "-nan", "infinity", "+infinity", "-infinity", "inf", "+inf", "-inf", "n/a", "na", "null", "undefined", "none"]);
/** Integer digits beyond this are a sentinel (u64::MAX and friends), not a number. */
const MAX_INT_DIGITS = 15;

const bad = () => new SeekerError(502, "FLASH_BAD_RESPONSE");
const unavailable = () => new SeekerError(503, "FLASH_UNAVAILABLE");
const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");

export type PerpsState = "positions" | "empty" | "not_indexed";
export type UnsupportedReason = "unsupported_market" | "multiple_positions" | "open_orders" | "missing_size";

export interface PerpPosition {
  /** The positionMetrics map key (base58). */
  id: string;
  symbol: string;
  collateralSymbol: string;
  side: "long" | "short";
  entryPriceUsd: string | null;
  sizeUsd: string | null;
  /** Position size in SOL; null for any market that is not SOL. */
  sizeSol: string | null;
  collateralUsd: string | null;
  pnlUsd: string | null;
  liquidationPriceUsd: string | null;
  leverage: string | null;
  supported: boolean;
  unsupportedReason: UnsupportedReason | null;
}

export interface PerpsReport {
  kind: "iris_perps";
  schemaVersion: typeof PERPS_SCHEMA_VERSION;
  environment: "staging";
  mode: "live";
  venue: "flash";
  observedAt: string;
  /** Always null: Flash documents no reliable account timestamp. */
  sourceAt: null;
  sourceUrl: typeof PERPS_SOURCE_URL;
  state: PerpsState;
  positions: PerpPosition[];
  mark: { priceUsd: string | null; observedAt: string | null };
  hasOpenOrders: boolean;
  /** Always null: Flash documents no slot. */
  slot: null;
}

// ---------------------------------------------------------------- parsing

/** A venue decimal string, preserved as-is, or null for a sentinel. A value of
 *  the wrong type, or text that is neither a decimal nor a known sentinel,
 *  fails the whole response: drift in the schema is not "no value". */
function dec(v: unknown, signed: boolean): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string") throw bad();
  if (SENTINELS.has(v.trim().toLowerCase())) return null;
  if (!DECIMAL.test(v)) throw bad();
  const negative = v.startsWith("-");
  const [int, frac = ""] = (negative ? v.slice(1) : v).split(".");
  if (int.replace(/^0+/, "").length > MAX_INT_DIGITS) return null;
  const zero = /^0+$/.test(int) && /^0*$/.test(frac);
  if (!signed && (negative || zero)) return null;
  return zero ? "0" : v;
}

const sym = (v: unknown): string => {
  if (typeof v !== "string" || !SYMBOL.test(v)) throw bad();
  return v;
};

function position(id: string, dto: unknown): Omit<PerpPosition, "supported" | "unsupportedReason"> {
  if (!B58.test(id) || !isRec(dto)) throw bad();
  const symbol = sym(dto.marketSymbol);
  const collateralSymbol = sym(dto.collateralSymbol);
  if (dto.sideUi !== "Long" && dto.sideUi !== "Short") throw bad();
  const size = dec(dto.sizeAmountUi, false);
  return {
    id,
    symbol,
    collateralSymbol,
    side: dto.sideUi === "Long" ? "long" : "short",
    entryPriceUsd: dec(dto.entryPriceUi, false),
    sizeUsd: dec(dto.sizeUsdUi, false),
    sizeSol: symbol === "SOL" ? size : null,
    collateralUsd: dec(dto.collateralUsdUi, false),
    pnlUsd: dec(dto.pnlWithFeeUsdUi, true),
    liquidationPriceUsd: dec(dto.liquidationPriceUi, false),
    leverage: dec(dto.leverageUi, false),
  };
}

const own = (o: R) => Object.keys(o);

export interface OwnerSnapshot {
  state: PerpsState;
  positions: PerpPosition[];
  hasOpenOrders: boolean;
}

/** GET /owner/{owner} → positions. The body must name the wallet asked
 *  about; a null basket is "not indexed", never an empty account. */
export function parseOwner(body: unknown, wallet: string): OwnerSnapshot {
  if (!isRec(body) || body.owner !== wallet) throw bad();
  const { basketPubkey, basketData, positionMetrics, orderMetrics } = body;
  if (basketPubkey !== null && (typeof basketPubkey !== "string" || !B58.test(basketPubkey))) throw bad();
  // Documented as base64 raw basket bytes, or null before ingestion. Only the
  // shape is checked: the bytes are never decoded here.
  if (basketData !== null && (typeof basketData !== "string" || !BASE64.test(basketData))) throw bad();
  if (basketPubkey === null || basketData === null) {
    // Not indexed. Any positions or orders alongside contradict that.
    for (const m of [positionMetrics, orderMetrics]) {
      if (m === null || m === undefined) continue;
      if (!isRec(m) || own(m).length > 0) throw bad();
    }
    return { state: "not_indexed", positions: [], hasOpenOrders: false };
  }
  if (!isRec(positionMetrics) || !isRec(orderMetrics)) throw bad();
  const ids = own(positionMetrics);
  const orders = own(orderMetrics);
  if (ids.length > MAX_POSITIONS || orders.length > MAX_ORDERS) throw bad();
  for (const k of orders) if (!B58.test(k) || !isRec(orderMetrics[k])) throw bad();
  const hasOpenOrders = orders.length > 0;
  const rows = ids.map((id) => position(id, positionMetrics[id]));
  rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  // The one envelope Iris can model: a single SOL position with USDC
  // collateral, a known SOL size, and nothing else open. Every other position
  // is still shown, with the reason it is not modelled.
  const positions: PerpPosition[] = rows.map((p) => {
    let reason: UnsupportedReason | null = null;
    if (p.symbol !== "SOL" || p.collateralSymbol !== "USDC") reason = "unsupported_market";
    else if (rows.length !== 1) reason = "multiple_positions";
    else if (hasOpenOrders) reason = "open_orders";
    else if (p.sizeSol === null) reason = "missing_size";
    return { ...p, supported: reason === null, unsupportedReason: reason };
  });
  return { state: positions.length ? "positions" : "empty", positions, hasOpenOrders };
}

const NO_MARK = { priceUsd: null, observedAt: null } as const;
const MIN_MARK_MS = Date.parse("2020-01-01T00:00:00Z");

/** GET /prices/SOL → the venue mark. Anything off (wrong type, non-finite,
 *  out of bounds, a stamp from the future) is no mark at all. */
export function parseMark(body: unknown, nowMs: number): { priceUsd: string | null; observedAt: string | null } {
  if (!isRec(body)) return NO_MARK;
  const p = body.priceUi;
  const us = body.timestampUs;
  if (typeof p !== "number" || !Number.isFinite(p) || p < 1e-6 || p > 1e9) return NO_MARK;
  if (typeof us !== "number" || !Number.isSafeInteger(us) || us <= 0) return NO_MARK;
  const ms = Math.floor(us / 1000);
  if (ms < MIN_MARK_MS || ms > nowMs + FUTURE_SKEW_MS) return NO_MARK;
  const priceUsd = String(p);
  if (!/^\d{1,10}(\.\d{1,20})?$/.test(priceUsd)) return NO_MARK;
  return { priceUsd, observedAt: iso(ms) };
}

export function assemblePerps(owner: OwnerSnapshot, mark: { priceUsd: string | null; observedAt: string | null }, nowMs: number): PerpsReport {
  return {
    kind: "iris_perps",
    schemaVersion: PERPS_SCHEMA_VERSION,
    environment: "staging",
    mode: "live",
    venue: "flash",
    observedAt: iso(nowMs),
    sourceAt: null,
    sourceUrl: PERPS_SOURCE_URL,
    state: owner.state,
    positions: owner.positions,
    mark: { priceUsd: mark.priceUsd, observedAt: mark.observedAt },
    hasOpenOrders: owner.hasOpenOrders,
    slot: null,
  };
}

// ---------------------------------------------------------------- reader

export interface PerpsSources {
  /** Parsed JSON of GET /owner/{wallet}. Throws SeekerError on failure. */
  owner(wallet: string): Promise<unknown>;
  /** Parsed JSON of GET /prices/SOL. Throws SeekerError on failure. */
  solPrice(): Promise<unknown>;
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

/** The only code that talks to Flash: two fixed GET paths on one origin. */
export function flashReader(fetchImpl: typeof fetch = fetch): PerpsSources {
  const get = async (path: string): Promise<unknown> => {
    let res: Response;
    try {
      res = await fetchImpl(`${FLASH_ORIGIN}${path}`, {
        method: "GET",
        headers: { "user-agent": USER_AGENT, accept: "application/json" },
        signal: AbortSignal.timeout(FLASH_TIMEOUT_MS),
        redirect: "manual",
      });
    } catch {
      throw unavailable();
    }
    // Any redirect is a failure rather than a hop to a host nobody vetted.
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => {});
      throw unavailable();
    }
    let text: string;
    try {
      text = await readCapped(res, MAX_FLASH_BYTES);
    } catch (e) {
      throw e instanceof TooLarge ? bad() : unavailable();
    }
    try {
      return JSON.parse(text);
    } catch {
      throw bad();
    }
  };
  return {
    async owner(wallet) {
      if (typeof wallet !== "string" || !B58.test(wallet)) throw new SeekerError(400, "FLASH_BAD_REQUEST");
      return get(`/owner/${wallet}`);
    },
    async solPrice() {
      return get("/prices/SOL");
    },
  };
}

// ---------------------------------------------------------------- consent + access

export interface PerpsEnv {
  PERPS_ENABLED?: string;
}

/** Exactly "true". Anything else, unset included, keeps perps off. */
export const perpsEnabled = (env: PerpsEnv): boolean => env.PERPS_ENABLED === "true";

/** Does *this session* hold the wallet's perps consent? Same shape as the
 *  holdings rule, a different row: the device's current session must be the
 *  one that granted it, for the wallet it was granted for. */
export async function hasPerpsConsent(store: SeekerStore, session: LiveSession): Promise<boolean> {
  if ((await store.get(`current:${session.mint}`)) !== session.id) return false;
  const raw = await store.get(perpsConsentKey(session.mint));
  if (!raw) return false;
  try {
    const row = JSON.parse(raw) as { wallet?: unknown; session?: unknown };
    return row.wallet === session.wallet && row.session === session.id;
  } catch {
    return false;
  }
}

export async function setPerpsConsent(env: PerpsEnv, store: SeekerStore, session: LiveSession, body: unknown, nowMs = Date.now()): Promise<{ perpsConsent: boolean }> {
  if (!isRec(body) || typeof body.granted !== "boolean") throw new SeekerError(400, "BAD_REQUEST");
  const current = `current:${session.mint}`;
  if (!body.granted) {
    // Withdrawal is free, never limited and works with the feature off: no
    // switch or limit may keep a wallet turned on.
    await store.deleteIfEquals(current, session.id, [perpsConsentKey(session.mint)]);
    return { perpsConsent: false };
  }
  // No grant may be recorded for a feature that is off: the row names a wallet.
  if (!perpsEnabled(env)) throw new SeekerError(503, "PERPS_DISABLED");
  if (!(await rateLimit(store, "perps-consent", session.mint, nowMs))) throw new SeekerError(429, "RATE_LIMITED");
  const row = JSON.stringify({ wallet: session.wallet, session: session.id, grantedAt: iso(nowMs) });
  // Compare-and-set: a grant from a session retired while this request was in
  // flight must not switch a newer sign-in on.
  if (!(await store.putIfEquals(current, session.id, perpsConsentKey(session.mint), row))) throw new SeekerError(401, "UNAUTHORIZED");
  return { perpsConsent: true };
}

const consented = async (store: SeekerStore, session: LiveSession) => {
  if (!(await hasPerpsConsent(store, session))) throw new SeekerError(403, "PERPS_CONSENT_REQUIRED");
};

/** The only way to a perps read. Order: switch, consent (both refuse without
 *  writing or spending), this device's limit, the desk-wide limit, then Flash;
 *  consent is checked again before the result is handed over. */
export async function perpsFor(env: PerpsEnv, store: SeekerStore, session: LiveSession, src: PerpsSources, nowMs = Date.now()): Promise<PerpsReport> {
  if (!perpsEnabled(env)) throw new SeekerError(503, "PERPS_DISABLED");
  await consented(store, session);
  if (!(await rateLimit(store, "perps", session.mint, nowMs, PERPS_PER_MIN))) throw new SeekerError(429, "RATE_LIMITED");
  if (!(await rateLimit(store, "perps-all", "all", nowMs, PERPS_ALL_PER_MIN))) throw new SeekerError(429, "RATE_LIMITED");
  let body: unknown;
  try {
    body = await src.owner(session.wallet);
  } catch (e) {
    throw e instanceof SeekerError ? e : unavailable();
  }
  const owner = parseOwner(body, session.wallet);
  // The mark only serves a position, and the wallet may have withdrawn while
  // the owner read ran: check before spending the second call.
  let mark: { priceUsd: string | null; observedAt: string | null } = NO_MARK;
  if (owner.state === "positions") {
    await consented(store, session);
    try {
      mark = parseMark(await src.solPrice(), nowMs);
    } catch {
      mark = NO_MARK; // positions stand on their own; the mark is shown missing
    }
  }
  const report = assemblePerps(owner, mark, nowMs);
  await consented(store, session);
  return report;
}
