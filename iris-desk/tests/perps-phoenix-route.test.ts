// Phoenix v2 route: the real Worker /v1/perp → Phoenix service → the accepted
// phoenixReader (fed by an IN-MEMORY fake HTTP transport) → the accepted
// parser/classifier → the v2 envelope. Every body is SYNTHETIC (see
// tests/phoenix-synthetic.ts) or the archived SDK fixture with only its
// placeholder authority substituted in memory. Nothing calls Phoenix, and the
// SOL-PERP symbol is a fixture pin, never proof of the live symbol.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  phoenixPerpsFor,
  PHOENIX_PERPS_ALL_PER_MIN,
  PHOENIX_PERPS_PER_MIN,
  PHOENIX_PERPS_SCHEMA_VERSION,
  setPhoenixConsent,
  type PhoenixPerpsReport,
} from "../src/perps-phoenix-service.ts";
import { PHOENIX_ORIGIN, PHOENIX_REASONS } from "../src/perps-phoenix.ts";
import { perpsConsentKey, phoenixPerpsConsentKey, SeekerError } from "../src/seeker.ts";
import { sha256Hex } from "../src/auth.ts";
import worker from "../src/worker.ts";
import { assembleBoard } from "../src/board.ts";
import { fakeMint, HOLDER, landSignIn, mem, NOW, ORIGIN, prepareSession, seedSession, SGT, type MemStore } from "./support.ts";
import { denyGlobalFetch, escrow, fakeHttp, isolatedLong, margin, mark, market, order, pos, posMargin, sdkFixtureText, SOL, spline, spot, state, sub, tp, type Answer, type J } from "./phoenix-synthetic.ts";

const THIEF = "ThiefWa11etAddress11111111111111111111111111";
const ON = { PERPS_ENABLED: "true" };
const GRANT = { granted: true, venue: "phoenix" };
type Http = ReturnType<typeof fakeHttp>;

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e instanceof SeekerError ? `${e.status}:${e.code}` : `other:${String(e)}`;
  }
  return "no-throw";
};

// Typed loosely on purpose: several tests inject deliberately invalid configurations.
const cfg = (h: Http, over: J = {}): any => ({ fetchImpl: h.fetchImpl, solSymbol: SOL, wireProfile: "openapi-v1", ...over });
const http = (trader: Answer, m: Answer = { body: market() }, k: Answer = { body: mark() }) => fakeHttp({ trader, market: m, mark: k });
const ok = (trader: unknown, m: unknown = market(), k: unknown = mark()) => http({ body: trader }, { body: m }, { body: k });

async function granted(store: MemStore = mem(), mint = SGT, tag = "a") {
  const a = await seedSession(store, HOLDER, mint, tag);
  await setPhoenixConsent(ON, store, a.s, GRANT, NOW);
  return { store, a };
}
/** One read in a fresh store, so the per-device budget never interferes. */
async function readOnce(h: Http, over: J = {}) {
  const { store, a } = await granted();
  return phoenixPerpsFor({ ...ON, PERPS_PHOENIX: cfg(h, over) }, store, a.s, NOW);
}

// ---------------------------------------------------------------- envelope

test("envelope v2: exact versioned shape, whitelisted fields, null clocks, no authority, subaccount aggregates once", async () => {
  const h = ok(state(HOLDER));
  const r = await readOnce(h);
  assert.equal(PHOENIX_PERPS_SCHEMA_VERSION, 2);
  assert.deepEqual(r, {
    kind: "iris_perps",
    schemaVersion: 2,
    venue: "phoenix",
    environment: "staging",
    mode: "live",
    source: { provider: "phoenix", origin: PHOENIX_ORIGIN, symbolPin: SOL, symbolPinVerified: false },
    observedAt: "2026-11-23T22:00:00Z",
    sourceAt: null,
    liveScenarioEnabled: false,
    state: "positions",
    account: { traderPdaIndex: 0, asOfSlot: 312_000_123, asOfSlotIndex: 4, snapshotVersion: 1, wireProfile: "openapi-v1" },
    hasOpenOrders: false,
    incomplete: [],
    omittedAsEmpty: [],
    inconsistent: [],
    subaccounts: [
      { subaccountIndex: 0, marginMode: "cross", collateralUsd: "250.5", unrealizedPnlUsd: "-12.75", marginStatus: "ok", marginErrorCode: null, positionCount: 0 },
      { subaccountIndex: 1, marginMode: "isolated", collateralUsd: "250.5", unrealizedPnlUsd: "-12.75", marginStatus: "ok", marginErrorCode: null, positionCount: 1 },
    ],
    positions: [
      {
        id: "1:SOL-PERP",
        subaccountIndex: 1,
        marginMode: "isolated",
        symbol: SOL,
        side: "long",
        sizeLots: "1000",
        sizeSol: "1",
        entryPriceUsd: "142.315",
        sizeUsd: "1423.15",
        liquidationPriceUsd: "118.42",
        liquidation: "reported",
        pnlUsd: null,
        leverage: null,
        supported: true,
        unsupportedReason: null,
        unsupportedReasons: [],
      },
    ],
    market: { status: "ok", errorCode: null, symbol: SOL, marketStatus: "active", baseLotsDecimals: 3, isolatedOnly: false },
    mark: { status: "ok", errorCode: null, symbol: SOL, priceUsd: "143.21", priceEncoding: "json_number", priceSlot: 312_000_129, responseSlot: 312_000_130, responseSlotIndex: 2, observedAt: null },
  } satisfies PhoenixPerpsReport);
  assert.equal(JSON.stringify(r).includes(HOLDER), false, "the full account authority never reaches the app");
  assert.deepEqual(h.calls.map((c) => c.route), ["trader", "market", "mark"]);
  assert.equal(h.calls[0].url, `${PHOENIX_ORIGIN}/v1/trader/state/${HOLDER}?traderPdaIndex=0`);
});

test("injected timestamps, slot age and mode never set sourceAt, mark time or liveScenarioEnabled", async () => {
  const trader = state(HOLDER, undefined, { sourceAt: "2026-11-23T21:59:59Z", timestamp: 1_764_000_000_000, observedAt: "2026-11-23T21:59:59Z", slot: 1 });
  const m = mark(143.21, { observedAt: "2026-11-23T21:59:59Z", timestamp: 1_764_000_000_000, mode: "live" });
  for (const now of [NOW, NOW + 1, NOW + 86_400_000]) {
    const { store, a } = await granted();
    const r = await phoenixPerpsFor({ ...ON, PERPS_PHOENIX: cfg(ok(trader, market(), m)) }, store, a.s, now);
    assert.equal(r.sourceAt, null);
    assert.equal(r.mark.observedAt, null);
    assert.equal(r.liveScenarioEnabled, false);
    assert.equal(r.account.asOfSlot, 1, "slot is provenance only");
    assert.equal(r.observedAt, new Date(Math.floor(now / 1000) * 1000).toISOString().replace(".000Z", "Z"), "desk collection time is observation only");
  }
});

// ---------------------------------------------------------------- exact reader boundary

const pnlRaw = (raw: string) => JSON.stringify(state(HOLDER)).replace('"unrealizedPnl":"-12.75"', `"unrealizedPnl":${raw}`);

test("exact reader boundary: PHX-NUM-1 rounded-fraction and underflow lexemes still reject through the route; integral forms read", async () => {
  const integral = await readOnce(http({ text: pnlRaw('{"value":1,"decimals":0,"ui":"1"}') }));
  assert.equal(integral.subaccounts[0].unrealizedPnlUsd, "1");
  const exp = await readOnce(http({ text: pnlRaw('{"value":1e3,"decimals":3,"ui":"1"}') }));
  assert.equal(exp.subaccounts[0].unrealizedPnlUsd, "1");
  for (const raw of ['{"value":0.99999999999999999999,"decimals":0,"ui":"1"}', '{"value":-0.99999999999999999999,"decimals":0,"ui":"-1"}', '{"value":1e-400,"decimals":6,"ui":"0"}', '{"value":1,"decimals":0.99999999999999999999,"ui":"0.1"}']) {
    const h = http({ text: pnlRaw(raw) });
    assert.equal(await code(readOnce(h)), "502:PHOENIX_BAD_RESPONSE", raw);
    assert.deepEqual(h.calls.map((c) => c.route), ["trader"], "a bad account body spends nothing downstream");
  }
});

test("exact reader boundary: the service hands traderState() output straight to parseTraderState (no clone, proxy, cache or serialization)", () => {
  const src = readFileSync(new URL("../src/perps-phoenix-service.ts", import.meta.url), "utf8");
  assert.match(src, /parseTraderState\(body, session\.wallet, \{ wireProfile: config\.wireProfile \}\)/);
  assert.match(src, /body = await deadline\.race\(reader\.traderState\(session\.wallet\)\)/);
  assert.doesNotMatch(src, /structuredClone|JSON\.parse\(JSON\.stringify|new Proxy|\.\.\.body|flashReader|globalThis\.fetch/);
  assert.doesNotMatch(readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8"), /flashReader|PERPS_SOURCES|perpsFor\(/, "no Flash route fallback remains");
});

// ---------------------------------------------------------------- wire profiles and the SDK fixture

test("wire profile is required and caller-pinned: default openapi-v1 omissions stay unknown; only explicit sdk-930d6004-v1 whitelists", async () => {
  for (const [over, want] of [
    [{ wireProfile: undefined }, "400:PHOENIX_BAD_REQUEST"],
    [{ wireProfile: "auto" }, "400:PHOENIX_BAD_REQUEST"],
    [{ wireProfile: "sdk" }, "400:PHOENIX_BAD_REQUEST"],
    [{ solSymbol: "BTC-PERP" }, "400:PHOENIX_BAD_REQUEST"],
    [{ solSymbol: undefined }, "400:PHOENIX_BAD_REQUEST"],
    [{ deadlineMs: 0 }, "400:PHOENIX_BAD_REQUEST"],
    [{ deadlineMs: 15_001 }, "400:PHOENIX_BAD_REQUEST"],
    [{ fetchImpl: undefined }, "503:PERPS_SOURCE_NOT_CONFIGURED"],
    [{ fetchImpl: "fetch" }, "503:PERPS_SOURCE_NOT_CONFIGURED"],
    [{ extra: true }, "400:PHOENIX_BAD_REQUEST"],
  ] as [J, string][]) {
    const h = ok(state(HOLDER));
    assert.equal(await code(readOnce(h, over)), want, JSON.stringify(over));
    assert.equal(h.calls.length, 0, "bad local configuration makes no provider call");
  }
  const omit = state(HOLDER, [isolatedLong()]);
  delete omit.snapshot.subaccounts[0].orders;
  delete omit.snapshot.subaccounts[0].splines;
  const open = await readOnce(ok(omit));
  assert.deepEqual(open.incomplete, ["subaccount:1.orders", "subaccount:1.splines"]);
  assert.deepEqual(open.omittedAsEmpty, []);
  assert.equal(open.hasOpenOrders, null, "unknown orders are never coalesced to false");
  assert.equal(open.positions[0].unsupportedReason, "incomplete_context");
  const sdk = await readOnce(ok(omit), { wireProfile: "sdk-930d6004-v1" });
  assert.equal(sdk.account.wireProfile, "sdk-930d6004-v1");
  assert.deepEqual(sdk.incomplete, []);
  assert.deepEqual(sdk.omittedAsEmpty, ["subaccount:1.orders", "subaccount:1.splines"]);
  assert.equal(sdk.hasOpenOrders, false);
  assert.equal(sdk.positions[0].supported, true);
});

test("the archived SDK fixture (exact bytes, authority substituted in memory) reads through the route under both profiles and keeps context-only subaccounts", async () => {
  for (const wireProfile of ["openapi-v1", "sdk-930d6004-v1"]) {
    const h = http({ text: sdkFixtureText(HOLDER) });
    const r = await readOnce(h, { wireProfile });
    assert.equal(r.state, "incomplete_context", wireProfile);
    assert.deepEqual(r.positions, []);
    assert.deepEqual(r.subaccounts.map((s: PhoenixPerpsReport["subaccounts"][number]) => [s.subaccountIndex, s.marginMode, s.collateralUsd, s.unrealizedPnlUsd, s.positionCount]), [[0, "cross", "1000", "10", 0], [3, "isolated", "250", "0", 0]]);
    assert.ok(r.incomplete.includes("subaccount:0.escrowRequests"), "always-serialized escrow stays unknown when absent");
    assert.equal(r.market.status, "not_requested");
    assert.equal(r.mark.status, "not_requested");
    assert.deepEqual(h.calls.map((c) => c.route), ["trader"], "no position, no market or mark spend");
    if (wireProfile === "sdk-930d6004-v1") assert.deepEqual(r.inconsistent, ["subaccount:0.margin.positions.SOL"]);
  }
});

// ---------------------------------------------------------------- account states

test("all four account states through the route; failures are errors, never empty or no_account", async () => {
  const empty = await readOnce(ok(state(HOLDER, [sub(0)])));
  assert.equal(empty.state, "empty");
  assert.equal(empty.hasOpenOrders, false);
  assert.equal(empty.subaccounts.length, 1);
  const none = await readOnce(ok(state(HOLDER, [])));
  assert.equal(none.state, "no_account");
  assert.deepEqual([none.subaccounts, none.positions, none.hasOpenOrders], [[], [], false]);
  const partial = state(HOLDER, [sub(0)]);
  delete partial.snapshot.subaccounts[0].orders;
  const inc = await readOnce(ok(partial));
  assert.equal(inc.state, "incomplete_context");
  assert.equal(inc.hasOpenOrders, null);
  for (const r of [empty, none, inc]) assert.deepEqual([r.market.status, r.mark.status], ["not_requested", "not_requested"]);
  assert.equal((await readOnce(ok(state(HOLDER)))).state, "positions");

  for (const [answer, want] of [
    [{ status: 500, text: "{}" }, "503:PHOENIX_UNAVAILABLE"],
    [{ status: 302, text: "" }, "503:PHOENIX_UNAVAILABLE"],
    [{ reject: true }, "503:PHOENIX_UNAVAILABLE"],
    [{ text: "not json" }, "502:PHOENIX_BAD_RESPONSE"],
    [{ body: { ...state(HOLDER), authority: THIEF } }, "502:PHOENIX_BAD_RESPONSE"],
    [{ body: { ...state(HOLDER), snapshot: { ...state(HOLDER).snapshot, version: 2 } } }, "502:PHOENIX_BAD_RESPONSE"],
  ] as [Answer, string][]) {
    const h = http(answer);
    assert.equal(await code(readOnce(h)), want, JSON.stringify(answer).slice(0, 80));
    assert.deepEqual(h.calls.map((c) => c.route), ["trader"]);
  }
});

// ---------------------------------------------------------------- reasons, identity, exact sizes

const lone = (over: J = {}, lots = "1000") => state(HOLDER, [sub(0), isolatedLong(lots, over)]);
const REASON_CASES: [string, () => { trader: J; m?: Answer }][] = [
  ["incomplete_context", () => { const b = lone(); delete b.snapshot.subaccounts[1].escrowRequests; return { trader: b }; }],
  ["margin_inconsistent", () => ({ trader: lone({ margin: margin({ [SOL]: posMargin({ positionValue: "-1423.15" }) }) }) })],
  ["unsupported_market", () => ({ trader: lone({ positions: [pos("BTC-PERP", "1000")], margin: margin({ "BTC-PERP": posMargin() }) }) })],
  ["market_unknown", () => ({ trader: lone(), m: { status: 500, text: "{}" } })],
  ["market_inactive", () => ({ trader: lone(), m: { body: market({ marketStatus: "paused" }) } })],
  ["missing_size", () => ({ trader: lone({ margin: margin({ [SOL]: posMargin({ positionValue: "0" }) }) }, "0") })],
  ["cross_margin", () => ({ trader: state(HOLDER, [sub(0, { positions: [pos(SOL, "1000")], margin: margin({ [SOL]: posMargin() }) })]) })],
  ["multiple_positions", () => ({ trader: state(HOLDER, [isolatedLong(), sub(2, { positions: [pos("BTC-PERP", "5")], margin: margin({ "BTC-PERP": posMargin() }) })]) })],
  ["margin_unavailable", () => ({ trader: lone({ margin: margin({}) }) })],
  ["spot_collateral", () => ({ trader: state(HOLDER, [sub(0, { spotCollaterals: [spot("SOL", "5")] }), isolatedLong()]) })],
  ["open_orders", () => ({ trader: lone({ orders: [{ symbol: SOL, orders: [order()] }] }) })],
  ["triggers", () => ({ trader: lone({ positions: [pos(SOL, "1000", { takeProfitTriggers: [tp()] })] }) })],
  ["splines", () => ({ trader: lone({ splines: [spline()] }) })],
  ["escrow", () => ({ trader: lone({ escrowRequests: [escrow()] }) })],
];

test("all 14 Phoenix reasons reach the envelope through the route, in priority order, with figures still shown", async () => {
  assert.deepEqual(REASON_CASES.map(([r]) => r), [...PHOENIX_REASONS], "one case per reason, in the accepted priority order");
  for (const [reason, build] of REASON_CASES) {
    const { trader, m } = build();
    const r = await readOnce(http({ body: trader }, m ?? { body: market() }));
    assert.ok(r.positions.length > 0, reason);
    assert.ok(r.positions.some((p) => p.unsupportedReasons.includes(reason as never)), reason);
    for (const p of r.positions) {
      assert.equal(p.supported, p.unsupportedReasons.length === 0);
      assert.equal(p.unsupportedReason, p.unsupportedReasons[0] ?? null);
      const idx = p.unsupportedReasons.map((x) => PHOENIX_REASONS.indexOf(x));
      assert.deepEqual(idx, [...idx].sort((a, b) => a - b), `${reason}: priority order`);
    }
    if (reason === "open_orders") assert.equal(r.hasOpenOrders, true);
    if (reason === "market_unknown") assert.deepEqual([r.market.status, r.market.errorCode, r.positions[0].sizeSol], ["error", "PHOENIX_UNAVAILABLE", null]);
  }
  // Highest-priority reason wins when several apply.
  const b = lone({ orders: [{ symbol: SOL, orders: [order()] }], margin: margin({ [SOL]: posMargin({ positionValue: "-1423.15" }) }) });
  const r = await readOnce(ok(b));
  assert.equal(r.positions[0].unsupportedReason, "margin_inconsistent");
  assert.deepEqual(r.positions[0].unsupportedReasons, ["margin_inconsistent", "open_orders"]);
});

test("composite IDs, hyphenated symbols, nullable side, exact signed lots and bounded decimal shifts survive the route", async () => {
  const short = await readOnce(ok(lone({}, "-1000")));
  assert.deepEqual([short.positions[0].id, short.positions[0].side, short.positions[0].sizeLots, short.positions[0].sizeSol, short.positions[0].sizeUsd], ["1:SOL-PERP", "short", "-1000", "1", "1423.15"]);
  const zero = await readOnce(ok(lone({ margin: margin({ [SOL]: posMargin({ positionValue: "0" }) }) }, "0")));
  assert.deepEqual([zero.positions[0].side, zero.positions[0].sizeLots, zero.positions[0].supported], [null, "0", false]);
  const neg = await readOnce(ok(lone({}, "7"), market({ baseLotsDecimals: -2 })));
  assert.equal(neg.positions[0].sizeSol, "700", "negative lot exponent is an exact shift");
  const frac = await readOnce(ok(lone({}, "1"), market({ baseLotsDecimals: 30 })));
  assert.equal(frac.positions[0].sizeSol, "0.000000000000000000000000000001", "30 fraction digits survive exactly");
  const huge = await readOnce(ok(lone({}, "9223372036854775807"), market({ baseLotsDecimals: 0 })));
  assert.deepEqual([huge.positions[0].sizeLots, huge.positions[0].sizeSol, huge.positions[0].unsupportedReason], ["9223372036854775807", null, "missing_size"], ">15 integer digits stay null, never rounded");
  const long30 = await readOnce(ok(lone({ positions: [pos(SOL, "1000", { entryPriceUsd: "142.123456789012345678901234567891" })] })));
  assert.equal(long30.positions[0].entryPriceUsd, "142.123456789012345678901234567891");
  const multi = await readOnce(ok(state(HOLDER, [isolatedLong(), sub(2, { positions: [pos("JITO-SOL-PERP", "5"), pos("BTC-PERP", "-3")], margin: margin({ "JITO-SOL-PERP": posMargin(), "BTC-PERP": posMargin({ positionValue: "-1" }) }) })])));
  assert.deepEqual(multi.positions.map((p) => p.id), ["1:SOL-PERP", "2:BTC-PERP", "2:JITO-SOL-PERP"]);
  assert.deepEqual(multi.subaccounts.map((s) => s.positionCount), [1, 2]);
  const liq = await readOnce(ok(lone({ margin: margin({ [SOL]: posMargin({ liquidationPrice: "-1.000000" }) }) })));
  assert.deepEqual([liq.positions[0].liquidation, liq.positions[0].liquidationPriceUsd], ["no_boundary", null], "the -1 sentinel is never a price");
});

test("partial market/mark failure keeps the account with explicit source status; never a silent healthy report", async () => {
  const noMark = await readOnce(http({ body: lone() }, { body: market() }, { status: 503, text: "{}" }));
  assert.deepEqual([noMark.state, noMark.positions[0].sizeSol, noMark.mark.status, noMark.mark.errorCode, noMark.mark.priceUsd, noMark.mark.priceSlot], ["positions", "1", "error", "PHOENIX_UNAVAILABLE", null, null]);
  const badMark = await readOnce(http({ body: lone() }, { body: market() }, { body: { nope: 1 } }));
  assert.deepEqual([badMark.mark.status, badMark.mark.errorCode], ["error", "PHOENIX_BAD_RESPONSE"]);
  const nullMark = await readOnce(ok(lone(), market(), mark(null)));
  assert.deepEqual([nullMark.mark.status, nullMark.mark.priceUsd, nullMark.mark.responseSlot], ["no_mark", null, 312_000_130]);
  const farMark = await readOnce(ok(lone(), market(), mark(1e21)));
  assert.deepEqual([farMark.mark.status, farMark.mark.priceUsd], ["out_of_range", null]);
  const badMarket = await readOnce(http({ body: lone() }, { body: market({ symbol: "SOL" }) }));
  assert.deepEqual([badMarket.market.status, badMarket.market.errorCode, badMarket.market.baseLotsDecimals, badMarket.positions[0].sizeSol, badMarket.positions[0].unsupportedReason], ["error", "PHOENIX_BAD_RESPONSE", null, null, "market_unknown"]);
  assert.equal(badMarket.mark.status, "ok", "one failed source does not hide the other");
});

// ---------------------------------------------------------------- pre-provider refusals, budgets, races

test("disabled, no consent, Flash-only consent and unconfigured source all refuse before any provider call; disabled/no-consent write nothing", async () => {
  const store = mem();
  const a = await seedSession(store);
  const h = ok(state(HOLDER));
  const g = denyGlobalFetch();
  try {
    const before = [...store.m.entries()];
    assert.equal(await code(phoenixPerpsFor({ PERPS_PHOENIX: cfg(h) }, store, a.s, NOW)), "503:PERPS_DISABLED");
    assert.equal(await code(phoenixPerpsFor({ ...ON, PERPS_PHOENIX: cfg(h) }, store, a.s, NOW)), "403:PERPS_CONSENT_REQUIRED");
    store.m.set(perpsConsentKey(SGT), JSON.stringify({ wallet: HOLDER, session: a.id, grantedAt: "2026-11-23T22:00:00Z" }));
    assert.equal(await code(phoenixPerpsFor({ ...ON, PERPS_PHOENIX: cfg(h) }, store, a.s, NOW)), "403:PERPS_CONSENT_REQUIRED", "a Flash grant never authorizes Phoenix");
    store.m.delete(perpsConsentKey(SGT));
    assert.deepEqual([...store.m.entries()], before, "no read budget or row written");
    await setPhoenixConsent(ON, store, a.s, GRANT, NOW);
    const afterGrant = [...store.m.entries()];
    assert.equal(await code(phoenixPerpsFor({ ...ON }, store, a.s, NOW)), "503:PERPS_SOURCE_NOT_CONFIGURED", "enabled but unconfigured fails clearly");
    assert.equal(await code(phoenixPerpsFor({ ...ON, PERPS_PHOENIX: null as never }, store, a.s, NOW)), "503:PERPS_SOURCE_NOT_CONFIGURED");
    assert.deepEqual([...store.m.entries()], afterGrant, "bad configuration spends no budget");
    assert.equal(h.calls.length, 0);
    assert.equal(g.state.calls, 0, "never the global fetch");
  } finally {
    g.restore();
  }
});

test("per-device 2/min and desk-wide 6/min budgets are counted before the read; limited reads make no provider call", async () => {
  assert.deepEqual([PHOENIX_PERPS_PER_MIN, PHOENIX_PERPS_ALL_PER_MIN], [2, 6]);
  const { store, a } = await granted();
  const h = ok(state(HOLDER));
  const e = { ...ON, PERPS_PHOENIX: cfg(h) };
  await phoenixPerpsFor(e, store, a.s, NOW);
  await phoenixPerpsFor(e, store, a.s, NOW);
  assert.equal(await code(phoenixPerpsFor(e, store, a.s, NOW)), "429:RATE_LIMITED");
  assert.equal(h.count("trader"), 2);
  assert.ok(await phoenixPerpsFor(e, store, a.s, NOW + 60_000), "the next minute is a new window");

  const g = mem();
  const h2 = ok(state(HOLDER));
  let okN = 0;
  let limited = 0;
  for (let i = 0; i < 8; i += 1) {
    const { a: p } = await granted(g, fakeMint("Sgt", i), `g${i}`);
    const r = await code(phoenixPerpsFor({ ...ON, PERPS_PHOENIX: cfg(h2) }, g, p.s, NOW));
    if (r === "no-throw") okN += 1;
    else if (r === "429:RATE_LIMITED") limited += 1;
  }
  assert.deepEqual([okN, limited], [6, 2]);
  assert.equal(h2.count("trader"), 6);
});

test("concurrent reads from one device: exactly the budget proceeds, each result independent", async () => {
  const { store, a } = await granted();
  const h = ok(state(HOLDER));
  const e = { ...ON, PERPS_PHOENIX: cfg(h) };
  const results = await Promise.all([0, 1, 2].map(() => code(phoenixPerpsFor(e, store, a.s, NOW))));
  assert.deepEqual(results.sort(), ["429:RATE_LIMITED", "no-throw", "no-throw"]);
  assert.equal(h.count("trader"), 2);
  assert.equal(h.count("market"), 2);
});

test("consent is rechecked before the market/mark spend and before return; a withdrawal or new sign-in drops the result", async () => {
  {
    const { store, a } = await granted();
    const h = fakeHttp({ trader: () => (store.m.delete(phoenixPerpsConsentKey(SGT)), { body: lone() }), market: { body: market() }, mark: { body: mark() } });
    assert.equal(await code(phoenixPerpsFor({ ...ON, PERPS_PHOENIX: cfg(h) }, store, a.s, NOW)), "403:PERPS_CONSENT_REQUIRED");
    assert.deepEqual(h.calls.map((c) => c.route), ["trader"], "no downstream spend after a withdrawal");
  }
  {
    const { store, a } = await granted();
    const b = await prepareSession(HOLDER, SGT, "b");
    const h = fakeHttp({ trader: { body: lone() }, market: { body: market() }, mark: () => (landSignIn(store, b), { body: mark() }) });
    assert.equal(await code(phoenixPerpsFor({ ...ON, PERPS_PHOENIX: cfg(h) }, store, a.s, NOW)), "403:PERPS_CONSENT_REQUIRED", "a late result cannot reach a newer session");
  }
  {
    const { store, a } = await granted();
    const h = fakeHttp({ trader: () => (store.m.delete(phoenixPerpsConsentKey(SGT)), { body: state(HOLDER, [sub(0)]) }) });
    assert.equal(await code(phoenixPerpsFor({ ...ON, PERPS_PHOENIX: cfg(h) }, store, a.s, NOW)), "403:PERPS_CONSENT_REQUIRED", "an empty account is rechecked before return too");
  }
});

// ---------------------------------------------------------------- HTTP

function env(store: MemStore, extra: Record<string, unknown> = {}) {
  store.m.set("board:v2", JSON.stringify(assembleBoard({} as any, NOW, [])));
  return { BOARD: store, SIWS_SECRET: "test-secret-0123456789abcdef0123456789abcdef", ...extra } as any;
}
const call = (e: any, path: string, init: RequestInit = {}) => worker.fetch(new Request(`${ORIGIN}${path}`, init), e, {} as any);
const consent = (e: any, auth: Record<string, string>, body: unknown) =>
  call(e, "/v1/perp/consent", { method: "POST", body: JSON.stringify(body), headers: { ...auth, "content-type": "application/json" } });

test("HTTP: /v1/perp is off by default (503 PERPS_DISABLED) with no read, no write and a legacy Flash seam ignored", async () => {
  const store = mem();
  const h = ok(state(HOLDER));
  const flashCalls: string[] = [];
  const e = env(store, { PERPS_PHOENIX: cfg(h), PERPS_SOURCES: { owner: async () => void flashCalls.push("o"), solPrice: async () => void flashCalls.push("p") } });
  const a = await seedSession(store);
  const before = [...store.m.entries()];
  const r = await call(e, "/v1/perp", { headers: a.auth });
  assert.equal(r.status, 503);
  assert.equal(((await r.json()) as any).error, "PERPS_DISABLED");
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.deepEqual([...store.m.entries()], before);
  assert.equal(h.calls.length, 0);
  assert.deepEqual(flashCalls, []);
});

test("HTTP: enabled with consent but no Phoenix configuration fails clearly with no outbound call and no Flash fallback", async () => {
  const store = mem();
  const flashCalls: string[] = [];
  const e = env(store, { ...ON, PERPS_SOURCES: { owner: async () => void flashCalls.push("o"), solPrice: async () => void flashCalls.push("p") } });
  const a = await seedSession(store);
  assert.equal((await consent(e, a.auth, GRANT)).status, 200);
  const g = denyGlobalFetch();
  try {
    const r = await call(e, "/v1/perp", { headers: a.auth });
    assert.equal(r.status, 503);
    assert.equal(((await r.json()) as any).error, "PERPS_SOURCE_NOT_CONFIGURED");
    assert.equal(g.state.calls, 0, "no global fetch fallback");
    assert.deepEqual(flashCalls, [], "no alternate-venue fallback");
  } finally {
    g.restore();
  }
});

test("HTTP: Seeker only; testers and strangers are refused before any work", async () => {
  const store = mem();
  const h = ok(state(HOLDER));
  const tok = "iris_test_tok_abcdefghijklmnopqrstuvwxyz012345";
  const e = env(store, { TESTER_TOKEN_HASHES: await sha256Hex(tok), ...ON, PERPS_PHOENIX: cfg(h) });
  assert.equal((await call(e, "/v1/perp")).status, 401);
  const t = await call(e, "/v1/perp", { headers: { authorization: `Bearer ${tok}` } });
  assert.equal(t.status, 403);
  assert.equal(((await t.json()) as any).error, "SEEKER_ONLY");
  assert.equal((await call(e, "/v1/perp", { method: "POST", headers: { authorization: `Bearer ${tok}` } })).status, 405);
  assert.equal(h.calls.length, 0);
});

test("HTTP: opt in → read only the session wallet (query/header owner ignored) → opt out → refused; no address or amount in logs, store or report", async () => {
  const store = mem();
  const h = ok(state(HOLDER));
  const e = env(store, { ...ON, PERPS_PHOENIX: cfg(h) });
  const a = await seedSession(store);
  const none = await call(e, "/v1/perp", { headers: a.auth });
  assert.equal(none.status, 403);
  assert.equal(((await none.json()) as any).error, "PERPS_CONSENT_REQUIRED");
  assert.equal(h.calls.length, 0);
  assert.deepEqual(await (await consent(e, a.auth, GRANT)).json(), { perpsConsent: true, venue: "phoenix" });

  const logs: string[] = [];
  const orig = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = (...xs: unknown[]) => void logs.push(xs.map(String).join(" "));
  const g = denyGlobalFetch();
  let r: Response;
  try {
    r = await call(e, `/v1/perp?owner=${THIEF}&wallet=${THIEF}`, { headers: { ...a.auth, "x-wallet": THIEF } });
  } finally {
    Object.assign(console, orig);
    g.restore();
  }
  assert.equal(r.status, 200, await r.clone().text());
  assert.equal(g.state.calls, 0);
  const report = (await r.json()) as PhoenixPerpsReport;
  assert.equal(report.venue, "phoenix");
  assert.equal(report.schemaVersion, 2);
  assert.equal(report.positions[0].sizeUsd, "1423.15");
  assert.ok(h.calls.every((c) => !c.url.includes(THIEF)) && h.calls[0].url.includes(HOLDER), "only the session wallet is read");
  const text = JSON.stringify(report);
  assert.equal(text.includes(THIEF) || text.includes(HOLDER), false, "the report echoes no wallet");
  const logText = logs.join("\n");
  for (const needle of [HOLDER, "1423.15", "SOL-PERP", "250.5"]) assert.equal(logText.includes(needle), false, `logs never carry ${needle}`);
  assert.ok(logs.some((l) => l.includes('"perps_read"')), "timing log only");
  assert.equal([...store.m.values()].some((v) => v.includes("1423.15") || v.includes("142.315")), false, "positions are never stored");

  assert.deepEqual(await (await consent(e, a.auth, { granted: false, venue: "phoenix" })).json(), { perpsConsent: false, venue: "phoenix" });
  assert.equal((await call(e, "/v1/perp", { headers: a.auth })).status, 403);
  const n = h.calls.length;
  assert.equal((await call(e, "/v1/auth/signout", { method: "POST", headers: a.auth })).status, 200);
  assert.equal((await call(e, "/v1/perp", { headers: a.auth })).status, 401, "a replayed bearer after sign-out cannot read");
  assert.equal(h.calls.length, n);
});

test("HTTP: provider failures keep their status (503/502); local bad configuration is 400; none is reported as empty", async () => {
  for (const [answer, status, error] of [
    [{ status: 500, text: "{}" }, 503, "PHOENIX_UNAVAILABLE"],
    [{ text: "{" }, 502, "PHOENIX_BAD_RESPONSE"],
  ] as [Answer, number, string][]) {
    const store = mem();
    const e = env(store, { ...ON, PERPS_PHOENIX: cfg(http(answer)) });
    const a = await seedSession(store);
    await consent(e, a.auth, GRANT);
    const r = await call(e, "/v1/perp", { headers: a.auth });
    assert.equal(r.status, status);
    assert.deepEqual(await r.json(), { error });
  }
  const store = mem();
  const h = ok(state(HOLDER));
  const e = env(store, { ...ON, PERPS_PHOENIX: cfg(h, { solSymbol: "ETH-PERP" }) });
  const a = await seedSession(store);
  await consent(e, a.auth, GRANT);
  const r = await call(e, "/v1/perp", { headers: a.auth });
  assert.equal(r.status, 400);
  assert.deepEqual(await r.json(), { error: "PHOENIX_BAD_REQUEST" });
  assert.equal(h.calls.length, 0);
});
