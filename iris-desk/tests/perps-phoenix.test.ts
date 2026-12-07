// Phoenix wire parser and fixed-origin reader (offline slice). Every body in
// this file is a hand-labelled SYNTHETIC fixture shaped from the captured
// OpenAPI schemas (TraderStateSnapshotResponse, ExchangeMarketConfig,
// MarkPriceResponse). None is a live capture, nothing here calls
// perp-api.phoenix.trade, and the configured symbol is a fixture pin only.

import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import {
  classifyPhoenix,
  I64_MAX,
  I64_MIN,
  lotsToBaseUnits,
  MAX_ORDERS_PER_GROUP,
  MAX_POSITIONS_PER_SUBACCOUNT,
  MAX_ROWS,
  MAX_SUBACCOUNTS,
  parsePhoenixMark,
  parsePhoenixMarket,
  parseSignedLots,
  parseTraderState,
  PHOENIX_MAX_BYTES,
  PHOENIX_ORIGIN,
  PHOENIX_TIMEOUT_MS,
  phoenixReader,
  MAX_JSON_DEPTH,
  scanPhoenixJson,
} from "../src/perps-phoenix.ts";
import type { PhoenixSubaccount as PhoenixSubaccountView } from "../src/perps-phoenix.ts";
import { SeekerError } from "../src/seeker.ts";

const isCode = (status: number, code: string) => (e: unknown) => e instanceof SeekerError && e.status === status && e.code === code;
const BAD = isCode(502, "PHOENIX_BAD_RESPONSE");
const BAD_REQUEST = isCode(400, "PHOENIX_BAD_REQUEST");

// ---------------------------------------------------------------- SYNTHETIC builders
// Hand-written from the OpenAPI component schemas. Identifiers are obviously
// fake base58 strings; numbers are arbitrary. Not captured from Phoenix.

type J = Record<string, any>;
const clone = <T>(v: T): T => structuredClone(v);
const WALLET = "SynthetcWa11et111111111111111111111111111111";
const OTHER = "SynthetcXther1111111111111111111111111111111";
const SOL = "SOL-PERP"; // fixture pin only; the live symbol is unknown

const capabilities = () => {
  const yes = { immediate: true };
  return {
    flags: 63,
    state: "active",
    capabilities: { placeLimitOrder: yes, placeMarketOrder: yes, riskIncreasingTrade: yes, riskReducingTrade: yes, depositCollateral: yes, withdrawCollateral: yes },
  };
};

const posMargin = (over: J = {}) => ({
  positionValue: "1423.15",
  positionInitialMargin: "142.31",
  initialMargin: "142.31",
  maintenanceMargin: "71.15",
  backstopMargin: "35.57",
  limitOrderMargin: "0",
  liquidationPrice: "118.42",
  ...over,
});

const margin = (positions: J = {}, over: J = {}) => ({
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

const pos = (symbol: string, lots: string, over: J = {}) => ({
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
const tp = (id = "1") => ({ takeProfitId: id, trigger: trigger(), status: "active" });
const sl = (id = "2") => ({ stopLossId: id, trigger: trigger(), status: "active" });
const condTrigger = () => ({ ...trigger(), maxSizeLots: "100", fillableSizeLots: "100", filledSizeLots: "0", usePercent: false, percent: 0 });
const ctp = (id = "3") => ({ conditionalTakeProfitId: id, trigger: condTrigger(), status: "active" });
const csl = (id = "4") => ({ conditionalStopLossId: id, trigger: { ...condTrigger(), attachedOrderSequenceNumber: null }, status: "active" });
const order = (seq = "11", over: J = {}) => ({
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
const spot = (symbol = "SOL", balance = "0", assetIndex = 1) => ({ assetIndex, symbol, balance, decimals: 9, maxBalance: "1000000000000" });

const sub = (subaccountIndex: number, over: J = {}) => ({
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

/** One isolated long of 1.000 SOL-PERP lot units (lots 1000 at decimals 3). */
const isolatedLong = () =>
  sub(1, {
    positions: [pos(SOL, "1000")],
    margin: margin({ [SOL]: posMargin() }),
  });

const state = (subaccounts: J[] = [sub(0), isolatedLong()], over: J = {}) => ({
  authority: WALLET,
  traderPdaIndex: 0,
  slot: 312_000_123,
  slotIndex: 4,
  snapshot: { version: 1, capabilities: capabilities(), makerFeeOverrideMultiplier: 1.0, takerFeeOverrideMultiplier: 1.0, subaccounts },
  ...over,
});

const mut = (f: (b: J) => void, base: J = state()) => {
  const b = clone(base);
  f(b);
  return b;
};
const subs = (b: J) => b.snapshot.subaccounts as J[];

// ---------------------------------------------------------------- slice 1: lots

test("signed lots: strict decimal integer inside i64, never via Number", () => {
  assert.equal(parseSignedLots("0"), 0n);
  assert.equal(parseSignedLots("12345"), 12345n);
  assert.equal(parseSignedLots("-12345"), -12345n);
  assert.equal(parseSignedLots("9223372036854775807"), I64_MAX);
  assert.equal(parseSignedLots("-9223372036854775808"), I64_MIN);
  for (const v of ["9223372036854775808", "-9223372036854775809", "99999999999999999999", "-0", "+1", "01", "1.0", "1e3", " 1", "1 ", "", "-", "0x10", "１"]) {
    assert.throws(() => parseSignedLots(v), BAD, JSON.stringify(v));
  }
  for (const v of [1, 1n, null, undefined, {}, [], true]) assert.throws(() => parseSignedLots(v), BAD);
});

test("lots → absolute base units: exact shift for positive, zero and negative exponents", () => {
  assert.equal(lotsToBaseUnits(12345n, 3), "12.345");
  assert.equal(lotsToBaseUnits(-12345n, 3), "12.345"); // absolute: the sign is the side
  assert.equal(lotsToBaseUnits(12345n, 0), "12345");
  assert.equal(lotsToBaseUnits(12345n, -2), "1234500");
  assert.equal(lotsToBaseUnits(-7n, -2), "700");
  assert.equal(lotsToBaseUnits(5n, 9), "0.000000005");
  assert.equal(lotsToBaseUnits(1500n, 3), "1.5"); // trailing zeros trimmed, value exact
  assert.equal(lotsToBaseUnits(1000n, 3), "1");
  assert.equal(lotsToBaseUnits(0n, 9), "0");
  assert.equal(lotsToBaseUnits(0n, -128), "0");
  // Precision that a double would lose survives.
  assert.equal(lotsToBaseUnits(123456789012345678n, 9), "123456789.012345678");
  assert.equal(lotsToBaseUnits(I64_MAX, 9), "9223372036.854775807");
  assert.equal(lotsToBaseUnits(I64_MIN, 9), "9223372036.854775808");
});

test("lots → base units: output outside the 15-integer / 30-fraction product bound is null", () => {
  assert.equal(lotsToBaseUnits(I64_MAX, 0), null); // 19 integer digits
  assert.equal(lotsToBaseUnits(999999999999999n, 0), "999999999999999"); // 15: in bound
  assert.equal(lotsToBaseUnits(1000000000000000n, 0), null); // 16
  assert.equal(lotsToBaseUnits(1n, -15), null); // 1 followed by 15 zeros
  assert.equal(lotsToBaseUnits(1n, -14), "100000000000000");
  assert.equal(lotsToBaseUnits(1n, 30), "0.000000000000000000000000000001");
  assert.equal(lotsToBaseUnits(1n, 31), null);
  assert.equal(lotsToBaseUnits(10n, 31), "0.000000000000000000000000000001");
  assert.equal(lotsToBaseUnits(1n, 127), null);
  assert.equal(lotsToBaseUnits(I64_MIN, -128), null);
});

test("lots → base units: exponent must be a real i8 and lots a bigint inside i64", () => {
  for (const d of [128, -129, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "3" as unknown as number]) {
    assert.throws(() => lotsToBaseUnits(1n, d), BAD, String(d));
  }
  assert.throws(() => lotsToBaseUnits(I64_MAX + 1n, 0), BAD);
  assert.throws(() => lotsToBaseUnits(I64_MIN - 1n, 0), BAD);
  assert.throws(() => lotsToBaseUnits(5 as unknown as bigint, 0), BAD);
  assert.equal(lotsToBaseUnits(1n, 127 - 97), "0.000000000000000000000000000001");
  assert.equal(lotsToBaseUnits(0n, 127), "0");
});

// ---------------------------------------------------------------- slice 2: trader state

test("trader state: a well-formed synthetic body parses with slot provenance and no freshness claim", () => {
  const a = parseTraderState(state(), WALLET);
  assert.equal(a.authority, WALLET);
  assert.equal(a.traderPdaIndex, 0);
  assert.equal(a.slot, 312_000_123);
  assert.equal(a.slotIndex, 4);
  assert.equal(a.snapshotVersion, 1);
  assert.equal(a.sourceAt, null);
  assert.equal(a.state, "positions");
  assert.deepEqual(a.incomplete, []);
  assert.deepEqual(a.subaccounts.map((s) => [s.subaccountIndex, s.kind]), [[0, "cross"], [1, "isolated"]]);
  const [p] = a.subaccounts[1].positions;
  assert.deepEqual(p, {
    subaccountIndex: 1,
    symbol: SOL,
    basePositionLots: "1000",
    side: "long",
    entryPriceUsd: "142.315",
    positionValueUsd: "1423.15",
    sizeUsd: "1423.15",
    liquidationPriceUsd: "118.42",
    liquidation: "reported",
    marginEntry: true,
    triggerCount: 0,
  });
  const m = a.subaccounts[1].margin;
  assert.deepEqual(m, { status: "ok", errorCode: null, subaccountUnrealizedPnlUsd: "-12.75" });
  assert.equal(a.subaccounts[1].collateralUsd, "250.5");
  assert.equal(a.subaccounts[1].sequence, 42);
});

test("trader state: an empty subaccount list is no_account, never empty; a malformed list is an error", () => {
  const a = parseTraderState(state([]), WALLET);
  assert.equal(a.state, "no_account");
  assert.deepEqual(a.subaccounts, []);
  for (const v of [null, undefined, {}, "[]", 0]) {
    assert.throws(() => parseTraderState(mut((b) => (b.snapshot.subaccounts = v)), WALLET), BAD, String(v));
  }
  assert.throws(() => parseTraderState(mut((b) => delete b.snapshot.subaccounts), WALLET), BAD);
  // A proven-empty account (every array present, no positions) is "empty".
  assert.equal(parseTraderState(state([sub(0)]), WALLET).state, "empty");
});

test("trader state: authority must be the wallet asked about; the wallet itself is validated locally", () => {
  assert.throws(() => parseTraderState(state([], { authority: OTHER }), WALLET), BAD);
  assert.throws(() => parseTraderState(mut((b) => delete b.authority), WALLET), BAD);
  for (const w of ["", "not-base58-0OIl", 42, null, `${WALLET}1`]) {
    assert.throws(() => parseTraderState(state(), w as string), BAD_REQUEST, String(w));
  }
});

test("trader state: slot, slotIndex, traderPdaIndex and version are strict REST numbers", () => {
  const cases: [string, (b: J) => void][] = [
    ["slot as WS string", (b) => (b.slot = "312000123")],
    ["slot negative", (b) => (b.slot = -1)],
    ["slot fractional", (b) => (b.slot = 1.5)],
    ["slot unsafe", (b) => (b.slot = 2 ** 53)],
    ["slot missing", (b) => delete b.slot],
    ["slotIndex string", (b) => (b.slotIndex = "4")],
    ["slotIndex over u32", (b) => (b.slotIndex = 2 ** 32)],
    ["slotIndex missing", (b) => delete b.slotIndex],
    ["pda index 1", (b) => (b.traderPdaIndex = 1)],
    ["pda index string", (b) => (b.traderPdaIndex = "0")],
    ["pda index missing", (b) => delete b.traderPdaIndex],
    ["version 2", (b) => (b.snapshot.version = 2)],
    ["version 0", (b) => (b.snapshot.version = 0)],
    ["version string", (b) => (b.snapshot.version = "1")],
    ["version missing", (b) => delete b.snapshot.version],
    ["snapshot null", (b) => (b.snapshot = null)],
    ["capabilities missing", (b) => delete b.snapshot.capabilities],
    ["capabilities state unknown", (b) => (b.snapshot.capabilities.state = "warm")],
    ["fee multiplier string", (b) => (b.snapshot.makerFeeOverrideMultiplier = "1.0")],
    ["sequence string", (b) => (subs(b)[1].sequence = "42")],
    ["sequence unsafe", (b) => (subs(b)[1].sequence = 2 ** 53 + 2)],
    ["sequence negative", (b) => (subs(b)[1].sequence = -1)],
    ["subaccountIndex over u8", (b) => (subs(b)[1].subaccountIndex = 256)],
    ["subaccountIndex string", (b) => (subs(b)[1].subaccountIndex = "1")],
    ["duplicate subaccount", (b) => (subs(b)[1].subaccountIndex = 0)],
  ];
  for (const [name, f] of cases) assert.throws(() => parseTraderState(mut(f), WALLET), BAD, name);
  assert.throws(() => parseTraderState(null, WALLET), BAD);
  assert.throws(() => parseTraderState([], WALLET), BAD);
  assert.throws(() => parseTraderState("{}", WALLET), BAD);
  // The largest safe slot is fine.
  assert.equal(parseTraderState(state([], { slot: Number.MAX_SAFE_INTEGER, slotIndex: 2 ** 32 - 1 }), WALLET).slot, Number.MAX_SAFE_INTEGER);
});

test("trader state: truncated, mistyped or duplicated rows fail the whole body", () => {
  const cases: [string, (b: J) => void][] = [
    ["collateral number", (b) => (subs(b)[1].collateral = 250.5)],
    ["collateral garbage", (b) => (subs(b)[1].collateral = "1,000")],
    ["collateral missing", (b) => delete subs(b)[1].collateral],
    ["position lots number", (b) => (subs(b)[1].positions[0].basePositionLots = 1000)],
    ["position lots over i64", (b) => (subs(b)[1].positions[0].basePositionLots = "9223372036854775808")],
    ["position lots decimal", (b) => (subs(b)[1].positions[0].basePositionLots = "10.5")],
    ["position missing entry", (b) => delete subs(b)[1].positions[0].entryPriceUsd],
    ["position missing symbol", (b) => delete subs(b)[1].positions[0].symbol],
    ["position bad symbol", (b) => (subs(b)[1].positions[0].symbol = "SOL/PERP")],
    ["position missing seq", (b) => delete subs(b)[1].positions[0].positionSequenceNumber],
    ["position null row", (b) => (subs(b)[1].positions[0] = null)],
    ["positions null", (b) => (subs(b)[1].positions = null)],
    ["positions object", (b) => (subs(b)[1].positions = {})],
    ["duplicate position symbol", (b) => subs(b)[1].positions.push(pos(SOL, "5"))],
    ["order truncated", (b) => (subs(b)[1].orders = [{ symbol: SOL, orders: [{ orderSequenceNumber: "1" }] }])],
    ["order side unknown", (b) => (subs(b)[1].orders = [{ symbol: SOL, orders: [order("1", { side: "buy" })] }])],
    ["order group duplicate", (b) => (subs(b)[1].orders = [{ symbol: SOL, orders: [] }, { symbol: SOL, orders: [] }])],
    ["order seq duplicate", (b) => (subs(b)[1].orders = [{ symbol: SOL, orders: [order("1"), order("1")] }])],
    ["trigger group without TP list", (b) => (subs(b)[1].triggers = [{ symbol: SOL, stopLossTriggers: [] , conditionalTakeProfitTriggers: [], conditionalStopLossTriggers: [] }].map((g) => ({ ...g, takeProfitTriggers: null })))],
    ["trigger kind unknown", (b) => (subs(b)[1].triggers = [{ symbol: SOL, takeProfitTriggers: [{ ...tp(), trigger: { ...trigger(), kind: "market" } }], stopLossTriggers: [], conditionalTakeProfitTriggers: [], conditionalStopLossTriggers: [] }])],
    ["trigger id duplicate", (b) => (subs(b)[1].triggers = [{ symbol: SOL, takeProfitTriggers: [tp("1"), tp("1")], stopLossTriggers: [], conditionalTakeProfitTriggers: [], conditionalStopLossTriggers: [] }])],
    ["conditional trigger truncated", (b) => (subs(b)[1].positions[0].conditionalStopLossTriggers = [{ conditionalStopLossId: "9", trigger: trigger(), status: "active" }])],
    ["spot balance decimal", (b) => (subs(b)[1].spotCollaterals = [spot("SOL", "1.5")])],
    ["spot balance negative", (b) => (subs(b)[1].spotCollaterals = [spot("SOL", "-1")])],
    ["spot duplicate", (b) => subs(b)[1].spotCollaterals.push(spot("SOL", "0", 2))],
    ["spot duplicate index", (b) => subs(b)[1].spotCollaterals.push(spot("CBBTC", "0", 1))],
    ["spline truncated", (b) => (subs(b)[1].splines = [{ symbol: SOL }])],
    ["escrow action unknown", (b) => (subs(b)[1].escrowRequests = [{ sequenceNumber: "1", senderAuthority: OTHER, senderPdaIndex: 0, senderSubaccountIndex: 0, initialSlot: "5", actions: [{ kind: "teleport" }] }])],
    ["margin truncated", (b) => delete subs(b)[1].margin.unrealizedPnl],
    ["margin riskTier unknown", (b) => (subs(b)[1].margin.riskTier = "fine")],
    ["margin positions array", (b) => (subs(b)[1].margin.positions = [])],
    ["margin position truncated", (b) => delete subs(b)[1].margin.positions[SOL].liquidationPrice],
    ["margin position number", (b) => (subs(b)[1].margin.positions[SOL].positionValue = 1423.15)],
    ["margin and error together", (b) => (subs(b)[1].marginError = "margin_unavailable")],
    ["margin error not a code", (b) => ((subs(b)[1].margin = null), (subs(b)[1].marginError = 7))],
    ["liquidation undocumented negative", (b) => (subs(b)[1].margin.positions[SOL].liquidationPrice = "-2")],
  ];
  for (const [name, f] of cases) assert.throws(() => parseTraderState(mut(f), WALLET), BAD, name);
});

test("trader state: int64 extrema and negative lots are exact; zero lots has no side", () => {
  const body = state([
    sub(0),
    sub(1, { positions: [pos(SOL, "9223372036854775807")], margin: margin({}) }),
    sub(2, { positions: [pos(SOL, "-9223372036854775808")], margin: margin({}) }),
    sub(3, { positions: [pos(SOL, "0")], margin: margin({}) }),
  ]);
  const a = parseTraderState(body, WALLET);
  const rows = a.subaccounts.flatMap((s) => s.positions);
  assert.deepEqual(rows.map((r) => [r.basePositionLots, r.side]), [["9223372036854775807", "long"], ["-9223372036854775808", "short"], ["0", null]]);
});

test("trader state: margin absent, null or errored is unknown, never zero; aggregate PnL stays on the subaccount", () => {
  const errored = parseTraderState(mut((b) => ((subs(b)[1].margin = null), (subs(b)[1].marginError = "margin_unavailable"))), WALLET);
  assert.deepEqual(errored.subaccounts[1].margin, { status: "error", errorCode: "margin_unavailable", subaccountUnrealizedPnlUsd: null });
  assert.equal(errored.subaccounts[1].positions[0].positionValueUsd, null);
  assert.equal(errored.subaccounts[1].positions[0].liquidationPriceUsd, null);
  assert.equal(errored.subaccounts[1].positions[0].liquidation, "unknown");
  for (const f of [(b: J) => delete subs(b)[1].margin, (b: J) => (subs(b)[1].margin = null)]) {
    const a = parseTraderState(mut(f), WALLET);
    assert.deepEqual(a.subaccounts[1].margin, { status: "absent", errorCode: null, subaccountUnrealizedPnlUsd: null });
    assert.equal(a.subaccounts[1].positions[0].positionValueUsd, null);
  }
  // A position with no per-market margin entry has no venue size or liquidation.
  const noEntry = parseTraderState(mut((b) => (subs(b)[1].margin.positions = {})), WALLET);
  assert.equal(noEntry.subaccounts[1].positions[0].positionValueUsd, null);
  assert.equal(noEntry.subaccounts[1].positions[0].liquidation, "unknown");
  // The row type carries no position PnL at all.
  assert.equal("pnlUsd" in noEntry.subaccounts[1].positions[0], false);
});

test("trader state: -1 liquidation is the documented no-boundary sentinel; venue strings are not re-signed", () => {
  const a = parseTraderState(mut((b) => (subs(b)[1].margin.positions[SOL].liquidationPrice = "-1")), WALLET);
  assert.equal(a.subaccounts[1].positions[0].liquidationPriceUsd, null);
  assert.equal(a.subaccounts[1].positions[0].liquidation, "no_boundary");
  // positionValue is the SIGNED venue value (L-6): carried as sent; a long
  // with a negative value is a sign mismatch, not a size.
  const neg = parseTraderState(mut((b) => (subs(b)[1].margin.positions[SOL].positionValue = "-1423.15")), WALLET);
  assert.equal(neg.subaccounts[1].positions[0].positionValueUsd, "-1423.15");
  assert.equal(neg.subaccounts[1].positions[0].sizeUsd, null);
  // Over the 15-integer-digit product bound: null, not a rounded number.
  const huge = parseTraderState(mut((b) => (subs(b)[1].margin.positions[SOL].positionValue = "1234567890123456.5")), WALLET);
  assert.equal(huge.subaccounts[1].positions[0].positionValueUsd, null);
  const ok15 = parseTraderState(mut((b) => (subs(b)[1].collateral = "123456789012345.123456789012345678901234567890")), WALLET);
  assert.equal(ok15.subaccounts[1].collateralUsd, "123456789012345.123456789012345678901234567890");
  const over15 = parseTraderState(mut((b) => (subs(b)[1].collateral = "1234567890123456")), WALLET);
  assert.equal(over15.subaccounts[1].collateralUsd, null);
});

test("trader state: exposure rows are counted from every source, including legacy and conditional triggers", () => {
  const b = state([
    sub(0, { spotCollaterals: [spot("SOL", "1500000000"), spot("CBBTC", "0", 2)] }),
    sub(1, {
      positions: [pos(SOL, "1000", { takeProfitTriggers: [tp()], conditionalStopLossTriggers: [csl()] })],
      orders: [{ symbol: SOL, orders: [order("1"), order("2")] }, { symbol: "BTC-PERP", orders: [] }],
      triggers: [{ symbol: SOL, takeProfitTriggers: [], stopLossTriggers: [sl()], conditionalTakeProfitTriggers: [ctp()], conditionalStopLossTriggers: [] }],
      splines: [{ symbol: SOL, midPriceTicks: "140000", bidFilledAmountLots: "0", askFilledAmountLots: "0", bidRegions: [], askRegions: [] }],
      escrowRequests: [{ sequenceNumber: "1", senderAuthority: OTHER, senderPdaIndex: 0, senderSubaccountIndex: 0, initialSlot: "5", expirationSlot: null, actions: [{ kind: "cash", amount: "1000000" }] }],
      margin: margin({ [SOL]: posMargin() }),
    }),
  ]);
  const a = parseTraderState(b, WALLET);
  assert.deepEqual(a.subaccounts[0].nonZeroSpot, ["SOL"]);
  const s1 = a.subaccounts[1];
  assert.equal(s1.orderCount, 2);
  assert.equal(s1.triggerCount, 2); // canonical groups
  assert.equal(s1.positions[0].triggerCount, 2); // legacy + conditional on the row
  assert.equal(s1.splineCount, 1);
  assert.equal(s1.escrowRequestCount, 1);
});

test("trader state: an absent risk array is incomplete context, never proven empty", () => {
  for (const key of ["positions", "orders", "triggers", "splines", "spotCollaterals", "escrowRequests"]) {
    const a = parseTraderState(mut((b) => delete subs(b)[0][key]), WALLET);
    assert.deepEqual(a.incomplete, [`subaccount:0.${key}`], key);
  }
  for (const key of ["takeProfitTriggers", "stopLossTriggers", "conditionalTakeProfitTriggers", "conditionalStopLossTriggers"]) {
    const a = parseTraderState(mut((b) => delete subs(b)[1].positions[0][key]), WALLET);
    assert.deepEqual(a.incomplete, [`subaccount:1.positions.${SOL}.${key}`], key);
  }
  const g = { symbol: SOL, takeProfitTriggers: [], stopLossTriggers: [] };
  const a = parseTraderState(mut((b) => (subs(b)[1].triggers = [g])), WALLET);
  assert.deepEqual(a.incomplete, [`subaccount:1.triggers.${SOL}.conditionalTakeProfitTriggers`, `subaccount:1.triggers.${SOL}.conditionalStopLossTriggers`]);
  // With no position visible and positions not shown, the account is not empty.
  const unknown = parseTraderState(state([sub(0, { positions: undefined })].map((s) => (delete (s as J).positions, s))), WALLET);
  assert.equal(unknown.state, "incomplete_context");
});

test("trader state: caps are enforced per level and globally; exhaustion is an error, not truncation", () => {
  const many = (n: number, f: (i: number) => J) => Array.from({ length: n }, (_, i) => f(i));
  assert.equal(parseTraderState(state(many(MAX_SUBACCOUNTS, (i) => sub(i))), WALLET).subaccounts.length, MAX_SUBACCOUNTS);
  assert.throws(() => parseTraderState(state(many(MAX_SUBACCOUNTS + 1, (i) => sub(i))), WALLET), BAD);
  const posSub = (n: number) => sub(1, { positions: many(n, (i) => pos(`M${i}`, "1")), margin: margin({}) });
  assert.equal(parseTraderState(state([posSub(MAX_POSITIONS_PER_SUBACCOUNT)]), WALLET).subaccounts[0].positions.length, MAX_POSITIONS_PER_SUBACCOUNT);
  assert.throws(() => parseTraderState(state([posSub(MAX_POSITIONS_PER_SUBACCOUNT + 1)]), WALLET), BAD);
  const orderSub = (n: number) => sub(1, { orders: [{ symbol: SOL, orders: many(n, (i) => order(String(i + 1))) }] });
  assert.equal(parseTraderState(state([orderSub(MAX_ORDERS_PER_GROUP)]), WALLET).subaccounts[0].orderCount, MAX_ORDERS_PER_GROUP);
  assert.throws(() => parseTraderState(state([orderSub(MAX_ORDERS_PER_GROUP + 1)]), WALLET), BAD);
  // Global: every level within its own cap, the sum over the row budget.
  const perSub = Math.ceil((MAX_ROWS + 1) / MAX_SUBACCOUNTS);
  assert.ok(perSub <= MAX_POSITIONS_PER_SUBACCOUNT);
  const wide = state(many(MAX_SUBACCOUNTS, (i) => sub(i, { spotCollaterals: [], positions: many(perSub, (k) => pos(`M${k}`, "1")), margin: null })));
  assert.throws(() => parseTraderState(wide, WALLET), BAD);
});

// ---------------------------------------------------------------- slice 3: market + mark

const market = (over: J = {}) => ({
  symbol: SOL,
  assetId: 1,
  marketStatus: "active",
  marketPubkey: "SynthetcMarket11111111111111111111111111111",
  splinePubkey: "SynthetcSp1ine11111111111111111111111111111",
  tickSize: 1,
  baseLotsDecimals: 3,
  takerFee: 0.05,
  makerFee: 0.01,
  leverageTiers: [{ maxLeverage: 20, maxSizeBaseLots: 1_000_000, limitOrderRiskFactor: 60 }],
  riskFactors: { maintenance: 50, backstop: 30, highRisk: 80, upnl: 10, upnlForWithdrawals: 20, cancelOrder: 40 },
  fundingIntervalSeconds: 3600,
  fundingPeriodSeconds: 86400,
  maxFundingRatePerInterval: 1000,
  openInterestCapBaseLots: "100000000",
  maxLiquidationSizeBaseLots: "1000000",
  isolatedOnly: false,
  ...over,
});

test("market: symbol must match, decimals are a real i8 (negative allowed), status is the documented enum", () => {
  assert.deepEqual(parsePhoenixMarket(market(), SOL), { symbol: SOL, baseLotsDecimals: 3, marketStatus: "active", isolatedOnly: false });
  for (const d of [-128, -2, 0, 9, 127]) assert.equal(parsePhoenixMarket(market({ baseLotsDecimals: d }), SOL).baseLotsDecimals, d);
  for (const st of ["uninitialized", "postOnly", "paused", "closed", "tombstoned"]) assert.equal(parsePhoenixMarket(market({ marketStatus: st }), SOL).marketStatus, st);
  const cases: [string, J][] = [
    ["decimals 128", market({ baseLotsDecimals: 128 })],
    ["decimals -129", market({ baseLotsDecimals: -129 })],
    ["decimals fractional", market({ baseLotsDecimals: 1.5 })],
    ["decimals string", market({ baseLotsDecimals: "3" })],
    ["decimals missing", (() => { const m: J = market(); delete m.baseLotsDecimals; return m; })()],
    ["status unknown", market({ marketStatus: "halted" })],
    ["isolatedOnly string", market({ isolatedOnly: "false" })],
    ["symbol other", market({ symbol: "BTC-PERP" })],
    ["symbol case", market({ symbol: "sol-perp" })],
    ["pubkey invalid", market({ marketPubkey: "0OIl" })],
    ["tiers not array", market({ leverageTiers: {} })],
    ["risk factors truncated", market({ riskFactors: { maintenance: 50 } })],
    ["oi cap negative", market({ openInterestCapBaseLots: "-1" })],
  ];
  for (const [name, b] of cases) assert.throws(() => parsePhoenixMarket(b, SOL), BAD, name);
  assert.throws(() => parsePhoenixMarket(null, SOL), BAD);
  // The configured symbol is a local input.
  for (const s of ["", "SOL/PERP", 1, null]) assert.throws(() => parsePhoenixMarket(market(), s as string), BAD_REQUEST);
  // The other candidate pin parses the same way when it is the configured one.
  assert.equal(parsePhoenixMarket(market({ symbol: "SOL" }), "SOL").symbol, "SOL");
  assert.throws(() => parsePhoenixMarket(market({ symbol: "SOL" }), SOL), BAD);
});

const mark = (markPrice: unknown, over: J = {}) => ({ symbol: SOL, slot: 312_000_130, slotIndex: 2, markPrice, ...over });

test("mark: a JSON double is carried as a labelled String form with slot provenance and no time", () => {
  assert.deepEqual(parsePhoenixMark(mark({ price: 142.315, slot: 312_000_129 }), SOL), {
    symbol: SOL,
    status: "ok",
    priceUsd: "142.315",
    priceEncoding: "json_number",
    priceSlot: 312_000_129,
    responseSlot: 312_000_130,
    responseSlotIndex: 2,
    observedAt: null,
  });
  // Non-unit and binary-inexact prices keep the double's own String form.
  assert.equal(parsePhoenixMark(mark({ price: 0.000123, slot: 1 }), SOL).priceUsd, "0.000123");
  assert.equal(parsePhoenixMark(mark({ price: 0.1 + 0.2, slot: 1 }), SOL).priceUsd, "0.30000000000000004");
  assert.equal(parsePhoenixMark(mark({ price: 98765.4321, slot: 1 }), SOL).priceUsd, "98765.4321");
  // A slot ahead of the response slot is carried, not gated or corrected.
  assert.equal(parsePhoenixMark(mark({ price: 1, slot: 999_999_999 }), SOL).priceSlot, 999_999_999);
});

test("mark: null or absent markPrice is no mark; out-of-grammar doubles are out of range, not reformatted", () => {
  for (const b of [mark(null), (() => { const m: J = mark(null); delete m.markPrice; return m; })()]) {
    const m = parsePhoenixMark(b, SOL);
    assert.equal(m.status, "no_mark");
    assert.equal(m.priceUsd, null);
    assert.equal(m.priceSlot, null);
    assert.equal(m.observedAt, null);
    assert.equal(m.responseSlot, 312_000_130);
  }
  for (const price of [1e-7, 5e-324, 1e21, 1e16, 1234567890123456]) {
    const m = parsePhoenixMark(mark({ price, slot: 1 }), SOL);
    assert.equal(m.status, "out_of_range", String(price));
    assert.equal(m.priceUsd, null);
    assert.equal(m.priceSlot, 1);
  }
  assert.equal(parsePhoenixMark(mark({ price: 123456789012345, slot: 1 }), SOL).priceUsd, "123456789012345");
});

test("mark: wrong types, non-positive prices and bad slots are bad responses", () => {
  const cases: [string, J][] = [
    ["zero", mark({ price: 0, slot: 1 })],
    ["negative", mark({ price: -1, slot: 1 })],
    ["string price", mark({ price: "142.3", slot: 1 })],
    ["NaN", mark({ price: Number.NaN, slot: 1 })],
    ["Infinity", mark({ price: Number.POSITIVE_INFINITY, slot: 1 })],
    ["price missing", mark({ slot: 1 })],
    ["price slot missing", mark({ price: 1 })],
    ["price slot string", mark({ price: 1, slot: "1" })],
    ["price slot unsafe", mark({ price: 1, slot: 2 ** 53 })],
    ["markPrice array", mark([1])],
    ["markPrice number", mark(142.3)],
    ["response slot string", mark(null, { slot: "312000130" })],
    ["response slot negative", mark(null, { slot: -1 })],
    ["slotIndex over u32", mark(null, { slotIndex: 2 ** 32 })],
    ["slotIndex missing", (() => { const m: J = mark(null); delete m.slotIndex; return m; })()],
    ["symbol other", mark(null, { symbol: "SOL" })],
    ["symbol missing", (() => { const m: J = mark(null); delete m.symbol; return m; })()],
  ];
  for (const [name, b] of cases) assert.throws(() => parsePhoenixMark(b, SOL), BAD, name);
  assert.throws(() => parsePhoenixMark("142.3", SOL), BAD);
  assert.throws(() => parsePhoenixMark(mark(null), "bad symbol"), BAD_REQUEST);
});

// ---------------------------------------------------------------- slice 4: classification

const MKT = parsePhoenixMarket(market(), SOL);
const view = (b: J, m: typeof MKT | null = MKT) => classifyPhoenix(parseTraderState(b, WALLET), m, SOL);

test("classify: the one supported shape — a lone isolated SOL position, nothing else open", () => {
  const v = view(state());
  assert.equal(v.state, "positions");
  assert.equal(v.sourceAt, null);
  assert.equal(v.liveScenarioEnabled, false);
  assert.deepEqual(v.account, { authority: WALLET, traderPdaIndex: 0, asOfSlot: 312_000_123, asOfSlotIndex: 4, snapshotVersion: 1, wireProfile: "openapi-v1" });
  assert.equal(v.hasOpenOrders, false);
  assert.deepEqual(v.positions, [
    {
      id: `1:${SOL}`,
      subaccountIndex: 1,
      marginMode: "isolated",
      symbol: SOL,
      side: "long",
      sizeLots: "1000",
      sizeSol: "1",
      entryPriceUsd: "142.315",
      sizeUsd: "1423.15",
      collateralUsd: "250.5",
      liquidationPriceUsd: "118.42",
      liquidation: "reported",
      pnlUsd: null,
      leverage: null,
      subaccountUnrealizedPnlUsd: "-12.75",
      supported: true,
      unsupportedReason: null,
      unsupportedReasons: [],
    },
  ]);
});

test("classify: sizeSol is the exact lot shift for decimals -2, 0 and 9; negative lots are short", () => {
  const cases: [number, string, string][] = [
    [-2, "-37", "3700"],
    [0, "-37", "37"],
    [9, "-37", "0.000000037"],
    [9, "-9223372036854775808", "9223372036.854775808"],
  ];
  for (const [d, lots, size] of cases) {
    const b = state([sub(0), sub(1, { positions: [pos(SOL, lots)], margin: margin({ [SOL]: posMargin({ positionValue: "-1423.15" }) }) })]);
    const [p] = view(b, { ...MKT, baseLotsDecimals: d }).positions;
    assert.equal(p.side, "short");
    assert.equal(p.sizeSol, size, `${d} ${lots}`);
    assert.equal(p.sizeLots, lots);
    assert.equal(p.supported, true);
  }
});

test("classify: every other shape is shown with its reasons", () => {
  const iso = (over: J = {}, p: J = {}) => sub(1, { positions: [pos(SOL, "1000", p)], margin: margin({ [SOL]: posMargin() }), ...over });
  const cases: [string, J, string, (typeof MKT | null)?][] = [
    ["cross", state([sub(0, { positions: [pos(SOL, "1000")], margin: margin({ [SOL]: posMargin() }) })]), "cross_margin"],
    ["spot elsewhere", state([sub(0, { spotCollaterals: [spot("SOL", "1")] }), iso()]), "spot_collateral"],
    ["spot here", state([sub(0), iso({ spotCollaterals: [spot("SOL", "0"), spot("CBBTC", "5", 2)] })]), "spot_collateral"],
    ["orders", state([sub(0), iso({ orders: [{ symbol: SOL, orders: [order()] }] })]), "open_orders"],
    ["orders in cross", state([sub(0, { orders: [{ symbol: "BTC-PERP", orders: [order()] }] }), iso()]), "open_orders"],
    ["legacy TP", state([sub(0), iso({}, { takeProfitTriggers: [tp()] })]), "triggers"],
    ["legacy SL", state([sub(0), iso({}, { stopLossTriggers: [sl()] })]), "triggers"],
    ["conditional on row", state([sub(0), iso({}, { conditionalTakeProfitTriggers: [ctp()] })]), "triggers"],
    ["canonical", state([sub(0), iso({ triggers: [{ symbol: SOL, takeProfitTriggers: [], stopLossTriggers: [], conditionalTakeProfitTriggers: [], conditionalStopLossTriggers: [csl()] }] })]), "triggers"],
    ["spline", state([sub(0), iso({ splines: [{ symbol: SOL, midPriceTicks: "1", bidFilledAmountLots: "0", askFilledAmountLots: "0" }] })]), "splines"],
    ["escrow", state([sub(0), iso({ escrowRequests: [{ sequenceNumber: "1", senderAuthority: OTHER, senderPdaIndex: 0, senderSubaccountIndex: 0, initialSlot: "5", actions: [{ kind: "noop" }] }] })]), "escrow"],
    ["margin error", state([sub(0), iso({ margin: null, marginError: "margin_unavailable" })]), "margin_unavailable"],
    ["margin absent", state([sub(0), iso({ margin: null })]), "margin_unavailable"],
    ["zero lots", state([sub(0), sub(1, { positions: [pos(SOL, "0")], margin: margin({}) })]), "missing_size"],
    ["size over bound", state([sub(0), iso({}, { basePositionLots: "9223372036854775807" })]), "missing_size"],
    ["other market", state([sub(0), sub(1, { positions: [pos("BTC-PERP", "1000")], margin: margin({}) })]), "unsupported_market"],
    ["market unknown", state(), "market_unknown", null],
    ["market paused", state(), "market_inactive", { ...MKT, marketStatus: "paused" }],
    ["incomplete", mut((b) => delete subs(b)[0].orders), "incomplete_context"],
  ];
  for (const [name, b, reason, m] of cases) {
    const v = view(b, m === undefined ? MKT : m);
    assert.equal(v.positions.length, 1, name);
    const [p] = v.positions;
    assert.equal(p.supported, false, name);
    assert.ok(p.unsupportedReasons.includes(reason as never), `${name}: ${p.unsupportedReasons}`);
    assert.equal(p.unsupportedReason, p.unsupportedReasons[0], name);
    assert.equal(p.pnlUsd, null, name);
  }
  // Size beyond the product bound, or of a non-SOL market, is null rather than invented.
  assert.equal(view(cases[14][1]).positions[0].sizeSol, null);
  assert.equal(view(cases[15][1]).positions[0].sizeSol, null);
  assert.equal(view(state(), null).positions[0].sizeSol, null);
  // An incomplete account keeps the missing paths visible.
  assert.deepEqual(view(cases[18][1]).incomplete, ["subaccount:0.orders"]);
});

test("classify: two non-zero positions are multiple_positions on both; a zero row does not count", () => {
  const two = view(state([sub(0), isolatedLong(), sub(2, { positions: [pos(SOL, "-5")], margin: margin({ [SOL]: posMargin({ positionValue: "-7.1" }) }) })]));
  assert.deepEqual(two.positions.map((p) => [p.id, p.unsupportedReason]), [[`1:${SOL}`, "multiple_positions"], [`2:${SOL}`, "multiple_positions"]]);
  const withZero = view(state([sub(0), isolatedLong(), sub(2, { positions: [pos(SOL, "0")], margin: margin({}) })]));
  assert.deepEqual(withZero.positions.map((p) => [p.id, p.supported, p.unsupportedReason]), [[`1:${SOL}`, true, null], [`2:${SOL}`, false, "missing_size"]]);
});

test("classify: subaccount PnL is never promoted to position PnL; -1 liquidation stays null", () => {
  const v = view(mut((b) => (subs(b)[1].margin.positions[SOL].liquidationPrice = "-1")));
  const [p] = v.positions;
  assert.equal(p.supported, true);
  assert.equal(p.pnlUsd, null);
  assert.equal(p.subaccountUnrealizedPnlUsd, "-12.75");
  assert.equal(p.liquidationPriceUsd, null);
  assert.equal(p.liquidation, "no_boundary");
  assert.equal(p.leverage, null);
});

test("classify: no_account, empty and incomplete_context pass through with no positions", () => {
  assert.deepEqual([view(state([])).state, view(state([sub(0)])).state], ["no_account", "empty"]);
  const inc = view(mut((b) => delete subs(b)[0].positions, state([sub(0)])));
  assert.equal(inc.state, "incomplete_context");
  assert.deepEqual(inc.positions, []);
  assert.equal(inc.liveScenarioEnabled, false);
});

test("classify: the configured symbol is SOL or SOL-PERP and must match the market", () => {
  const a = parseTraderState(state(), WALLET);
  for (const s of ["BTC-PERP", "sol", "", 7]) assert.throws(() => classifyPhoenix(a, MKT, s as string), BAD_REQUEST, String(s));
  assert.throws(() => classifyPhoenix(a, MKT, "SOL"), BAD_REQUEST); // market is SOL-PERP
  const solView = classifyPhoenix(a, null, "SOL");
  assert.equal(solView.positions[0].unsupportedReason, "unsupported_market"); // SOL-PERP row under a SOL pin
});

// ---------------------------------------------------------------- slice 5: reader

const UNAVAILABLE = isCode(503, "PHOENIX_UNAVAILABLE");
type Call = { url: string; init: RequestInit };

/** A fake fetch. It never touches the network; it records what was asked. */
function fake(respond: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return respond(String(input), init ?? {});
  }) as typeof fetch;
  return { calls, fetchImpl };
}
const json = (v: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(v), { status: 200, ...init });
/** A body whose cancel() is observable. */
function stream(chunks: Uint8Array[], opts: { stall?: boolean } = {}) {
  const seen = { cancelled: false, pulled: 0 };
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (seen.pulled < chunks.length) c.enqueue(chunks[seen.pulled++]);
      else if (!opts.stall) c.close();
      else return new Promise<void>(() => {});
    },
    cancel() {
      seen.cancelled = true;
    },
  });
  return { body, seen };
}
const tick = () => new Promise((r) => setImmediate(r));

test("reader: requires an explicitly injected fetch and a configured fixture symbol; there is no global fallback", async () => {
  const original = globalThis.fetch;
  let globalCalls = 0;
  globalThis.fetch = (async () => {
    globalCalls += 1;
    throw new Error("global fetch must never be used");
  }) as typeof fetch;
  try {
    const bad: unknown[] = [undefined, null, {}, { solSymbol: SOL }, { fetchImpl: "fetch", solSymbol: SOL }, { fetchImpl: fake(() => json({})).fetchImpl }, { fetchImpl: fake(() => json({})).fetchImpl, solSymbol: "BTC-PERP" }, { fetchImpl: fake(() => json({})).fetchImpl, solSymbol: "sol" }];
    for (const cfg of bad) assert.throws(() => phoenixReader(cfg as never), BAD_REQUEST, JSON.stringify(cfg));
    assert.equal(globalCalls, 0);
  } finally {
    globalThis.fetch = original;
  }
});

test("reader: exactly three fixed GETs on one origin, no auth, manual redirect, abort signal", async () => {
  assert.equal(PHOENIX_ORIGIN, "https://perp-api.phoenix.trade");
  for (const sym of ["SOL", "SOL-PERP"] as const) {
    const f = fake(() => json({ ok: true }));
    const r = phoenixReader({ fetchImpl: f.fetchImpl, solSymbol: sym });
    assert.deepEqual(Object.keys(r).sort(), ["markPrice", "market", "traderState"]);
    assert.deepEqual(await r.traderState(WALLET), { ok: true });
    assert.deepEqual(await r.market(), { ok: true });
    assert.deepEqual(await r.markPrice(), { ok: true });
    assert.deepEqual(f.calls.map((c) => c.url), [
      `https://perp-api.phoenix.trade/v1/trader/state/${WALLET}?traderPdaIndex=0`,
      `https://perp-api.phoenix.trade/v1/view/exchange/market/${sym}`,
      `https://perp-api.phoenix.trade/v1/market/${sym}/mark-price`,
    ]);
    for (const { init } of f.calls) {
      assert.equal(init.method, "GET");
      assert.equal(init.redirect, "manual");
      assert.ok(init.signal instanceof AbortSignal);
      assert.equal(init.body, undefined);
      assert.deepEqual(Object.entries(init.headers as Record<string, string>), [["accept", "application/json"]]);
    }
  }
});

test("reader: a bad local wallet is a 400 before any fetch", async () => {
  const f = fake(() => json({}));
  const r = phoenixReader({ fetchImpl: f.fetchImpl, solSymbol: SOL });
  for (const w of ["", "../v1/view/exchange/markets", `${WALLET}?traderPdaIndex=1`, "0OIl0OIl0OIl0OIl0OIl0OIl0OIl0OIl", 7, null]) {
    await assert.rejects(r.traderState(w as string), BAD_REQUEST, String(w));
  }
  assert.equal(f.calls.length, 0);
});

test("reader: every non-200 status, redirect included, is unavailable and the body is cancelled", async () => {
  for (const status of [0, 204, 301, 302, 303, 307, 308, 400, 401, 403, 404, 429, 500, 502, 503]) {
    const s = stream([new TextEncoder().encode("{}")]);
    const res = status === 0 ? ({ status: 0, type: "opaqueredirect", headers: new Headers(), body: s.body } as unknown as Response) : new Response(status === 204 ? null : s.body, { status, headers: status >= 300 && status < 400 ? { location: "https://elsewhere.example/" } : {} });
    const f = fake(() => res);
    const r = phoenixReader({ fetchImpl: f.fetchImpl, solSymbol: SOL });
    await assert.rejects(r.markPrice(), UNAVAILABLE, String(status));
    assert.equal(f.calls.length, 1, "no retry, no redirect follow");
    if (status !== 204) assert.equal(s.seen.cancelled, true, `cancelled ${status}`);
  }
});

test("reader: fetch rejection and non-Response values are unavailable", async () => {
  for (const respond of [() => Promise.reject(new TypeError("network")), () => Promise.reject(new DOMException("aborted", "AbortError")), () => null as unknown as Response, () => ({}) as Response]) {
    const r = phoenixReader({ fetchImpl: fake(respond).fetchImpl, solSymbol: SOL });
    await assert.rejects(r.market(), UNAVAILABLE);
  }
  // A fetch that throws synchronously is also contained.
  const r = phoenixReader({ fetchImpl: (() => { throw new Error("sync"); }) as unknown as typeof fetch, solSymbol: SOL });
  await assert.rejects(r.market(), UNAVAILABLE);
});

test("reader: oversize is rejected early from the header and while streaming, never truncated", async () => {
  assert.equal(PHOENIX_MAX_BYTES, 262_144);
  // Declared length over the cap: rejected without reading, body cancelled.
  {
    const s = stream([new TextEncoder().encode("{}")]);
    const r = phoenixReader({ fetchImpl: fake(() => new Response(s.body, { status: 200, headers: { "content-length": String(PHOENIX_MAX_BYTES + 1) } })).fetchImpl, solSymbol: SOL });
    await assert.rejects(r.market(), BAD);
    assert.equal(s.seen.cancelled, true);
    assert.equal(s.seen.pulled <= 1, true);
  }
  // Malformed declared length.
  for (const len of ["abc", "-1", "1e9", "12 34"]) {
    const s = stream([new TextEncoder().encode("{}")]);
    const res = { status: 200, type: "basic", headers: new Headers({ "content-length": len }), body: s.body } as unknown as Response;
    const r = phoenixReader({ fetchImpl: fake(() => res).fetchImpl, solSymbol: SOL });
    await assert.rejects(r.market(), BAD, len);
    assert.equal(s.seen.cancelled, true);
  }
  // No header (or an understated one): the stream itself is capped.
  for (const header of [undefined, "10"]) {
    const chunk = new Uint8Array(65_536).fill(0x20);
    // Still open after the overflowing byte, as a real oversize stream would be.
    const s = stream([chunk, chunk, chunk, chunk, new Uint8Array([0x20])], { stall: true });
    const res = { status: 200, type: "basic", headers: new Headers(header ? { "content-length": header } : {}), body: s.body } as unknown as Response;
    const r = phoenixReader({ fetchImpl: fake(() => res).fetchImpl, solSymbol: SOL });
    await assert.rejects(r.market(), BAD, String(header));
    assert.equal(s.seen.cancelled, true);
  }
  // Exactly at the cap is accepted.
  const pad = PHOENIX_MAX_BYTES - JSON.stringify({ p: "" }).length;
  const exact = JSON.stringify({ p: "x".repeat(pad) });
  assert.equal(new TextEncoder().encode(exact).byteLength, PHOENIX_MAX_BYTES);
  const r = phoenixReader({ fetchImpl: fake(() => new Response(exact, { status: 200 })).fetchImpl, solSymbol: SOL });
  assert.equal(((await r.market()) as J).p.length, pad);
});

test("reader: malformed bodies are bad responses", async () => {
  const bodies: (BodyInit | null)[] = ["", "not json", "{", new Uint8Array([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d]), null];
  for (const b of bodies) {
    const r = phoenixReader({ fetchImpl: fake(() => new Response(b, { status: 200 })).fetchImpl, solSymbol: SOL });
    await assert.rejects(r.market(), BAD, String(b));
  }
});

test("reader: an 8 s deadline aborts a stalled request and a stalled body", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  assert.equal(PHOENIX_TIMEOUT_MS, 8_000);
  // Stalled before headers: the fake honours the abort signal like fetch does.
  let signal: AbortSignal | undefined;
  const hang = fake((_u, init) => {
    signal = init.signal ?? undefined;
    return new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("timeout", "AbortError"))));
  });
  const r1 = phoenixReader({ fetchImpl: hang.fetchImpl, solSymbol: SOL });
  let settled1: unknown = "pending";
  const p1 = r1.traderState(WALLET).catch((e) => (settled1 = e));
  await tick();
  t.mock.timers.tick(PHOENIX_TIMEOUT_MS - 1);
  await tick();
  assert.equal(settled1, "pending");
  assert.equal(signal?.aborted, false);
  t.mock.timers.tick(1);
  await p1;
  assert.equal(signal?.aborted, true);
  assert.ok(UNAVAILABLE(settled1));
  // Stalled mid-body: the same deadline cancels the stream.
  const s = stream([new TextEncoder().encode('{"a":')], { stall: true });
  const r2 = phoenixReader({ fetchImpl: fake(() => new Response(s.body, { status: 200 })).fetchImpl, solSymbol: SOL });
  let settled2: unknown = "pending";
  const p2 = r2.markPrice().catch((e) => (settled2 = e));
  await tick();
  t.mock.timers.tick(PHOENIX_TIMEOUT_MS - 1);
  await tick();
  assert.equal(settled2, "pending");
  t.mock.timers.tick(1);
  await p2;
  assert.ok(UNAVAILABLE(settled2));
  assert.equal(s.seen.cancelled, true);
});

test("reader: no logging on any path", async () => {
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((k) => mock.method(console, k));
  try {
    const ok = phoenixReader({ fetchImpl: fake(() => json({})).fetchImpl, solSymbol: SOL });
    await ok.traderState(WALLET);
    const down = phoenixReader({ fetchImpl: fake(() => new Response("x", { status: 500 })).fetchImpl, solSymbol: SOL });
    await assert.rejects(down.market(), UNAVAILABLE);
    await assert.rejects(ok.traderState("bad"), BAD_REQUEST);
    for (const s of spies) assert.equal(s.mock.callCount(), 0);
  } finally {
    for (const s of spies) s.mock.restore();
  }
});

test("reader + parsers: an end-to-end synthetic read with a fake fetch", async () => {
  const bodies: Record<string, unknown> = {
    [`/v1/trader/state/${WALLET}?traderPdaIndex=0`]: state(),
    [`/v1/view/exchange/market/${SOL}`]: market(),
    [`/v1/market/${SOL}/mark-price`]: mark({ price: 142.5, slot: 312_000_129 }),
  };
  const f = fake((url) => json(bodies[url.slice(PHOENIX_ORIGIN.length)]));
  const r = phoenixReader({ fetchImpl: f.fetchImpl, solSymbol: SOL });
  const account = parseTraderState(await r.traderState(WALLET), WALLET);
  const m = parsePhoenixMarket(await r.market(), SOL);
  const price = parsePhoenixMark(await r.markPrice(), SOL);
  const v = classifyPhoenix(account, m, SOL);
  assert.equal(v.positions[0].supported, true);
  assert.equal(v.positions[0].sizeSol, "1");
  assert.equal(price.priceUsd, "142.5");
  assert.equal(price.observedAt, null);
  assert.equal(v.liveScenarioEnabled, false);
  assert.equal(f.calls.length, 3);
});

// ---------------------------------------------------------------- review fixes (SEC-1, L-1..L-9)
// Each test is named after the blocker it pins. All bodies stay SYNTHETIC
// unless the test says it loads the archived rise-public fixture.

const never = () => new Promise<void>(() => {});
const flush = async (n = 8) => {
  for (let i = 0; i < n; i++) await tick();
};

for (const mode of ["non200", "oversize_header", "stalled_body", "oversize_body"] as const) {
  test(`SEC-1: a cancel() that never settles cannot hold the ${mode} rejection past the deadline`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let cancelCalls = 0;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        if (mode === "oversize_body") c.enqueue(new Uint8Array(PHOENIX_MAX_BYTES + 1));
        if (mode === "stalled_body") c.enqueue(new TextEncoder().encode('{"a":'));
      },
      pull: never,
      cancel() {
        cancelCalls += 1;
        return never();
      },
    });
    const headers: Record<string, string> = mode === "oversize_header" ? { "content-length": String(PHOENIX_MAX_BYTES + 1) } : {};
    const f = fake(() => new Response(body, { status: mode === "non200" ? 503 : 200, headers }));
    const r = phoenixReader({ fetchImpl: f.fetchImpl, solSymbol: SOL });
    let settled: unknown = "pending";
    void r.market().then(
      () => (settled = "resolved"),
      (e) => (settled = e),
    );
    await flush();
    if (mode === "stalled_body") {
      // Only the stall needs the clock: it settles at exactly the deadline.
      t.mock.timers.tick(PHOENIX_TIMEOUT_MS - 1);
      await flush();
      assert.equal(settled, "pending");
      t.mock.timers.tick(1);
      await flush();
      assert.ok(UNAVAILABLE(settled), String(settled));
    } else {
      // Already known bad: rejected before any virtual time passes.
      assert.ok((mode === "non200" ? UNAVAILABLE : BAD)(settled), `${mode}: ${String(settled)}`);
    }
    assert.equal(f.calls.length, 1, "one attempt only");
    assert.ok(cancelCalls >= 1, "cleanup is still attempted");
  });
}

test("SEC-1: cleanup that throws or rejects is contained, and a fetch that ignores the abort still ends at the deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const throwing = { status: 503, type: "basic", headers: new Headers(), body: { cancel() { throw new Error("sync cancel failure"); } } } as unknown as Response;
  const rejecting = new Response(new ReadableStream({ pull: never, cancel: () => Promise.reject(new Error("cancel failure")) }), { status: 200, headers: { "content-length": String(PHOENIX_MAX_BYTES + 1) } });
  const outcomes: unknown[] = [];
  for (const res of [throwing, rejecting]) {
    const r = phoenixReader({ fetchImpl: fake(() => res).fetchImpl, solSymbol: SOL });
    void r.market().then(() => outcomes.push("resolved"), (e) => outcomes.push(e));
  }
  let ignored: unknown = "pending";
  const deaf = phoenixReader({ fetchImpl: (() => new Promise<Response>(() => {})) as typeof fetch, solSymbol: SOL });
  void deaf.market().then(() => (ignored = "resolved"), (e) => (ignored = e));
  await flush();
  assert.equal(outcomes.length, 2);
  assert.ok(UNAVAILABLE(outcomes[0]));
  assert.ok(BAD(outcomes[1]));
  t.mock.timers.tick(PHOENIX_TIMEOUT_MS - 1);
  await flush();
  assert.equal(ignored, "pending");
  t.mock.timers.tick(1);
  await flush();
  assert.ok(UNAVAILABLE(ignored));
});

// ---------------------------------------------------------------- L-1: TokenAmount margin decimals

/** The archived rise-public REST fixture, read through import.meta.url and
 *  checked against its pinned hash (see fixtures/phoenix/PROVENANCE.md). */
const SDK_FIXTURE_SHA256 = "81586d83efe48b418a46baf4c1d1dbca381d8d9cf5b6a14a815119833be8159e";
const sdkFixtureBytes = () => readFileSync(new URL("./fixtures/phoenix/trader_state_snapshot.json", import.meta.url));
const sdkFixture = (): J => {
  const bytes = sdkFixtureBytes();
  assert.equal(createHash("sha256").update(bytes).digest("hex"), SDK_FIXTURE_SHA256);
  const b = JSON.parse(bytes.toString("utf8"));
  assert.equal(b.authority, "AUTHORITY"); // SDK placeholder, replaced in memory only
  b.authority = WALLET;
  return b;
};
/** Exact TokenAmount for a venue decimal string at `decimals` places (test helper). */
const ta = (value: number, decimals: number, ui: string) => ({ value, decimals, ui });

test("L-1: the archived SDK fixture is the pinned byte-for-byte copy with its MIT notice", () => {
  const bytes = sdkFixtureBytes();
  assert.equal(bytes.byteLength, 4892);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), SDK_FIXTURE_SHA256);
  const license = readFileSync(new URL("./fixtures/phoenix/LICENSE", import.meta.url), "utf8");
  assert.equal(createHash("sha256").update(license).digest("hex"), "34787e5f94d99aae36da3d769a4d55f69b7610be8ffd22f51394151bf6761864");
  assert.match(license, /^MIT License\n\nCopyright \(c\) 2026 Ellipsis Labs\n/);
  const prov = readFileSync(new URL("./fixtures/phoenix/PROVENANCE.md", import.meta.url), "utf8");
  for (const pin of ["930d60041906c64eb388d74dfdccb1fe70138db6", "rust/sdk/tests/fixtures/rest/trader_state_snapshot.json", SDK_FIXTURE_SHA256]) assert.ok(prov.includes(pin), pin);
});

test("L-1: the SDK REST fixture with TokenAmount margin parses, keeps exact venue strings, and is not supported", () => {
  const a = parseTraderState(sdkFixture(), WALLET);
  assert.deepEqual(a.subaccounts.map((s) => [s.subaccountIndex, s.margin.status, s.margin.subaccountUnrealizedPnlUsd]), [[0, "ok", "10"], [3, "ok", "0"]]);
  assert.notEqual(a.state, "empty");
  assert.notEqual(a.state, "positions");
  const v = classifyPhoenix(a, MKT, SOL);
  assert.deepEqual(v.positions, []);
  assert.notEqual(v.state, "empty");
});

/** Every margin decimal of the synthetic lone long, re-encoded as a TokenAmount. */
const tokenized = () =>
  mut((b) => {
    const m = subs(b)[1].margin;
    Object.assign(m, {
      effectiveCollateral: ta(250_500_000, 6, "250.5"),
      effectiveCollateralForWithdrawals: ta(240_000_000, 6, "240"),
      withdrawableQuoteCollateral: ta(100, 0, "100"),
      lockedDepositRemaining: ta(0, 6, "0.000000"),
      unrealizedPnl: ta(-12_750_000, 6, "-12.75"),
      discountedUnrealizedPnl: ta(-1275, 2, "-12.750"),
      unsettledFundingOwed: ta(1, 2, "0.01"),
      accumulatedFunding: ta(-2, 1, "-0.2"),
      portfolioValue: ta(23775, 2, "237.75"),
      maintenanceMargin: ta(7115, 2, "71.15"),
      cancelMargin: ta(6, -1, "60"),
      initialMargin: ta(14231, 2, "142.31"),
      initialMarginForWithdrawals: ta(15, -1, "150"),
    });
    m.positions[SOL] = {
      positionValue: ta(1_423_150_000, 6, "1423.15"),
      positionInitialMargin: ta(14231, 2, "142.31"),
      initialMargin: ta(14231, 2, "142.31"),
      maintenanceMargin: ta(7115, 2, "71.15"),
      backstopMargin: ta(3557, 2, "35.57"),
      limitOrderMargin: ta(0, 0, "0"),
      liquidationPrice: ta(118_420_000, 6, "118.42"),
    };
  });

test("L-1: TokenAmount margin values are cross-checked exactly and give the same view as strings", () => {
  const strings = view(state());
  const objects = view(tokenized());
  assert.deepEqual(objects, strings);
  assert.equal(objects.positions[0].sizeUsd, "1423.15");
  assert.equal(objects.positions[0].subaccountUnrealizedPnlUsd, "-12.75");
  assert.equal(objects.positions[0].supported, true);
  // Mixed string and object forms inside one margin object.
  const mixed = mut((b) => (subs(b)[1].margin.unrealizedPnl = ta(-12_750_000, 6, "-12.750000")));
  assert.equal(parseTraderState(mixed, WALLET).subaccounts[1].margin.subaccountUnrealizedPnlUsd, "-12.750000");
  // Negative exponents and the extremes of the safe-integer range.
  const at = (v: unknown) => parseTraderState(mut((b) => (subs(b)[1].margin.positions[SOL].positionValue = v)), WALLET).subaccounts[1].positions[0];
  assert.equal(at(ta(12, -2, "1200")).positionValueUsd, "1200");
  assert.equal(at(ta(12, -2, "1200.000")).positionValueUsd, "1200.000");
  assert.equal(at(ta(Number.MAX_SAFE_INTEGER, 6, "9007199254.740991")).positionValueUsd, "9007199254.740991");
  assert.equal(at(ta(Number.MAX_SAFE_INTEGER, -5, "900719925474099100000")).positionValueUsd, null); // well-formed, beyond the 15-digit product bound
  assert.equal(at(ta(5, 30, "0." + "0".repeat(29) + "5")).positionValueUsd, "0." + "0".repeat(29) + "5");
  assert.equal(at(ta(-Number.MAX_SAFE_INTEGER, 0, "-9007199254740991")).positionValueUsd, null); // 16 integer digits: null, not rounded
});

test("L-1: malformed, unsafe or disagreeing TokenAmount objects fail the body; no object coercion elsewhere", () => {
  const field = (v: unknown) => mut((b) => (subs(b)[1].margin.unrealizedPnl = v));
  const cases: [string, unknown][] = [
    ["extra key", { ...ta(-12_750_000, 6, "-12.75"), raw: "-12750000" }],
    ["missing ui", { value: -12_750_000, decimals: 6 }],
    ["missing value", { decimals: 6, ui: "-12.75" }],
    ["missing decimals", { value: -12_750_000, ui: "-12.75" }],
    ["empty object", {}],
    ["array", [-12_750_000, 6, "-12.75"]],
    ["null", null],
    ["number", -12.75],
    ["value string", ta("-12750000" as unknown as number, 6, "-12.75")],
    ["value fraction", ta(-12_750_000.5, 6, "-12.7500005")],
    ["value unsafe 2^53", ta(2 ** 53, 0, "9007199254740992")],
    ["value unsafe -2^53", ta(-(2 ** 53), 0, "-9007199254740992")],
    ["value rounded i64", ta(9223372036854775807, 0, "9223372036854775807")],
    ["value -0", ta(-0, 6, "0")],
    ["value NaN", ta(Number.NaN, 6, "0")],
    ["decimals 128", ta(1, 128, "0." + "0".repeat(127) + "1")],
    ["decimals -129", ta(1, -129, "1" + "0".repeat(129))],
    ["decimals fraction", ta(1, 1.5, "0.1")],
    ["decimals string", ta(1, "6" as unknown as number, "0.000001")],
    ["ui number", ta(-12_750_000, 6, -12.75 as unknown as string)],
    ["ui exponent", ta(-12_750_000, 6, "-1.275e1")],
    ["ui plus", ta(12_750_000, 6, "+12.75")],
    ["ui padded", ta(12_750_000, 6, " 12.75")],
    ["ui 31 fraction digits", ta(1, 31, "0." + "0".repeat(30) + "1")],
    ["ui disagrees by one unit", ta(-12_750_000, 6, "-12.750001")],
    ["ui sign flipped", ta(-12_750_000, 6, "12.75")],
    ["ui wrong exponent", ta(-12_750_000, 5, "-12.75")],
    ["ui negative exponent wrong", ta(12, -2, "120")],
    ["ui zero for non-zero", ta(1, 6, "0")],
  ];
  for (const [name, v] of cases) assert.throws(() => parseTraderState(field(v), WALLET), BAD, name);
  // Same checks on a per-market field.
  assert.throws(() => parseTraderState(mut((b) => (subs(b)[1].margin.positions[SOL].positionValue = ta(1_423_150_000, 6, "1423.16"))), WALLET), BAD);
  // Strings keep the existing grammar inside margin.
  assert.throws(() => parseTraderState(field("1e3"), WALLET), BAD);
  // Outside margin, an object is never a decimal.
  const elsewhere: [string, (b: J) => void][] = [
    ["collateral", (b) => (subs(b)[1].collateral = ta(250_500_000, 6, "250.5"))],
    ["entry price", (b) => (subs(b)[1].positions[0].entryPriceUsd = ta(142_315, 3, "142.315"))],
    ["entry ticks", (b) => (subs(b)[1].positions[0].entryPriceTicks = ta(142_315, 0, "142315"))],
    ["lots", (b) => (subs(b)[1].positions[0].basePositionLots = ta(1000, 0, "1000"))],
    ["spot balance", (b) => (subs(b)[1].spotCollaterals[0].balance = ta(0, 0, "0"))],
    ["order price", (b) => (subs(b)[1].orders = [{ symbol: SOL, orders: [order("1", { priceUsd: ta(130, 0, "130") })] }])],
  ];
  for (const [name, f] of elsewhere) assert.throws(() => parseTraderState(mut(f), WALLET), BAD, name);
});

// ---------------------------------------------------------------- L-2: explicit wire profile for omitted arrays

const SDK_PROFILE = { wireProfile: "sdk-930d6004-v1" } as const;
const SUB_WHITELIST = ["positions", "orders", "splines", "triggers"] as const;
const ROW_TRIGGER_LISTS = ["takeProfitTriggers", "stopLossTriggers", "conditionalTakeProfitTriggers", "conditionalStopLossTriggers"] as const;
/** Serialize like rise-public 930d6004 rust/types/src/trader.rs: drop EMPTY
 *  subaccount positions/orders/splines/triggers (lines 125-132) and EMPTY
 *  position-row trigger lists (lines 304-311). Nothing else is omitted. */
const canonical = (b: J): J => {
  const c = clone(b);
  for (const s of subs(c)) {
    for (const k of SUB_WHITELIST) if (Array.isArray(s[k]) && s[k].length === 0) delete s[k];
    for (const p of s.positions ?? []) for (const k of ROW_TRIGGER_LISTS) if (Array.isArray(p[k]) && p[k].length === 0) delete p[k];
  }
  return c;
};
const sdkView = (b: J, m: typeof MKT | null = MKT) => classifyPhoenix(parseTraderState(b, WALLET, SDK_PROFILE), m, SOL);

test("L-2: the default openapi-v1 profile keeps every omission unknown and says so", () => {
  for (const opts of [undefined, {}, { wireProfile: "openapi-v1" }] as const) {
    const a = parseTraderState(canonical(state()), WALLET, opts);
    assert.equal(a.wireProfile, "openapi-v1");
    assert.deepEqual(a.omittedAsEmpty, []);
    assert.deepEqual([...a.incomplete].sort(), [
      ...SUB_WHITELIST.map((k) => `subaccount:0.${k}`),
      ...ROW_TRIGGER_LISTS.map((k) => `subaccount:1.positions.${SOL}.${k}`),
      ...["orders", "triggers", "splines"].map((k) => `subaccount:1.${k}`),
    ].sort());
  }
  const v = view(canonical(state()));
  assert.equal(v.account.wireProfile, "openapi-v1");
  assert.equal(v.positions[0].supported, false);
  assert.equal(v.positions[0].unsupportedReason, "incomplete_context");
  assert.equal(view(canonical(state([sub(0)]))).state, "incomplete_context");
  // The body cannot pick its own profile.
  const claims = mut((b) => (b.wireProfile = "sdk-930d6004-v1"), canonical(state()));
  assert.equal(parseTraderState(claims, WALLET).wireProfile, "openapi-v1");
  assert.notDeepEqual(parseTraderState(claims, WALLET).incomplete, []);
});

test("L-2: the explicit sdk-930d6004-v1 profile treats exactly the pinned omissions as empty and records them", () => {
  const a = parseTraderState(canonical(state()), WALLET, SDK_PROFILE);
  assert.equal(a.wireProfile, "sdk-930d6004-v1");
  assert.deepEqual(a.incomplete, []);
  assert.deepEqual([...a.omittedAsEmpty].sort(), [
    ...SUB_WHITELIST.map((k) => `subaccount:0.${k}`),
    ...ROW_TRIGGER_LISTS.map((k) => `subaccount:1.positions.${SOL}.${k}`),
    ...["orders", "triggers", "splines"].map((k) => `subaccount:1.${k}`),
  ].sort());
  const v = sdkView(canonical(state()));
  assert.equal(v.account.wireProfile, "sdk-930d6004-v1");
  assert.deepEqual(v.omittedAsEmpty, a.omittedAsEmpty);
  assert.equal(v.positions[0].supported, true);
  assert.deepEqual(v.positions[0].unsupportedReasons, []);
  assert.equal(sdkView(canonical(state([sub(0)]))).state, "empty");
  // A fully populated body needs no defaults under either profile.
  assert.deepEqual(parseTraderState(state(), WALLET, SDK_PROFILE).omittedAsEmpty, []);
  assert.deepEqual(sdkView(state()), { ...view(state()), account: { ...view(state()).account, wireProfile: "sdk-930d6004-v1" } });
});

test("L-2: outside the whitelist an omission stays unknown under the SDK profile", () => {
  const base = canonical(state());
  for (const key of ["spotCollaterals", "escrowRequests"]) {
    const a = parseTraderState(mut((b) => delete subs(b)[0][key], base), WALLET, SDK_PROFILE);
    assert.deepEqual(a.incomplete, [`subaccount:0.${key}`], key);
    assert.equal(sdkView(mut((b) => delete subs(b)[0][key], base)).positions[0].supported, false, key);
  }
  // Margin absence is never defaulted.
  const noMargin = sdkView(mut((b) => delete subs(b)[1].margin, base));
  assert.ok(noMargin.positions[0].unsupportedReasons.includes("margin_unavailable"));
  // Canonical trigger-group lists are always serialized (trader.rs:415-427): not whitelisted.
  for (const key of ROW_TRIGGER_LISTS) {
    const g: J = { symbol: SOL, takeProfitTriggers: [], stopLossTriggers: [], conditionalTakeProfitTriggers: [], conditionalStopLossTriggers: [] };
    delete g[key];
    const a = parseTraderState(mut((b) => (subs(b)[1].triggers = [g]), base), WALLET, SDK_PROFILE);
    assert.deepEqual(a.incomplete, [`subaccount:1.triggers.${SOL}.${key}`], key);
  }
});

test("L-2: explicit null and wrong types are still bad, and a wrong profile is a local error", () => {
  for (const f of [
    (b: J) => (subs(b)[0].positions = null),
    (b: J) => (subs(b)[0].orders = null),
    (b: J) => (subs(b)[0].splines = {}),
    (b: J) => (subs(b)[0].triggers = "[]"),
    (b: J) => (subs(b)[1].positions[0].takeProfitTriggers = null),
    (b: J) => (subs(b)[1].positions[0].conditionalStopLossTriggers = {}),
  ]) {
    assert.throws(() => parseTraderState(mut(f), WALLET, SDK_PROFILE), BAD);
    assert.throws(() => parseTraderState(mut(f), WALLET), BAD);
  }
  for (const opts of ["sdk-930d6004-v1", { wireProfile: "sdk" }, { wireProfile: "SDK-930D6004-V1" }, { wireProfile: "sdk-930d6004-v2" }, { wireProfile: "auto" }, { wireProfile: 1 }, { wireProfile: null }, { wireProfile: "openapi-v1", extra: true }, null, []]) {
    assert.throws(() => parseTraderState(state(), WALLET, opts as never), BAD_REQUEST, JSON.stringify(opts));
  }
});

test("L-2: the SDK fixture under the SDK profile defaults only its omitted arrays and still is not supported", () => {
  const a = parseTraderState(sdkFixture(), WALLET, SDK_PROFILE);
  assert.equal(a.wireProfile, "sdk-930d6004-v1");
  assert.deepEqual([...a.omittedAsEmpty].sort(), ["subaccount:0.orders", "subaccount:0.positions", "subaccount:0.splines", "subaccount:0.triggers", "subaccount:3.orders", "subaccount:3.positions", "subaccount:3.splines", "subaccount:3.triggers"]);
  // escrowRequests is always serialized by the pinned SDK; its absence stays unknown.
  assert.deepEqual(a.incomplete, ["subaccount:0.escrowRequests", "subaccount:3.escrowRequests"]);
  assert.notEqual(a.state, "empty");
  const d = parseTraderState(sdkFixture(), WALLET);
  assert.equal(d.wireProfile, "openapi-v1");
  assert.deepEqual(d.omittedAsEmpty, []);
  assert.equal(d.incomplete.length, 10);
});

// ---------------------------------------------------------------- L-3: per-market margin entry required

test("L-3: a non-zero position with aggregate margin ok but no per-market entry is margin_unavailable", () => {
  for (const lots of ["1000", "-1000"]) {
    const b = state([sub(0), sub(1, { positions: [pos(SOL, lots)], margin: margin({}) })]);
    const a = parseTraderState(b, WALLET);
    assert.equal(a.subaccounts[1].margin.status, "ok");
    assert.equal(a.subaccounts[1].positions[0].marginEntry, false);
    const [p] = view(b).positions;
    assert.equal(p.supported, false, lots);
    assert.equal(p.unsupportedReason, "margin_unavailable", lots);
    assert.deepEqual(p.unsupportedReasons, ["margin_unavailable"], lots);
    assert.equal(p.sizeUsd, null);
    assert.equal(p.liquidation, "unknown");
    // Same under the SDK profile.
    assert.equal(sdkView(canonical(b)).positions[0].unsupportedReason, "margin_unavailable", lots);
  }
  // With the entry present the same body is the supported shape.
  assert.equal(parseTraderState(state(), WALLET).subaccounts[1].positions[0].marginEntry, true);
  assert.equal(view(state()).positions[0].supported, true);
});

// ---------------------------------------------------------------- L-4: orphan per-market margin entries

test("L-4: a margin entry with no visible row or order group blocks every position account-wide", () => {
  const cases: [string, J, string][] = [
    ["isolated other sub", state([sub(0), isolatedLong(), sub(2, { margin: margin({ "BTC-PERP": posMargin({ positionValue: "50000", liquidationPrice: "90000" }) }) })]), "subaccount:2.margin.positions.BTC-PERP"],
    ["cross sub", state([sub(0, { margin: margin({ "ETH-PERP": posMargin({ positionValue: "-7000" }) }) }), isolatedLong()]), "subaccount:0.margin.positions.ETH-PERP"],
    ["zero-valued orphan", state([sub(0, { margin: margin({ "ETH-PERP": posMargin({ positionValue: "0", liquidationPrice: "-1" }) }) }), isolatedLong()]), "subaccount:0.margin.positions.ETH-PERP"],
    ["same symbol, other sub", state([sub(0), isolatedLong(), sub(2, { margin: margin({ [SOL]: posMargin() }) })]), `subaccount:2.margin.positions.${SOL}`],
    ["same sub, extra symbol", state([sub(0), sub(1, { positions: [pos(SOL, "1000")], margin: margin({ [SOL]: posMargin(), "BTC-PERP": posMargin() }) })]), "subaccount:1.margin.positions.BTC-PERP"],
    ["empty order group is not exposure", state([sub(0, { orders: [{ symbol: "BTC-PERP", orders: [] }], margin: margin({ "BTC-PERP": posMargin() }) }), isolatedLong()]), "subaccount:0.margin.positions.BTC-PERP"],
  ];
  for (const [name, b, path] of cases) {
    for (const v of [view(b), sdkView(canonical(b))]) {
      assert.deepEqual(v.inconsistent, [path], name);
      assert.equal(v.positions.length, 1, name);
      assert.equal(v.positions[0].supported, false, name);
      assert.equal(v.positions[0].unsupportedReason, "margin_inconsistent", name);
    }
  }
  // An entry explained by a non-empty order group in the same subaccount is not an orphan.
  const ordered = view(state([sub(0, { orders: [{ symbol: "BTC-PERP", orders: [order()] }], margin: margin({ "BTC-PERP": posMargin() }) }), isolatedLong()]));
  assert.deepEqual(ordered.inconsistent, []);
  assert.deepEqual(ordered.positions[0].unsupportedReasons, ["open_orders"]);
  // A zero-lot row still explains its own (zero-valued) entry.
  assert.deepEqual(view(state([sub(0), isolatedLong(), sub(2, { positions: [pos("BTC-PERP", "0")], margin: margin({ "BTC-PERP": posMargin({ positionValue: "0" }) }) })])).inconsistent, []);
  assert.deepEqual(view(state()).inconsistent, []);
});

test("L-4: orphan margin without any visible row can never become a proven-empty account", () => {
  const b = state([sub(0, { margin: margin({ [SOL]: posMargin() }) })]);
  for (const v of [view(b), sdkView(canonical(b))]) {
    assert.equal(v.state, "incomplete_context");
    assert.deepEqual(v.positions, []);
    assert.deepEqual(v.inconsistent, [`subaccount:0.margin.positions.${SOL}`]);
  }
  assert.deepEqual(parseTraderState(b, WALLET).subaccounts[0].orphanMarginSymbols, [SOL]);
  // The SDK fixture: subaccount 0 reports SOL margin with no row.
  const a = parseTraderState(sdkFixture(), WALLET, SDK_PROFILE);
  assert.deepEqual(a.inconsistent, ["subaccount:0.margin.positions.SOL"]);
  assert.deepEqual(a.subaccounts.map((s) => s.orphanMarginSymbols), [["SOL"], []]);
  assert.equal(a.state, "incomplete_context");
  // Where rows are not shown the entry cannot be judged: it stays unknown, not inconsistent.
  const d = parseTraderState(sdkFixture(), WALLET);
  assert.deepEqual(d.inconsistent, []);
  assert.equal(d.subaccounts[0].orphanMarginSymbols, null);
  assert.equal(d.state, "incomplete_context");
});

// ---------------------------------------------------------------- L-5: unknown counts are null, never zero

test("L-5: an unshown source array gives a null count and a null hasOpenOrders, never zero or false", () => {
  const noOrders = mut((b) => delete subs(b)[0].orders);
  const a = parseTraderState(noOrders, WALLET);
  assert.equal(a.subaccounts[0].orderCount, null);
  assert.equal(a.subaccounts[1].orderCount, 0);
  assert.equal(view(noOrders).hasOpenOrders, null);
  const counts: [string, (s: PhoenixSubaccountView) => unknown][] = [
    ["spotCollaterals", (s) => s.nonZeroSpot],
    ["escrowRequests", (s) => s.escrowRequestCount],
    ["splines", (s) => s.splineCount],
    ["triggers", (s) => s.triggerCount],
    ["orders", (s) => s.orderCount],
  ];
  for (const [key, get] of counts) {
    const sub0 = parseTraderState(mut((b) => delete subs(b)[0][key]), WALLET).subaccounts[0];
    assert.equal(get(sub0), null, key);
  }
  // One missing list on a canonical trigger group makes the group total unknown.
  const g = { symbol: SOL, takeProfitTriggers: [tp()], stopLossTriggers: [] };
  assert.equal(parseTraderState(mut((b) => (subs(b)[1].triggers = [g])), WALLET).subaccounts[1].triggerCount, null);
  // Likewise for a position row's legacy lists.
  for (const key of ROW_TRIGGER_LISTS) {
    assert.equal(parseTraderState(mut((b) => delete subs(b)[1].positions[0][key]), WALLET).subaccounts[1].positions[0].triggerCount, null, key);
  }
  // Under the SDK profile only the whitelist is proven; escrow/spot stay unknown.
  const sdk = parseTraderState(mut((b) => (delete subs(b)[0].escrowRequests, delete subs(b)[0].spotCollaterals), canonical(state())), WALLET, SDK_PROFILE).subaccounts[0];
  assert.deepEqual([sdk.orderCount, sdk.triggerCount, sdk.splineCount, sdk.escrowRequestCount, sdk.nonZeroSpot], [0, 0, 0, null, null]);
  const sdkRow = parseTraderState(canonical(state()), WALLET, SDK_PROFILE).subaccounts[1].positions[0];
  assert.equal(sdkRow.triggerCount, 0);
  // The default profile does not prove the same canonical omissions.
  const def = parseTraderState(canonical(state()), WALLET).subaccounts[0];
  assert.deepEqual([def.orderCount, def.triggerCount, def.splineCount], [null, null, null]);
});

test("L-5: hasOpenOrders is true when an order is seen, false only when every order array is proven empty", () => {
  assert.equal(view(state()).hasOpenOrders, false);
  assert.equal(view(state([])).hasOpenOrders, false); // no subaccount: nothing can be open
  // Seen beats unknown.
  const seen = mut((b) => (delete subs(b)[0].orders, (subs(b)[1].orders = [{ symbol: SOL, orders: [order()] }])));
  assert.equal(view(seen).hasOpenOrders, true);
  // An empty group is not an order.
  assert.equal(view(mut((b) => (subs(b)[1].orders = [{ symbol: SOL, orders: [] }]))).hasOpenOrders, false);
  // Canonical omission: unknown by default, proven empty only under the explicit profile.
  assert.equal(view(canonical(state())).hasOpenOrders, null);
  assert.equal(sdkView(canonical(state())).hasOpenOrders, false);
  assert.equal(sdkView(mut((b) => (subs(b)[0].orders = [{ symbol: "BTC-PERP", orders: [order()] }]), canonical(state()))).hasOpenOrders, true);
});

// ---------------------------------------------------------------- L-6: signed venue positionValue

const withValue = (lots: string, value: unknown) => state([sub(0), sub(1, { positions: [pos(SOL, lots)], margin: margin({ [SOL]: posMargin({ positionValue: value }) }) })]);

test("L-6: sizeUsd is the exact |positionValue| for a long and a short; the signed venue value is kept", () => {
  const cases: [string, unknown, string, string][] = [
    ["1000", "1423.15", "1423.15", "1423.15"],
    ["-1000", "-1423.15", "-1423.15", "1423.15"],
    ["-1000", ta(-1_423_150_000, 6, "-1423.150000"), "-1423.150000", "1423.150000"],
    ["-9223372036854775808", "-0.000000000000000000000000000001", "-0.000000000000000000000000000001", "0.000000000000000000000000000001"],
    ["-1", "-999999999999999.5", "-999999999999999.5", "999999999999999.5"],
  ];
  for (const [lots, value, signed, size] of cases) {
    const a = parseTraderState(withValue(lots, value), WALLET);
    const row = a.subaccounts[1].positions[0];
    assert.equal(row.positionValueUsd, signed, lots);
    assert.equal(row.sizeUsd, size, lots);
    assert.deepEqual(a.inconsistent, []);
    const [p] = view(withValue(lots, value)).positions;
    assert.equal(p.sizeUsd, size, lots);
    assert.equal(p.side, lots.startsWith("-") ? "short" : "long");
    if (lots.length < 8) assert.equal(p.supported, true, lots);
  }
  // Beyond the product bound: null, but the sign still agrees, so no contradiction.
  const huge = parseTraderState(withValue("-1000", "-1234567890123456.5"), WALLET);
  assert.equal(huge.subaccounts[1].positions[0].sizeUsd, null);
  assert.deepEqual(huge.inconsistent, []);
});

test("L-6: a positionValue whose sign contradicts the lots is not a size and blocks support", () => {
  const cases: [string, unknown][] = [
    ["1000", "-1423.15"],
    ["-1000", "1423.15"],
    ["-1000", ta(1_423_150_000, 6, "1423.15")],
    ["1000", "0"],
    ["1000", "-0.000"],
    ["-1000", "0.0"],
    ["0", "1423.15"],
    ["0", "-1"],
    ["-1000", "1234567890123456.5"], // out of bound AND contradictory
  ];
  for (const [lots, value] of cases) {
    const a = parseTraderState(withValue(lots, value), WALLET);
    assert.equal(a.subaccounts[1].positions[0].sizeUsd, null, `${lots} ${JSON.stringify(value)}`);
    assert.deepEqual(a.inconsistent, [`subaccount:1.margin.positions.${SOL}.positionValue`], `${lots} ${JSON.stringify(value)}`);
    const [p] = view(withValue(lots, value)).positions;
    assert.equal(p.supported, false);
    assert.ok(p.unsupportedReasons.includes("margin_inconsistent"));
    assert.equal(p.sizeUsd, null);
  }
  // A zero row with a zero value agrees.
  assert.deepEqual(parseTraderState(withValue("0", "0"), WALLET).inconsistent, []);
  assert.equal(parseTraderState(withValue("0", "0"), WALLET).subaccounts[1].positions[0].sizeUsd, "0");
  // Subaccount PnL stays separate from the position's notional.
  const [p] = view(withValue("-1000", "-1423.15")).positions;
  assert.equal(p.subaccountUnrealizedPnlUsd, "-12.75");
  assert.equal(p.pnlUsd, null);
});

// ---------------------------------------------------------------- L-7: numeric -1 liquidation sentinel

const withLiq = (liq: unknown) => mut((b) => (subs(b)[1].margin.positions[SOL].liquidationPrice = liq));

test("L-7: every exact rendering of -1 is the no-boundary sentinel, string or TokenAmount", () => {
  for (const liq of ["-1", "-1.0", "-1.000000", "-01", "-001.000", "-1." + "0".repeat(30), ta(-1_000_000, 6, "-1.000000"), ta(-1, 0, "-1"), ta(-100, 2, "-1"), ta(-1, 0, "-1.00"), ta(-10, 1, "-1.0"), ta(-1, -0, "-1")]) {
    const a = parseTraderState(withLiq(liq), WALLET);
    const row = a.subaccounts[1].positions[0];
    assert.equal(row.liquidation, "no_boundary", JSON.stringify(liq));
    assert.equal(row.liquidationPriceUsd, null, JSON.stringify(liq));
    const [p] = view(withLiq(liq)).positions;
    assert.equal(p.supported, true, JSON.stringify(liq));
    assert.equal(p.liquidation, "no_boundary");
  }
});

test("L-7: every other negative liquidation price is a bad response", () => {
  for (const liq of ["-2", "-1.5", "-0.1", "-0.999999", "-1.000001", "-1.0000000000000000000000000000001", "-10", "-11", "-0", "-0.0", "-1e0", "-1.", "-.1", ta(-2_000_000, 6, "-2"), ta(-1_000_001, 6, "-1.000001"), ta(-1, 1, "-0.1"), ta(-10, 0, "-10")]) {
    assert.throws(() => parseTraderState(withLiq(liq), WALLET), BAD, JSON.stringify(liq));
  }
  // Non-negative prices are reported as sent.
  assert.equal(parseTraderState(withLiq("0"), WALLET).subaccounts[1].positions[0].liquidation, "reported");
  assert.equal(parseTraderState(withLiq(ta(125_000_000, 6, "125")), WALLET).subaccounts[1].positions[0].liquidationPriceUsd, "125");
});

// ---------------------------------------------------------------- L-8: maxFundingRatePerInterval is an f64

test("L-8: maxFundingRatePerInterval accepts any finite JSON number (pinned SDK f64; OpenAPI says int64) and stays unused", () => {
  // Schema conflict, recorded, not resolved by a live response: the captured
  // OpenAPI types this field integer/int64; rise-public 930d6004
  // rust/types/src/exchange.rs:231 has `max_funding_rate_per_interval: f64`
  // and its own fixture uses 0.001. Iris never reads the value.
  for (const v of [0.001, 0.5, 1000, 0, -0.25, 1e-300, Number.MAX_VALUE]) {
    assert.deepEqual(parsePhoenixMarket(market({ maxFundingRatePerInterval: v }), SOL), { symbol: SOL, baseLotsDecimals: 3, marketStatus: "active", isolatedOnly: false }, String(v));
  }
  for (const v of ["0.5", null, true, {}, [], Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => parsePhoenixMarket(market({ maxFundingRatePerInterval: v }), SOL), BAD, String(v));
  }
  const m: J = market();
  delete m.maxFundingRatePerInterval;
  assert.throws(() => parsePhoenixMarket(m, SOL), BAD);
});

// ---------------------------------------------------------------- L-9: duplicate JSON member names

const scans = (text: string) => {
  try {
    scanPhoenixJson(text);
    return true;
  } catch (e) {
    assert.ok(BAD(e), `non-502 scanner error for ${JSON.stringify(text)}: ${String(e)}`);
    return false;
  }
};
const parses = (text: string) => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};
const readText = (text: string) => phoenixReader({ fetchImpl: fake(() => new Response(text, { status: 200 })).fetchImpl, solSymbol: SOL });

test("L-9: a duplicated member name fails the whole body before JSON.parse can collapse it", async () => {
  const text = JSON.stringify(state());
  const hide = text.replace(/("positions":\[\{"symbol":"SOL-PERP".*?\}\]),"orders"/, '$1,"positions":[],"orders"');
  const early = text.replace('"positions":[{"symbol":"SOL-PERP"', '"positions":[],"positions":[{"symbol":"SOL-PERP"');
  assert.notEqual(hide, text);
  assert.notEqual(early, text);
  for (const t of [hide, early]) {
    assert.ok(parses(t)); // JSON.parse alone would silently keep one of them
    await assert.rejects(readText(t).traderState(WALLET), BAD);
  }
  // The undamaged body still reads.
  assert.deepEqual(await readText(text).traderState(WALLET), state());
});

test("L-9: names are compared after decoding escapes, per object", () => {
  const dups = [
    '{"a":1,"a":2}',
    '{"a":1,"\\u0061":2}',
    '{"\\u0041":1,"A":2}',
    '{"\\u00e9":1,"\u00e9":2}',
    '{"\\ud83d\\ude00":1,"\ud83d\ude00":2}',
    '{"a/b":1,"a\\/b":2}',
    '{"\\n":1,"\\u000a":2}',
    '{"\\"":1,"\\u0022":2}',
    '{"\\\\":1,"\\u005c":2}',
    '{"":1,"":2}',
    '{"x":{"a":1,"b":{"c":[{"d":1,"d":2}]}}}',
    '[{"a":1},{"a":1,"b":2,"a":3}]',
    '{"__proto__":1,"__proto__":2}',
  ];
  for (const t of dups) {
    assert.ok(parses(t), t);
    assert.equal(scans(t), false, t);
  }
  const fine = [
    '[{"a":1},{"a":2}]',
    '{"a":{"a":{"a":1}}}',
    '{"s":"\\"a\\":1,\\"a\\":2"}',
    '{"a":"a","b":["a","a"]}',
    '{"a":1,"A":2,"a ":3," a":4}',
    '{"\\u00e9":1,"e\\u0301":2}',
    '{"\\ud83d":1,"\\ude00":2}',
    '{"x":{"a":1},"y":{"a":1}}',
    '{}',
    '[]',
    ' \t\r\n{"a" : [ 1 , -0.5e-3 , true , false , null , "" ] }\n',
    '"lonely string"',
    '0',
    '-1.25E+10',
  ];
  for (const t of fine) {
    assert.ok(parses(t), t);
    assert.equal(scans(t), true, t);
  }
});

test("L-9: the scanner itself never accepts invalid JSON, trailing data or excess depth", () => {
  const invalid = [
    "", " ", "{} x", "{}{}", "[] []", '{"a":1,}', "[1,]", "[,1]", "{'a':1}", '{"a" 1}', '{"a":}', '{a:1}', '{"a":1 "b":2}',
    "01", "-01", "1.", ".5", "+1", "-", "1e", "1e+", "0x10", "NaN", "Infinity", "-Infinity", "tru", "nul", "falsey", "True",
    '"\u0001"', '"a\tb"', '"\\x"', '"\\u12"', '"\\u12g4"', '"abc', '"\\"', "[", "{", "]", "}", '{"a"', '{"a":', "[1", "[1,",
    "\uFEFF{}", "\u00a0{}", "/* c */{}", "{}//", "{}\u0000", "\u2028[]",
  ];
  for (const t of invalid) {
    assert.equal(parses(t), false, `fixture must be invalid: ${JSON.stringify(t)}`);
    assert.equal(scans(t), false, JSON.stringify(t));
  }
  // Depth: exactly MAX_JSON_DEPTH nested containers is fine, one more is a bad body.
  assert.equal(MAX_JSON_DEPTH, 32);
  for (const [open, close] of [["[", "]"], ['{"k":', "}"]]) {
    const nest = (d: number) => open.repeat(d) + "0" + close.repeat(d);
    assert.equal(scans(nest(MAX_JSON_DEPTH)), true, open);
    assert.equal(scans(nest(MAX_JSON_DEPTH + 1)), false, open);
  }
  // Mixed nesting just under and over the cap.
  const mixed = (d: number) => Array.from({ length: d }, (_, i) => (i % 2 ? "[" : '{"k":')).join("") + "1" + Array.from({ length: d }, (_, i) => (i % 2 ? "]" : "}")).reverse().join("");
  assert.equal(scans(mixed(MAX_JSON_DEPTH)), true);
  assert.equal(scans(mixed(MAX_JSON_DEPTH + 1)), false);
  // A 256 KiB nesting bomb fails fast as a bad body, not a stack overflow.
  assert.equal(scans("[".repeat(PHOENIX_MAX_BYTES)), false);
});

test("L-9: single-character mutations: the scanner agrees with JSON.parse on validity", () => {
  // Keys of distinct lengths, so no single edit can create a duplicate name.
  const base = '{"k1":[1,-2.5e3,true],"k22":{"s":"x\\u00e9\\n","n":null},"k333":"v"}';
  assert.equal(scans(base), true);
  const alphabet = ['"', "\\", "{", "}", "[", "]", ":", ",", " ", "0", "1", "-", ".", "e", "u", "a", "\u0001"];
  let checked = 0;
  for (let i = 0; i <= base.length; i++) {
    const variants = [base.slice(0, i) + base.slice(i + 1), ...alphabet.map((c) => base.slice(0, i) + c + base.slice(i))];
    for (const t of variants) {
      assert.equal(scans(t), parses(t), JSON.stringify(t));
      checked += 1;
    }
  }
  assert.ok(checked > 1000);
});

test("L-9: reader errors from the scanner are 502, and a body at the byte cap still scans", async () => {
  for (const t of ['{"a":1,"a":2}', "[".repeat(MAX_JSON_DEPTH + 1) + "]".repeat(MAX_JSON_DEPTH + 1), "{} {}"]) {
    await assert.rejects(readText(t).market(), BAD, t);
  }
  const pad = PHOENIX_MAX_BYTES - JSON.stringify({ p: "" }).length;
  const exact = JSON.stringify({ p: "\"".repeat(0) + "x".repeat(pad) });
  assert.equal(new TextEncoder().encode(exact).byteLength, PHOENIX_MAX_BYTES);
  assert.equal(((await readText(exact).market()) as J).p.length, pad);
});

// ---------------------------------------------------------------- PHX-NUM-1: raw TokenAmount lexemes
//
// JSON.parse turns 0.99999999999999999999 into 1 and 1e-400 into 0 before any
// typed check can run. These bodies are therefore written as RAW TEXT (a
// JSON.stringify'd synthetic body with one placeholder replaced by literal
// JSON), served through the injected fake fetch, and parsed from what the
// reader returns. A typed parseTraderState(object) call cannot see the lexeme.

/** Replace each "__KEY__" string placeholder in JSON.stringify(body) with raw JSON text. */
const splice = (body: unknown, raw: Record<string, string>) => {
  let text = JSON.stringify(body);
  for (const [k, v] of Object.entries(raw)) {
    const slot = `"__${k}__"`;
    assert.equal(text.split(slot).length, 2, slot);
    text = text.replace(slot, () => v);
  }
  return text;
};
/** The tokenized lone long with margin.unrealizedPnl (or a per-market field) as raw text. */
const rawPnl = (raw: string) => splice(mut((b) => (subs(b)[1].margin.unrealizedPnl = "__PNL__"), tokenized()), { PNL: raw });
const rawPerMarket = (k: string, raw: string) => splice(mut((b) => (subs(b)[1].margin.positions[SOL][k] = "__PM__"), tokenized()), { PM: raw });
const tokenText = (value: string, decimals: string, ui: string) => `{"value":${value},"decimals":${decimals},"ui":${JSON.stringify(ui)}}`;
const readTrader = async (text: string) => parseTraderState(await readText(text).traderState(WALLET), WALLET);
const readPnl = async (raw: string) => (await readTrader(rawPnl(raw))).subaccounts[1].margin.subaccountUnrealizedPnlUsd;
/** 200 with the ui text, or the 502 code. Any other error is a test failure. */
const outcome = async (raw: string): Promise<string> => {
  try {
    return `200:${await readPnl(raw)}`;
  } catch (e) {
    assert.ok(BAD(e), `non-502 error for ${raw}: ${String(e)}`);
    return "502";
  }
};

test("PHX-NUM-1: the parent's nine raw cases through injected reader -> parser: integral forms read, rounded fractions are 502", async () => {
  // Unchanged from the parent decision (PARENT_NUMERIC_DECISION.json exactCases).
  const cases: [string, string][] = [
    ['{"value":1,"decimals":0,"ui":"1"}', "200:1"],
    ['{"value":1e3,"decimals":0,"ui":"1000"}', "200:1000"],
    ['{"value":1.0,"decimals":0,"ui":"1"}', "200:1"],
    ['{"value":0.99999999999999999999,"decimals":0,"ui":"1"}', "502"],
    ['{"value":1.00000000000000000001,"decimals":0,"ui":"1"}', "502"],
    ['{"value":-0.99999999999999999999,"decimals":0,"ui":"-1"}', "502"],
    ['{"value":9007199254740991.1,"decimals":6,"ui":"9007199254.740991"}', "502"],
    ['{"value":1e-400,"decimals":6,"ui":"0"}', "502"],
    ['{"value":1,"decimals":6.0000000000000000001,"ui":"0.000001"}', "502"],
  ];
  for (const [raw, want] of cases) assert.equal(await outcome(raw), want, raw);
  // Why the reader path is required: the lossy object alone is indistinguishable from an integer.
  assert.equal(JSON.parse(rawPnl(cases[3][0])).snapshot.subaccounts[1].margin.unrealizedPnl.value, 1);
});

test("PHX-NUM-1: every exact integral spelling of value and decimals still reads, with exact ui equality", async () => {
  const accept: [string, string, string][] = [
    // value spellings of 1 at decimals 0
    ...["1", "1.0", "1.000000000000000000000000000000", "1e0", "1E0", "1e+0", "1e-0", "10e-1", "100e-2", "0.1e1", "0.001e3", "1000000e-6", "1" + "0".repeat(400) + "e-400", "0." + "0".repeat(399) + "1e400", "1e" + "0".repeat(1000) + "0"].map((v): [string, string, string] => [v, "0", "1"]),
    ["1e3", "0", "1000"],
    ["1E+3", "0", "1000"],
    ["1e" + "0".repeat(5000) + "3", "0", "1000"],
    ["-12750000", "6", "-12.75"],
    ["-1.275e7", "6", "-12.75"],
    ["-127500000000e-4", "6", "-12.750000"],
    // decimals spellings
    ["1", "6.0", "0.000001"],
    ["1", "6e0", "0.000001"],
    ["1", "60e-1", "0.000001"],
    ["1", "0.6e1", "0.000001"],
    ["1", "-2.0", "100"],
    ["1", "-0.2e1", "100"],
    // safe-integer and i8 boundaries, exactly
    ["9007199254740991", "6", "9007199254.740991"],
    ["9007199254740991.000", "6", "9007199254.740991"],
    ["9.007199254740991e15", "6", "9007199254.740991"],
    ["90071992547409910e-1", "6", "9007199254.740991"],
    ["-9007199254740991", "6", "-9007199254.740991"],
    ["0", "127", "0"],
    ["0", "127.0", "0"],
    ["0", "1.27e2", "0"],
    ["0", "-128", "0"],
    ["0", "-1.28e2", "0"],
    // zero forms of value (positive zero only) and of decimals (either sign, unchanged policy)
    ["0", "6", "0"],
    ["0.0", "6", "0"],
    ["0", "6", "0.000000"],
    ["0e0", "0", "0"],
    ["0E+999999999999999999999999", "0", "0"],
    ["0.000e-" + "9".repeat(5000), "6", "0"],
    ["1", "0", "1"],
    ["1", "-0", "1"],
    ["1", "-0.0", "1"],
    ["1", "-0e7", "1"],
  ];
  // dec() normalises any zero text to "0"; every other ui comes back verbatim.
  for (const [v, d, ui] of accept) assert.equal(await outcome(tokenText(v, d, ui)), `200:${/^[0.]+$/.test(ui) ? "0" : ui}`, `${v.slice(0, 40)} ${d.slice(0, 40)}`);
});

test("PHX-NUM-1: non-integral, underflowing or unsafe raw value/decimals lexemes are 502 even when JS rounds them to a valid integer", async () => {
  const reject: [string, string, string][] = [
    // value rounds to a safe integer
    ["0.99999999999999999999", "0", "1"],
    ["1.00000000000000000001", "0", "1"],
    ["-0.99999999999999999999", "0", "-1"],
    ["12750000.000000000001", "6", "12.75"],
    ["-12749999.9999999999999", "6", "-12.75"],
    ["1.0000000000000000000000000000000000001e3", "0", "1000"],
    ["999.99999999999999999e0", "0", "1000"],
    ["1" + "0".repeat(400) + "1e-401", "0", "1"],
    // value near the safe-integer boundary
    ["9007199254740991.1", "6", "9007199254.740991"],
    ["9007199254740991.4", "6", "9007199254.740991"],
    ["9007199254740990.9999999999999", "6", "9007199254.740991"],
    ["9007199254740991.0000000000000001", "6", "9007199254.740991"],
    ["-9007199254740991.1", "6", "-9007199254.740991"],
    ["9007199254740992", "6", "9007199254.740992"],
    ["9007199254740993", "6", "9007199254.740993"],
    ["9.007199254740992e15", "6", "9007199254.740992"],
    ["1e16", "0", "10000000000000000"],
    // value non-zero but underflows, or is a huge exponent
    ["1e-400", "6", "0"],
    ["1e-" + "9".repeat(5000), "6", "0"],
    ["-1e-400", "6", "0"],
    ["0.5e-" + "1".repeat(30), "0", "0"],
    ["1e400", "0", "1"],
    ["1e" + "9".repeat(5000), "0", "1"],
    // value negative zero (unchanged policy)
    ["-0", "6", "0"],
    ["-0.0", "6", "0"],
    ["-0e5", "6", "0"],
    ["-0e-" + "9".repeat(50), "6", "0"],
    // decimals rounds or underflows to an i8 integer
    ["1", "6.0000000000000000001", "0.000001"],
    ["1", "5.99999999999999999999", "0.000001"],
    ["1", "6e-400", "1"],
    ["1", "1e-" + "9".repeat(5000), "1"],
    ["0", "127.00000000000000000001", "0"],
    ["0", "126.99999999999999999999", "0"],
    ["0", "-128.0000000000000000001", "0"],
    ["0", "-127.99999999999999999999", "0"],
    ["0", "128", "0"],
    ["0", "-129", "0"],
    ["0", "1.28e2", "0"],
    ["0", "1e" + "9".repeat(5000), "0"],
    // guards that were already 502 before the fix
    ["1.5", "0", "1.5"],
    ["1", "0.5", "1"],
  ];
  for (const [v, d, ui] of reject) assert.equal(await outcome(tokenText(v, d, ui)), "502", `${v.slice(0, 40)} ${d.slice(0, 40)}`);
});

test("PHX-NUM-1: key order, escaped member names, whitespace and per-market nesting do not hide the raw lexeme", async () => {
  const lossy = "0.99999999999999999999";
  const spellings = (value: string, decimals: string) => [
    `{"value":${value},"decimals":${decimals},"ui":"1"}`,
    `{"ui":"1","value":${value},"decimals":${decimals}}`,
    `{"decimals":${decimals},"ui":"1","value":${value}}`,
    `{"ui":"1","decimals":${decimals},"value":${value}}`,
    `{"v\\u0061lue":${value},"decimals":${decimals},"ui":"1"}`,
    `{"\\u0076\\u0061\\u006c\\u0075\\u0065":${value},"d\\u0065cimals":${decimals},"\\u0075i":"1"}`,
    `{ "value" :\n\t${value} ,\r\n "decimals" : ${decimals} , "ui" : "1" }`,
  ];
  for (const raw of spellings("1.0", "0e0")) assert.equal(await outcome(raw), "200:1", raw);
  for (const raw of [...spellings(lossy, "0"), ...spellings("1", "0.00000000000000000001")]) assert.equal(await outcome(raw), "502", raw);
  // Per-market margin (one level deeper) and the -1 liquidation sentinel.
  const pm = async (k: string, raw: string) => (await readTrader(rawPerMarket(k, raw))).subaccounts[1].positions[0];
  assert.equal((await pm("positionValue", tokenText("1.42315e9", "6", "1423.15"))).sizeUsd, "1423.15");
  assert.equal((await pm("liquidationPrice", tokenText("-1000000.0", "6", "-1.000000"))).liquidation, "no_boundary");
  await assert.rejects(pm("positionValue", tokenText("1423150000.0000000000001", "6", "1423.15")), BAD);
  await assert.rejects(pm("liquidationPrice", tokenText("-999999.99999999999999", "6", "-1")), BAD);
  await assert.rejects(pm("backstopMargin", tokenText("3557", "2.00000000000000000001", "35.57")), BAD);
  // Subaccount 0 (cross) margin as well, not only the row under test.
  const sub0 = splice(mut((b) => (subs(b)[0].margin.portfolioValue = "__PV__"), tokenized()), { PV: tokenText("23775.000000000000000001", "2", "237.75") });
  await assert.rejects(readTrader(sub0), BAD);
});

test("PHX-NUM-1: finite f64 fields and generic JSON fractions are untouched; the scanner stays grammar-only", async () => {
  const lossy = "0.99999999999999999999";
  // Trader-state f64 multipliers and an unrelated object that merely uses value/decimals names.
  const withF64 = mut((b) => {
    b.snapshot.makerFeeOverrideMultiplier = "__MK__";
    b.snapshot.takerFeeOverrideMultiplier = "__TK__";
    subs(b)[0].extra = "__X__";
  }, tokenized());
  const t = splice(withF64, {
    MK: lossy,
    TK: "1.00000000000000000001e-300",
    X: `{"value":${lossy},"decimals":6.5,"ui":"x","nested":{"value":1e-400}}`,
  });
  assert.equal((await readTrader(t)).subaccounts[1].positions[0].sizeUsd, "1423.15");
  // Market f64s through the same reader.
  const m = splice(market({ takerFee: "__TF__", maxFundingRatePerInterval: "__MF__", leverageTiers: [{ maxLeverage: "__ML__", maxSizeBaseLots: 1_000_000, limitOrderRiskFactor: 60 }] }), { TF: "0.30000000000000004", MF: lossy, ML: "19.99999999999999999999" });
  assert.deepEqual(parsePhoenixMarket(await readText(m).market(), SOL), { symbol: SOL, baseLotsDecimals: 3, marketStatus: "active", isolatedOnly: false });
  // Mark price: a valid double, still String(double).
  const mk = splice(mark({ price: "__P__", slot: 312_000_129 }), { P: "142.31000000000000001" });
  assert.equal(parsePhoenixMark(await readText(mk).markPrice(), SOL).priceUsd, "142.31");
  // A generic body with TokenAmount-looking fractions reads as plain JSON.
  const generic = `{"value":${lossy},"decimals":6.0000000000000000001,"ui":"1","a":[{"value":1e-400}]}`;
  assert.equal(scans(generic), true);
  assert.deepEqual(await readText(generic).market(), { value: 1, decimals: 6, ui: "1", a: [{ value: 0 }] });
});

test("PHX-NUM-1: duplicates, malformed numbers, depth and the byte cap behave as before around raw TokenAmounts", async () => {
  const dupOrBad = [
    '{"value":1,"value":1.0,"decimals":0,"ui":"1"}',
    '{"value":1,"v\\u0061lue":0.99999999999999999999,"decimals":0,"ui":"1"}',
    '{"decimals":0,"value":1,"ui":"1","decim\\u0061ls":0}',
    '{"value":1.,"decimals":0,"ui":"1"}',
    '{"value":01,"decimals":0,"ui":"1"}',
    '{"value":+1,"decimals":0,"ui":"1"}',
    '{"value":.5,"decimals":0,"ui":"1"}',
    '{"value":1e,"decimals":0,"ui":"1"}',
    '{"value":1.0e+,"decimals":0,"ui":"1"}',
    '{"value":-,"decimals":0,"ui":"1"}',
    '{"value":1,"decimals":0,"ui":"1"',
  ];
  for (const raw of dupOrBad) await assert.rejects(readText(rawPnl(raw)).traderState(WALLET), BAD, raw);
  // Depth: the margin TokenAmount sits well inside the cap; the body's own depth rule is unchanged.
  const ok = tokenText("1.0", "0", "1");
  const deep = (d: number) => splice({ ...JSON.parse(rawPnl('"__T__"')), deep: "__D__" }, { T: ok, D: "[".repeat(d) + "0" + "]".repeat(d) });
  assert.equal((await readTrader(deep(MAX_JSON_DEPTH - 1))).subaccounts[1].margin.subaccountUnrealizedPnlUsd, "1");
  await assert.rejects(readText(deep(MAX_JSON_DEPTH)).traderState(WALLET), BAD);
  // Byte cap: exactly at the cap reads (and still checks the lexeme); one byte more is 502.
  const capped = (raw: string, extra: number) => {
    const base = rawPnl(raw);
    const fill = PHOENIX_MAX_BYTES - new TextEncoder().encode(base).byteLength - ',"pad":""'.length + extra;
    return base.slice(0, -1) + ',"pad":"' + "x".repeat(fill) + '"}';
  };
  assert.equal(new TextEncoder().encode(capped(ok, 0)).byteLength, PHOENIX_MAX_BYTES);
  assert.equal((await readTrader(capped(ok, 0))).subaccounts[1].margin.subaccountUnrealizedPnlUsd, "1");
  await assert.rejects(readTrader(capped(tokenText("0.99999999999999999999", "0", "1"), 0)), BAD);
  await assert.rejects(readText(capped(ok, 1)).traderState(WALLET), BAD);
  // A 200k-digit exponent is bounded work, not a 10^n allocation.
  const huge = tokenText("1e-" + "7".repeat(200_000), "0", "0");
  const started = performance.now();
  await assert.rejects(readTrader(rawPnl(huge)), BAD);
  assert.equal(await outcome(tokenText("1" + "0".repeat(100_000) + "e-100000", "0", "1")), "200:1");
  // A long interior run of zeros (1.000…0001) is linear work, and not an integer.
  assert.equal(await outcome(tokenText("1" + "0".repeat(120_000) + "1e-120001", "0", "1")), "502");
  assert.ok(performance.now() - started < 2_000);
});

test("PHX-NUM-1: the reader's lexeme evidence travels with the parsed object, and a changed number fails closed", async () => {
  const data = (await readText(rawPnl(tokenText("1.0", "0", "1"))).traderState(WALLET)) as J;
  assert.equal(parseTraderState(data, WALLET).subaccounts[1].margin.subaccountUnrealizedPnlUsd, "1");
  const swapped = data.snapshot.subaccounts[1].margin.unrealizedPnl;
  swapped.value = 2;
  swapped.ui = "2";
  assert.throws(() => parseTraderState(data, WALLET), BAD);
  // The SDK REST fixture bytes served raw read exactly as the typed fixture does.
  const bytes = sdkFixtureBytes().toString("utf8");
  assert.equal(bytes.split('"AUTHORITY"').length, 2);
  const viaReader = await readTrader(bytes.replace('"AUTHORITY"', JSON.stringify(WALLET)));
  assert.deepEqual(viaReader, parseTraderState(sdkFixture(), WALLET));
});
