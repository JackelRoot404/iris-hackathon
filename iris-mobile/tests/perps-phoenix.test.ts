// Phoenix schema-v2 envelope: the app's strict validator, the synthetic
// Phoenix-shaped demo, the demo-only scenario and the venue-bound consent
// parsers. All values are SYNTHETIC; nothing here is a Phoenix capture.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  demoPhoenixPerps,
  demoPhoenixScenario,
  MAX_INCONSISTENT_PATHS,
  MAX_OMISSION_PATHS,
  MAX_OMITTED_AS_EMPTY_PATHS,
  parsePerpsConsentMe,
  parsePerpsConsentResult,
  parsePhoenixPerps,
  phoenixScenarioGate,
  PHOENIX_REASONS,
  PHOENIX_REASON_TEXT,
  type PhoenixPerpsReport,
} from "../src/core/perpsPhoenix";
import { demoPerps, parsePerps, scenario } from "../src/core/perps";
import { PERPS_TIMEOUT_MS } from "../src/api";

const NOW = Date.parse("2026-12-02T20:00:00Z");
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v));
type A = any;
const demo = () => copy(demoPhoenixPerps(NOW)) as A;
const edit = (f: (r: A) => void) => { const r = demo(); f(r); return r; };

test("the synthetic Phoenix demo passes the strict v2 parser, is labelled demo and keeps every clock null", () => {
  const r = parsePhoenixPerps(demo(), NOW)!;
  assert.ok(r);
  assert.equal(r.mode, "demo");
  assert.equal(r.venue, "phoenix");
  assert.equal(r.schemaVersion, 2);
  assert.equal(r.sourceAt, null);
  assert.equal(r.mark.observedAt, null);
  assert.equal(r.liveScenarioEnabled, false);
  assert.deepEqual(r.positions.map((p) => [p.id, p.side, p.sizeLots, p.sizeSol, p.sizeUsd, p.pnlUsd, p.leverage, p.supported]), [["1:SOL-PERP", "long", "10000", "10", "1500", null, null, true]]);
  assert.deepEqual(r.subaccounts.map((s) => [s.subaccountIndex, s.marginMode, s.collateralUsd, s.unrealizedPnlUsd, s.positionCount]), [[0, "cross", "120", "0", 0], [1, "isolated", "300", "50", 1]]);
});

test("versions, tags and the whitelist fail closed: unknown schema/profile, extra or missing fields, the full authority", () => {
  const cases: [string, A][] = [
    ["schema 1", edit((r) => (r.schemaVersion = 1))],
    ["schema 3", edit((r) => (r.schemaVersion = 3))],
    ["schema string", edit((r) => (r.schemaVersion = "2"))],
    ["kind", edit((r) => (r.kind = "iris_perp"))],
    ["venue flash", edit((r) => (r.venue = "flash"))],
    ["environment", edit((r) => (r.environment = "production"))],
    ["mode", edit((r) => (r.mode = "paper"))],
    ["profile", edit((r) => (r.account.wireProfile = "sdk"))],
    ["snapshot version", edit((r) => (r.account.snapshotVersion = 2))],
    ["pda index", edit((r) => (r.account.traderPdaIndex = 1))],
    ["slot negative", edit((r) => (r.account.asOfSlot = -1))],
    ["slot fractional", edit((r) => (r.account.asOfSlot = 1.5))],
    ["authority leaked", edit((r) => (r.account.authority = "Ho1derWa11etAddress1111111111111111111111111"))],
    ["top-level extra", edit((r) => (r.wallet = "Ho1derWa11etAddress1111111111111111111111111"))],
    ["position extra", edit((r) => (r.positions[0].collateralUsd = "300"))],
    ["position missing", edit((r) => delete r.positions[0].liquidation)],
    ["subaccount extra", edit((r) => (r.subaccounts[0].sequence = 1))],
    ["market extra", edit((r) => (r.market.tickSize = 1))],
    ["origin", edit((r) => (r.source.origin = "https://evil.example"))],
    ["pin unknown", edit((r) => { r.source.symbolPin = "BTC-PERP"; r.market.symbol = "BTC-PERP"; r.mark.symbol = "BTC-PERP"; })],
    ["pin claimed verified", edit((r) => (r.source.symbolPinVerified = true))],
    ["market symbol drift", edit((r) => (r.market.symbol = "SOL"))],
    ["mark symbol drift", edit((r) => (r.mark.symbol = "SOL"))],
    ["state tag", edit((r) => (r.state = "not_indexed"))],
    ["liquidation tag", edit((r) => (r.positions[0].liquidation = "estimated"))],
    ["margin mode tag", edit((r) => (r.positions[0].marginMode = "portfolio"))],
    ["reason tag", edit((r) => { r.positions[0].supported = false; r.positions[0].unsupportedReason = "stale"; r.positions[0].unsupportedReasons = ["stale"]; })],
    ["market status tag", edit((r) => (r.market.marketStatus = "halted"))],
    ["source error tag", edit((r) => { r.mark = { ...r.mark, status: "error", errorCode: "TIMEOUT", priceUsd: null, priceSlot: null, responseSlot: null, responseSlotIndex: null }; })],
    ["not an object", null],
    ["array", []],
  ];
  for (const [name, r] of cases) assert.equal(parsePhoenixPerps(r, NOW), null, name);
});

test("fabricated clocks never pass: sourceAt, mark time, liveScenarioEnabled or a future observation refuse the whole report", () => {
  for (const [name, r] of [
    ["sourceAt", edit((r) => (r.sourceAt = new Date(NOW).toISOString()))],
    ["mark observedAt", edit((r) => (r.mark.observedAt = new Date(NOW).toISOString()))],
    ["live scenario flag", edit((r) => (r.liveScenarioEnabled = true))],
    ["future observedAt", edit((r) => (r.observedAt = new Date(NOW + 61_000).toISOString()))],
    ["malformed observedAt", edit((r) => (r.observedAt = "yesterday"))],
  ] as [string, A][]) assert.equal(parsePhoenixPerps(r, NOW), null, name);
  const live = edit((r) => (r.mode = "live"));
  assert.ok(parsePhoenixPerps(live, NOW));
  assert.match(phoenixScenarioGate(live)!, /no account or mark clock/i);
  assert.equal(demoPhoenixScenario(live, -5), null, "the demo arithmetic path refuses a live report");
});

test("identity, symbol and exact-number grammar: composite IDs, hyphens, nullable side, signed lots, bounded decimals", () => {
  for (const [name, r] of [
    ["duplicate id", edit((r) => { r.positions.push(copy(r.positions[0])); r.subaccounts[1].positionCount = 2; })],
    ["id drift", edit((r) => (r.positions[0].id = "1:SOL"))],
    ["id base58", edit((r) => (r.positions[0].id = "11111111111111111111111111111111"))],
    ["symbol space", edit((r) => { r.positions[0].symbol = "SOL PERP"; r.positions[0].id = "1:SOL PERP"; })],
    ["symbol leading hyphen", edit((r) => { r.positions[0].symbol = "-SOL"; r.positions[0].id = "1:-SOL"; })],
    ["side tag", edit((r) => (r.positions[0].side = "buy"))],
    ["side vs lots", edit((r) => (r.positions[0].side = "short"))],
    ["null side with lots", edit((r) => (r.positions[0].side = null))],
    ["lots -0", edit((r) => (r.positions[0].sizeLots = "-0"))],
    ["lots padded", edit((r) => (r.positions[0].sizeLots = "010000"))],
    ["lots fraction", edit((r) => (r.positions[0].sizeLots = "10000.0"))],
    ["lots number", edit((r) => (r.positions[0].sizeLots = 10000))],
    ["lots beyond i64", edit((r) => (r.positions[0].sizeLots = "9223372036854775808"))],
    ["sizeSol contradicts lots", edit((r) => (r.positions[0].sizeSol = "11"))],
    ["sizeSol unnormalised", edit((r) => (r.positions[0].sizeSol = "10.0"))],
    ["sizeSol exponent", edit((r) => (r.positions[0].sizeSol = "1e1"))],
    ["sizeUsd signed", edit((r) => (r.positions[0].sizeUsd = "-1500"))],
    ["16 integer digits", edit((r) => (r.positions[0].entryPriceUsd = "1" + "0".repeat(15)))],
    ["31 fraction digits", edit((r) => (r.positions[0].entryPriceUsd = "1." + "1".repeat(31)))],
    ["unnormalised zero", edit((r) => (r.subaccounts[0].unrealizedPnlUsd = "0.00"))],
    ["position pnl", edit((r) => (r.positions[0].pnlUsd = "50"))],
    ["position leverage", edit((r) => (r.positions[0].leverage = "5"))],
    ["reported liquidation without price", edit((r) => (r.positions[0].liquidationPriceUsd = null))],
    ["sentinel shown as price", edit((r) => { r.positions[0].liquidation = "no_boundary"; r.positions[0].liquidationPriceUsd = "-1"; })],
    ["mark exponent", edit((r) => (r.mark.priceUsd = "1.5e2"))],
    ["mark ok without price", edit((r) => (r.mark.priceUsd = null))],
  ] as [string, A][]) assert.equal(parsePhoenixPerps(r, NOW), null, name);
  const fine = (f: (r: A) => void) => { const r = edit(f); assert.ok(parsePhoenixPerps(r, NOW), JSON.stringify(r.positions[0])); };
  fine((r) => (r.positions[0].entryPriceUsd = "145.123456789012345678901234567891"));
  fine((r) => (r.positions[0].entryPriceUsd = "999999999999999.999999999999999999999999999999"));
  fine((r) => { r.positions[0].liquidation = "no_boundary"; r.positions[0].liquidationPriceUsd = null; });
  fine((r) => { r.subaccounts[1].collateralUsd = "-0.000000000000000000000000000001"; });
  // A zero-lot row: side null, missing_size, no size.
  fine((r) => { Object.assign(r.positions[0], { side: null, sizeLots: "0", sizeSol: "0", sizeUsd: "0", supported: false, unsupportedReason: "missing_size", unsupportedReasons: ["missing_size"] }); });
  assert.equal(parsePhoenixPerps(edit((r) => Object.assign(r.positions[0], { side: null, sizeLots: "0", sizeSol: "0", supported: false, unsupportedReason: "missing_size", unsupportedReasons: ["missing_size"] })), NOW), null, "zero lots with a non-zero venue value is a contradiction");
  // Short with a negative exponent market shift: 7 lots at -2 = 700.
  fine((r) => { r.market.baseLotsDecimals = -2; Object.assign(r.positions[0], { side: "short", sizeLots: "-7", sizeSol: "700" }); });
  fine((r) => { r.market.baseLotsDecimals = 30; Object.assign(r.positions[0], { sizeLots: "1", sizeSol: "0.000000000000000000000000000001" }); });
  fine((r) => { r.market.baseLotsDecimals = 0; Object.assign(r.positions[0], { sizeLots: "9223372036854775807", sizeSol: null, supported: false, unsupportedReason: "missing_size", unsupportedReasons: ["missing_size"] }); });
});

test("reason enum: all 14 in priority order, reason/first/supported must agree, and contradictions with the envelope fail closed", () => {
  assert.equal(PHOENIX_REASONS.length, 14);
  for (const reason of PHOENIX_REASONS) assert.ok(PHOENIX_REASON_TEXT[reason].length > 10, `${reason} has an explanation`);
  const reasons = (list: string[], f: (r: A) => void = () => {}) => edit((r) => { f(r); Object.assign(r.positions[0], { supported: list.length === 0, unsupportedReason: list[0] ?? null, unsupportedReasons: list }); });
  // Consistent combinations parse.
  assert.ok(parsePhoenixPerps(reasons(["open_orders"], (r) => (r.hasOpenOrders = true)), NOW));
  assert.ok(parsePhoenixPerps(reasons(["spot_collateral", "triggers", "splines", "escrow"]), NOW));
  assert.ok(parsePhoenixPerps(reasons(["incomplete_context", "open_orders"], (r) => { r.hasOpenOrders = true; r.incomplete = ["subaccount:1.escrowRequests"]; }), NOW));
  assert.ok(parsePhoenixPerps(reasons(["incomplete_context"], (r) => { r.hasOpenOrders = null; r.incomplete = ["subaccount:0.orders"]; }), NOW));
  assert.ok(parsePhoenixPerps(reasons(["market_unknown", "missing_size"], (r) => { r.market = { status: "error", errorCode: "PHOENIX_DEADLINE", symbol: "SOL-PERP", marketStatus: null, baseLotsDecimals: null, isolatedOnly: null }; r.positions[0].sizeSol = null; }), NOW) === null, "market_unknown never brings missing_size when the market is unknown");
  assert.ok(parsePhoenixPerps(reasons(["market_unknown"], (r) => { r.market = { status: "error", errorCode: "PHOENIX_DEADLINE", symbol: "SOL-PERP", marketStatus: null, baseLotsDecimals: null, isolatedOnly: null }; r.positions[0].sizeSol = null; }), NOW));
  assert.ok(parsePhoenixPerps(reasons(["market_inactive"], (r) => (r.market.marketStatus = "paused")), NOW));
  assert.ok(parsePhoenixPerps(reasons(["margin_unavailable"], (r) => { Object.assign(r.positions[0], { sizeUsd: null, liquidation: "unknown", liquidationPriceUsd: null }); }), NOW));
  for (const [name, r] of [
    ["out of priority order", reasons(["open_orders", "cross_margin"], (r) => (r.hasOpenOrders = true))],
    ["duplicate reason", reasons(["triggers", "triggers"])],
    ["first reason disagrees", edit((r) => Object.assign(r.positions[0], { supported: false, unsupportedReason: "triggers", unsupportedReasons: ["splines"] }))],
    ["supported with a reason", edit((r) => Object.assign(r.positions[0], { supported: true, unsupportedReason: "triggers", unsupportedReasons: ["triggers"] }))],
    ["unsupported without a reason", edit((r) => (r.positions[0].supported = false))],
    ["open_orders without orders", reasons(["open_orders"])],
    ["orders without open_orders", edit((r) => (r.hasOpenOrders = true))],
    ["hasOpenOrders false with unknown orders", reasons(["incomplete_context"], (r) => { r.incomplete = ["subaccount:0.orders"]; })],
    ["hasOpenOrders null without unknown orders", edit((r) => (r.hasOpenOrders = null))],
    ["incomplete list without the reason", edit((r) => (r.incomplete = ["subaccount:1.escrowRequests"]))],
    ["inconsistent list without the reason", edit((r) => (r.inconsistent = ["subaccount:1.margin.positions.SOL-PERP.positionValue"]))],
    ["reason without inconsistent list", reasons(["margin_inconsistent"])],
    ["cross reason on an isolated row", reasons(["cross_margin"])],
    ["unsupported_market on the pinned symbol", reasons(["unsupported_market"])],
    ["market_unknown with a market", reasons(["market_unknown"])],
    ["market_inactive on an active market", reasons(["market_inactive"])],
    ["missing_size with a size", reasons(["missing_size"])],
    ["multiple_positions with one", reasons(["multiple_positions"])],
    ["margin_unavailable with a margin entry", reasons(["margin_unavailable"])],
    ["margin error without the reason", edit((r) => { Object.assign(r.subaccounts[1], { marginStatus: "error", marginErrorCode: "insufficient_data", unrealizedPnlUsd: null }); })],
    ["SDK omission under openapi", edit((r) => (r.omittedAsEmpty = ["subaccount:1.orders"]))],
    ["bad path", reasons(["incomplete_context"], (r) => (r.incomplete = ["../etc/passwd"]))],
    ["state empty with a position", edit((r) => (r.state = "empty"))],
    ["state no_account with subaccounts", edit((r) => { r.state = "no_account"; r.positions = []; r.subaccounts[1].positionCount = 0; })],
    ["positionCount drift", edit((r) => (r.subaccounts[1].positionCount = 2))],
    ["position in a missing subaccount", edit((r) => { r.subaccounts = [r.subaccounts[0]]; })],
    ["subaccount 1 marked cross", edit((r) => { r.subaccounts[1].marginMode = "cross"; r.positions[0].marginMode = "cross"; })],
    ["position order", edit((r) => { const p = copy(r.positions[0]); Object.assign(p, { id: "1:BTC-PERP", symbol: "BTC-PERP", sizeSol: null }); r.positions.push(p); r.subaccounts[1].positionCount = 2; })],
    ["market not requested with positions", edit((r) => (r.market = { status: "not_requested", errorCode: null, symbol: "SOL-PERP", marketStatus: null, baseLotsDecimals: null, isolatedOnly: null }))],
  ] as [string, A][]) assert.equal(parsePhoenixPerps(r, NOW), null, name);
});

// B2 (fix1): path-list bounds are derived from the desk reader (see
// MAX_OMISSION_PATHS in src/core/perpsPhoenix.ts), not a flat 1024.
const paths = (n: number, seg = "positions", from = 0) => Array.from({ length: n }, (_, i) => `subaccount:${(from + i) % 256}.${seg}.X${Math.floor((from + i) / 256)}.takeProfitTriggers`);
const gap = (f: (r: A) => void) => edit((r) => { f(r); Object.assign(r.positions[0], { supported: false, unsupportedReason: "incomplete_context", unsupportedReasons: ["incomplete_context"] }); });
test("B2 bounds: 4224 incomplete / 4096 SDK-omitted paths parse; one more, a combined overflow, overlap, duplicates and bad paths fail closed", () => {
  assert.deepEqual([MAX_OMISSION_PATHS, MAX_OMITTED_AS_EMPTY_PATHS, MAX_INCONSISTENT_PATHS], [4224, 4096, 1024]);
  assert.ok(parsePhoenixPerps(gap((r) => (r.incomplete = paths(1028))), NOW), "1028 incomplete paths");
  assert.ok(parsePhoenixPerps(gap((r) => (r.incomplete = paths(MAX_OMISSION_PATHS))), NOW), "the derived bound itself");
  const sdk = (f: (r: A) => void) => (r: A) => { r.account.wireProfile = "sdk-930d6004-v1"; f(r); };
  assert.ok(parsePhoenixPerps(edit(sdk((r) => (r.omittedAsEmpty = paths(MAX_OMITTED_AS_EMPTY_PATHS)))), NOW), "4096 SDK-omitted paths");
  assert.ok(parsePhoenixPerps(gap(sdk((r) => { r.omittedAsEmpty = paths(4066); r.incomplete = paths(128, "triggers"); })), NOW), "4066 omitted + 128 incomplete");
  assert.ok(parsePhoenixPerps(gap(sdk((r) => { r.omittedAsEmpty = paths(2112); r.incomplete = paths(2112, "triggers"); })), NOW), "combined exactly at the bound");
  for (const [name, r] of [
    ["incomplete over the bound", gap((r) => (r.incomplete = paths(MAX_OMISSION_PATHS + 1)))],
    ["omitted over the bound", edit(sdk((r) => (r.omittedAsEmpty = paths(MAX_OMITTED_AS_EMPTY_PATHS + 1))))],
    ["combined over the bound", gap(sdk((r) => { r.omittedAsEmpty = paths(2112); r.incomplete = paths(2113, "triggers"); }))],
    ["one path both unknown and read as empty", gap(sdk((r) => { r.omittedAsEmpty = paths(2); r.incomplete = paths(1, "positions", 1); }))],
    ["inconsistent over its bound", edit((r) => { r.inconsistent = paths(MAX_INCONSISTENT_PATHS + 1, "margin"); Object.assign(r.positions[0], { supported: false, unsupportedReason: "margin_inconsistent", unsupportedReasons: ["margin_inconsistent"] }); })],
    ["duplicate among many", gap((r) => (r.incomplete = [...paths(2000), paths(1)[0]]))],
    ["bad path among many", gap((r) => (r.incomplete = [...paths(2000), "subaccount:1..orders"]))],
    ["path over 200 chars", gap((r) => (r.incomplete = [...paths(1100), `subaccount:1.${"a".repeat(64)}.${"b".repeat(64)}.${"c".repeat(64)}`]))],
    ["SDK omissions under openapi, many", edit((r) => (r.omittedAsEmpty = paths(1100)))],
    ["incomplete without the reason, many", edit((r) => { r.hasOpenOrders = false; r.incomplete = paths(1100); })],
  ] as [string, A][]) assert.equal(parsePhoenixPerps(r, NOW), null, name);
  const inconsistentMax = edit((r) => { r.inconsistent = paths(MAX_INCONSISTENT_PATHS, "margin"); Object.assign(r.positions[0], { supported: false, unsupportedReason: "margin_inconsistent", unsupportedReasons: ["margin_inconsistent"] }); });
  assert.ok(parsePhoenixPerps(inconsistentMax, NOW), "1024 inconsistent paths still parse");
});

test("account states: empty, no_account and incomplete_context carry no rows and no market/mark spend; context-only subaccounts stay", () => {
  const notRequested = (r: A) => {
    r.positions = [];
    r.subaccounts[1].positionCount = 0;
    r.market = { status: "not_requested", errorCode: null, symbol: "SOL-PERP", marketStatus: null, baseLotsDecimals: null, isolatedOnly: null };
    r.mark = { status: "not_requested", errorCode: null, symbol: "SOL-PERP", priceUsd: null, priceEncoding: "json_number", priceSlot: null, responseSlot: null, responseSlotIndex: null, observedAt: null };
  };
  const empty = parsePhoenixPerps(edit((r) => { notRequested(r); r.state = "empty"; }), NOW)!;
  assert.equal(empty.subaccounts.length, 2);
  assert.ok(parsePhoenixPerps(edit((r) => { notRequested(r); r.state = "no_account"; r.subaccounts = []; }), NOW));
  assert.ok(parsePhoenixPerps(edit((r) => { notRequested(r); r.state = "incomplete_context"; r.hasOpenOrders = null; r.incomplete = ["subaccount:0.orders"]; }), NOW));
  assert.equal(parsePhoenixPerps(edit((r) => { notRequested(r); r.state = "incomplete_context"; }), NOW), null, "incomplete_context needs a recorded gap");
  assert.equal(parsePhoenixPerps(edit((r) => { notRequested(r); r.state = "positions"; }), NOW), null);
});

test("caller symbol pin: a report for another pin is refused; SOL and SOL-PERP remain fixture pins only", () => {
  assert.ok(parsePhoenixPerps(demo(), NOW, { symbolPin: "SOL-PERP" }));
  assert.equal(parsePhoenixPerps(demo(), NOW, { symbolPin: "SOL" }), null);
  const sol = edit((r) => { r.source.symbolPin = "SOL"; r.market.symbol = "SOL"; r.mark.symbol = "SOL"; Object.assign(r.positions[0], { supported: false, unsupportedReason: "unsupported_market", unsupportedReasons: ["unsupported_market"], sizeSol: null }); });
  assert.ok(parsePhoenixPerps(sol, NOW, { symbolPin: "SOL" }), "SOL-PERP row under a SOL pin is unsupported_market with no size");
});

test("the Flash v1 contract and the Phoenix v2 contract never cross: neither parser accepts the other", () => {
  assert.equal(parsePhoenixPerps(demoPerps(NOW), NOW), null);
  assert.equal(parsePerps(demo(), NOW), null);
});

test("demo-only scenario: exact arithmetic through the shared exact-ratio core, explicit assumptions, never for live", () => {
  const r = parsePhoenixPerps(demo(), NOW)!;
  assert.equal(phoenixScenarioGate(r), null);
  assert.deepEqual(demoPhoenixScenario(r, -5), { priceUsd: "142.5", pnlChangeUsd: "-75", crossesEstimate: false });
  assert.deepEqual(demoPhoenixScenario(r, -20), { priceUsd: "120", pnlChangeUsd: "-300", crossesEstimate: true });
  // Same numbers as the historical exact-ratio oracle on the same inputs.
  const v1 = demoPerps(NOW);
  for (const pct of [-50, -5, -0.0001, 0, 3, 50]) assert.deepEqual(demoPhoenixScenario(r, pct), scenario(v1, pct, NOW), String(pct));
  const short = edit((x) => Object.assign(x.positions[0], { side: "short", sizeLots: "-10000" }));
  assert.equal(demoPhoenixScenario(parsePhoenixPerps(short, NOW)!, 3)?.pnlChangeUsd, "-45");
  for (const pct of [50.01, -51, NaN, 1.234567]) assert.equal(demoPhoenixScenario(r, pct), null, String(pct));
  const noBoundary = edit((x) => Object.assign(x.positions[0], { liquidation: "no_boundary", liquidationPriceUsd: null }));
  assert.equal(demoPhoenixScenario(parsePhoenixPerps(noBoundary, NOW)!, -5)?.crossesEstimate, null);
  for (const [name, x] of [
    ["live", edit((x) => (x.mode = "live"))],
    ["unsupported", edit((x) => Object.assign(x.positions[0], { supported: false, unsupportedReason: "triggers", unsupportedReasons: ["triggers"] }))],
    ["no mark", edit((x) => (x.mark = { ...x.mark, status: "no_mark", priceUsd: null, priceSlot: null }))],
  ] as [string, A][]) {
    const parsed = parsePhoenixPerps(x, NOW)!;
    assert.ok(parsed, name);
    assert.equal(demoPhoenixScenario(parsed, -5), null, name);
    assert.ok(phoenixScenarioGate(parsed), name);
  }
});

test("venue-bound consent parsers: the boolean counts only when the desk names Phoenix", () => {
  assert.equal(parsePerpsConsentMe({ perpsConsent: true, perpsConsentVenue: "phoenix" }), true);
  assert.equal(parsePerpsConsentMe({ perpsConsent: false, perpsConsentVenue: "phoenix" }), false);
  for (const b of [{ perpsConsent: true }, { perpsConsent: true, perpsConsentVenue: "flash" }, { perpsConsent: "true", perpsConsentVenue: "phoenix" }, null, [], "x"]) assert.equal(parsePerpsConsentMe(b), null, JSON.stringify(b));
  assert.equal(parsePerpsConsentResult({ perpsConsent: true, venue: "phoenix" }), true);
  assert.equal(parsePerpsConsentResult({ perpsConsent: false, venue: "phoenix" }), false);
  for (const b of [{ perpsConsent: true }, { perpsConsent: true, venue: "flash" }, { venue: "phoenix" }, null]) assert.equal(parsePerpsConsentResult(b), null, JSON.stringify(b));
});

test("api: the Phoenix grant names the venue; consent and read parse through the venue-bound helpers; the read timeout is the exported 20 s constant", () => {
  const api = readFileSync(new URL("../src/api.ts", import.meta.url), "utf8");
  assert.equal(PERPS_TIMEOUT_MS, 20_000);
  assert.match(api, /call\(c, "\/v1\/perp", \{ method: "GET" \}, PERPS_TIMEOUT_MS\)/);
  assert.match(api, /JSON\.stringify\(\{ granted, venue: "phoenix" \}\)/);
  assert.match(api, /parsePerpsConsentMe\(r\.body\)/);
  assert.match(api, /parsePerpsConsentResult\(r\.body\)/);
  assert.doesNotMatch(api, /phoenix\.trade|flashapi\.trade|coingecko\.com/, "provider calls belong on the desk");
});

export type { PhoenixPerpsReport };
