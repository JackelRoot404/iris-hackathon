// SYNTHETIC Phoenix bodies and an in-memory fake HTTP transport for the v2
// route tests (desk and the mobile cross-package contract test). Not a test
// file itself (the runner only picks up *.test.ts).
//
// Every body here is hand-written from the captured OpenAPI component shapes
// (TraderStateSnapshotResponse, ExchangeMarketConfig, MarkPriceResponse), the
// same shapes tests/perps-phoenix.test.ts uses. Identifiers are obviously fake
// base58 strings; numbers are arbitrary. Nothing here is a live Phoenix
// response, and the SOL-PERP symbol is a fixture pin, not a live-symbol
// witness. The archived SDK fixture is read byte-for-byte and only its
// placeholder authority is substituted in memory.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export type J = Record<string, any>;
export const clone = <T>(v: T): T => structuredClone(v);
export const SOL = "SOL-PERP"; // fixture pin only

export const capabilities = () => {
  const yes = { immediate: true };
  return {
    flags: 63,
    state: "active",
    capabilities: { placeLimitOrder: yes, placeMarketOrder: yes, riskIncreasingTrade: yes, riskReducingTrade: yes, depositCollateral: yes, withdrawCollateral: yes },
  };
};

export const posMargin = (over: J = {}) => ({
  positionValue: "1423.15",
  positionInitialMargin: "142.31",
  initialMargin: "142.31",
  maintenanceMargin: "71.15",
  backstopMargin: "35.57",
  limitOrderMargin: "0",
  liquidationPrice: "118.42",
  ...over,
});

export const margin = (positions: J = {}, over: J = {}) => ({
  effectiveCollateral: "250.5",
  effectiveCollateralForWithdrawals: "240",
  withdrawableQuoteCollateral: "100",
  lockedDepositRemaining: "0",
  unrealizedPnl: "-12.75",
  discountedUnrealizedPnl: "-12.75",
  unsettledFundingOwed: "0.01",
  accumulatedFunding: "-0.2",
  portfolioValue: "237.75",
  maintenanceMargin: "71.15",
  cancelMargin: "60",
  initialMargin: "142.31",
  initialMarginForWithdrawals: "150",
  riskState: "healthy",
  riskTier: "safe",
  positions,
  ...over,
});

export const pos = (symbol: string, lots: string, over: J = {}) => ({
  symbol,
  positionSequenceNumber: "7",
  basePositionLots: lots,
  entryPriceTicks: "142315",
  entryPriceUsd: "142.315",
  virtualQuotePositionLots: "-1423150000",
  unsettledFundingQuoteLots: "0",
  accumulatedFundingQuoteLots: "-200000",
  takeProfitTriggers: [],
  stopLossTriggers: [],
  conditionalTakeProfitTriggers: [],
  conditionalStopLossTriggers: [],
  ...over,
});

const trigger = () => ({ triggerPriceTicks: "160000", executionPriceTicks: "159000", side: "ask", kind: "ioc" });
export const tp = (id = "1") => ({ takeProfitId: id, trigger: trigger(), status: "active" });
export const order = (seq = "11", over: J = {}) => ({
  orderSequenceNumber: seq,
  side: "bid",
  orderType: "limit",
  priceTicks: "130000",
  priceUsd: "130",
  sizeRemainingLots: "500",
  initialSizeLots: "500",
  reduceOnly: false,
  status: "open",
  ...over,
});
export const spot = (symbol = "SOL", balance = "0", assetIndex = 1) => ({ assetIndex, symbol, balance, decimals: 9, maxBalance: "1000000000000" });
export const spline = (symbol = SOL) => ({ symbol, midPriceTicks: "143000", bidFilledAmountLots: "0", askFilledAmountLots: "0" });
export const escrow = (seq = "1") => ({
  sequenceNumber: seq,
  senderAuthority: "SynthetcSender11111111111111111111111111111",
  senderPdaIndex: 0,
  senderSubaccountIndex: 0,
  initialSlot: "312000000",
  actions: [{ kind: "noop" }],
});

export const sub = (subaccountIndex: number, over: J = {}) => ({
  subaccountIndex,
  sequence: 42,
  collateral: "250.5",
  spotCollaterals: [spot()],
  escrowRequests: [],
  positions: [],
  orders: [],
  splines: [],
  triggers: [],
  margin: margin(),
  marginError: null,
  ...over,
});

/** One isolated long of 1 SOL-PERP (lots 1000 at baseLotsDecimals 3). */
export const isolatedLong = (lots = "1000", over: J = {}) =>
  sub(1, {
    positions: [pos(SOL, lots)],
    margin: margin({ [SOL]: posMargin(lots.startsWith("-") ? { positionValue: "-1423.15" } : {}) }),
    ...over,
  });

export const state = (wallet: string, subaccounts: J[] = [sub(0), isolatedLong()], over: J = {}) => ({
  authority: wallet,
  traderPdaIndex: 0,
  slot: 312_000_123,
  slotIndex: 4,
  snapshot: { version: 1, capabilities: capabilities(), makerFeeOverrideMultiplier: 1.0, takerFeeOverrideMultiplier: 1.0, subaccounts },
  ...over,
});

export const market = (over: J = {}) => ({
  symbol: SOL,
  assetId: 1,
  marketPubkey: "SynthMarket1111111111111111111111111111111",
  splinePubkey: "SynthSp1ine1111111111111111111111111111111",
  tickSize: 1,
  baseLotsDecimals: 3,
  takerFee: 0.0005,
  makerFee: 0.0002,
  fundingIntervalSeconds: 3600,
  fundingPeriodSeconds: 86400,
  maxFundingRatePerInterval: 0.001,
  marketStatus: "active",
  isolatedOnly: false,
  openInterestCapBaseLots: "100000000",
  maxLiquidationSizeBaseLots: "1000000",
  leverageTiers: [{ maxLeverage: 20, maxSizeBaseLots: 1000000, limitOrderRiskFactor: 0.5 }],
  riskFactors: { maintenance: 0.05, backstop: 0.03, highRisk: 0.1, upnl: 1, upnlForWithdrawals: 0.9, cancelOrder: 0.07 },
  ...over,
});

export const mark = (price: unknown = 143.21, over: J = {}) => ({
  symbol: SOL,
  slot: 312_000_130,
  slotIndex: 2,
  markPrice: price === null ? null : { price, slot: 312_000_129 },
  ...over,
});

// ---------------------------------------------------------------- archived SDK fixture

export const SDK_FIXTURE_SHA256 = "81586d83efe48b418a46baf4c1d1dbca381d8d9cf5b6a14a815119833be8159e";
/** The SDK fixture's exact text with only its placeholder authority replaced
 *  (in memory). The file on disk is never modified. */
export function sdkFixtureText(wallet: string): string {
  const bytes = readFileSync(new URL("./fixtures/phoenix/trader_state_snapshot.json", import.meta.url));
  if (createHash("sha256").update(bytes).digest("hex") !== SDK_FIXTURE_SHA256) throw new Error("SDK fixture hash drift");
  const text = bytes.toString("utf8");
  if (text.split('"AUTHORITY"').length !== 2) throw new Error("SDK fixture placeholder drift");
  return text.replace('"AUTHORITY"', JSON.stringify(wallet));
}

// ---------------------------------------------------------------- fake HTTP

export type Route = "trader" | "market" | "mark";
export interface FakeCall {
  route: Route | "other";
  url: string;
  init: RequestInit;
  at: number;
}
/** What one route answers: a body (JSON-encoded unless already a string), a
 *  full Response factory, or a delay before either. */
export interface Answer {
  body?: unknown;
  text?: string;
  status?: number;
  delayMs?: number;
  /** Headers sent, then a body that never yields another chunk. */
  stallBody?: boolean;
  /** fetch never settles (and ignores the abort signal). */
  hang?: boolean;
  reject?: boolean;
}

export const routeOf = (url: string): Route | "other" =>
  /\/v1\/trader\/state\//.test(url) ? "trader" : /\/v1\/view\/exchange\/market\//.test(url) ? "market" : /\/v1\/market\/[^/]+\/mark-price$/.test(url) ? "mark" : "other";

/** An in-memory fetch: never touches a socket. Records every call; answers
 *  per route. A stalled body records whether it was cancelled. */
export function fakeHttp(answers: Partial<Record<Route, Answer | (() => Answer)>>) {
  const calls: FakeCall[] = [];
  const stalls: { route: Route; cancelled: boolean }[] = [];
  const t0 = Date.now();
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const route = routeOf(url);
    calls.push({ route, url, init: init ?? {}, at: Date.now() - t0 });
    if (route === "other") throw new TypeError("unexpected URL");
    const spec = answers[route];
    const a: Answer = typeof spec === "function" ? spec() : (spec ?? { status: 404, text: "{}" });
    if (a.hang) return new Promise<Response>(() => {});
    if (a.delayMs) await new Promise((r) => setTimeout(r, a.delayMs));
    if (a.reject) throw new TypeError("network down");
    if (a.stallBody) {
      const seen = { route, cancelled: false };
      stalls.push(seen);
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode("{"));
        },
        pull() {
          return new Promise<void>(() => {});
        },
        cancel() {
          seen.cancelled = true;
        },
      });
      return new Response(body, { status: 200 });
    }
    const text = a.text ?? JSON.stringify(a.body);
    return new Response(text, { status: a.status ?? 200 });
  }) as typeof fetch;
  return { fetchImpl, calls, stalls, count: (r?: Route) => calls.filter((c) => r === undefined || c.route === r).length };
}

/** A global fetch that must never be used: counts and refuses. */
export function denyGlobalFetch() {
  const original = globalThis.fetch;
  const state = { calls: 0 };
  globalThis.fetch = (async () => {
    state.calls += 1;
    throw new Error("global fetch is denied in this test");
  }) as typeof fetch;
  return { state, restore: () => void (globalThis.fetch = original) };
}
