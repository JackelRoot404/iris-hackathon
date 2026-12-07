// Phoenix v2 display model and the Perps panel wiring. The model is pure, so
// every honesty rule is asserted on real envelopes (the synthetic demo and
// variants of it); the panel is checked at source level for its wiring and
// privacy guards. All values are SYNTHETIC.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { demoPhoenixPerps, parsePhoenixPerps, PHOENIX_REASON_TEXT, type PhoenixPerpsReport } from "../src/core/perpsPhoenix";
import { exactUsd, phoenixView } from "../src/core/perpsPhoenixView";

const NOW = Date.parse("2026-12-02T20:00:00Z");
type A = any;
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const edit = (f: (r: A) => void): PhoenixPerpsReport => { const r = copy(demoPhoenixPerps(NOW)) as A; f(r); const p = parsePhoenixPerps(r, NOW); assert.ok(p, "fixture variant must be a valid envelope"); return p!; };
const rows = (pairs: [string, string][]) => Object.fromEntries(pairs);

test("exact USD text: grouping only, never rounded or routed through Number", () => {
  assert.equal(exactUsd("1500"), "$1,500");
  assert.equal(exactUsd("-12.75"), "-$12.75");
  assert.equal(exactUsd("0"), "$0");
  assert.equal(exactUsd("1234567.123456789012345678901234567891"), "$1,234,567.123456789012345678901234567891");
  assert.equal(exactUsd("999999999999999.999999999999999999999999999999"), "$999,999,999,999,999.999999999999999999999999999999");
  assert.equal(exactUsd("000120"), "$120");
  assert.equal(exactUsd(null), "Unavailable");
});

test("demo: clearly synthetic, slot as provenance, unknown clocks, subaccount aggregates once, context-only subaccount kept", () => {
  const v = phoenixView(demoPhoenixPerps(NOW));
  assert.match(v.badge, /SYNTHETIC/);
  assert.match(v.badge, /PHOENIX-SHAPED/);
  assert.match(v.badge, /NOT A REAL ACCOUNT/);
  assert.ok(v.provenance.some((x) => /slot 300000000/.test(x) && /provenance/i.test(x) && /not a time/i.test(x)));
  assert.ok(v.provenance.includes("Account time: unknown (Phoenix reports none)"));
  assert.ok(v.provenance.includes("Mark time: unknown (Phoenix reports none)"));
  assert.ok(v.provenance.some((x) => /SOL-PERP/.test(x) && /not verified/i.test(x)), "the pin is labelled as a pin");
  assert.equal(v.orders, "Open orders: none shown");
  assert.deepEqual(v.subaccounts.map((s) => s.title), ["Subaccount 0 · cross margin", "Subaccount 1 · isolated margin"]);
  const [s0, s1] = v.subaccounts;
  assert.deepEqual(rows(s0.rows), { "Collateral (whole subaccount)": "$120", "Unrealized PnL (whole subaccount, aggregate)": "$0", Margin: "Reported" });
  assert.equal(s0.empty, "No visible position in this subaccount.");
  assert.deepEqual(rows(s1.rows), { "Collateral (whole subaccount)": "$300", "Unrealized PnL (whole subaccount, aggregate)": "$50", Margin: "Reported" });
  assert.equal(s1.positions.length, 1);
  const p = s1.positions[0];
  assert.equal(p.title, "SOL-PERP · LONG");
  assert.deepEqual(rows(p.rows), {
    "Size (venue lots, exact)": "10000",
    "Size in SOL (exact lot shift)": "10",
    "Entry price (venue)": "$145",
    "Position value (venue-reported, absolute)": "$1,500",
    "Mark (venue, JSON number)": "$150",
    "Liquidation estimate (venue)": "$123",
    "Position PnL": "Unavailable (Phoenix reports PnL per subaccount)",
    Leverage: "Unavailable (not reported, never computed)",
  });
  for (const pos of v.subaccounts.flatMap((s) => s.positions)) for (const [label] of pos.rows) assert.doesNotMatch(label, /collateral|unrealized/i, "subaccount aggregates are never repeated on a row");
  assert.deepEqual(p.reasons, []);
  assert.equal(p.supported, true);
});

test("live read: Phoenix-labelled, never synthetic; sources and gaps are explicit", () => {
  const live = phoenixView(edit((r) => (r.mode = "live")));
  assert.match(live.badge, /PHOENIX/);
  assert.doesNotMatch(live.badge, /SYNTHETIC|DEMO/);
  assert.deepEqual(live.sources, ["Market details (SOL-PERP only): read (active)", "Mark (SOL-PERP only): read"]);
  const down = phoenixView(edit((r) => {
    r.mode = "live";
    r.market = { status: "error", errorCode: "PHOENIX_DEADLINE", symbol: "SOL-PERP", marketStatus: null, baseLotsDecimals: null, isolatedOnly: null };
    r.mark = { ...r.mark, status: "no_mark", priceUsd: null, priceSlot: null };
    Object.assign(r.positions[0], { sizeSol: null, supported: false, unsupportedReason: "market_unknown", unsupportedReasons: ["market_unknown"] });
  }));
  assert.deepEqual(down.sources, ["Market details (SOL-PERP only): unavailable (Phoenix did not answer in time)", "Mark (SOL-PERP only): none reported by the venue"]);
  const pos = down.subaccounts[1].positions[0];
  assert.equal(rows(pos.rows)["Size in SOL (exact lot shift)"], "Unavailable");
  assert.equal(rows(pos.rows)["Mark (venue, JSON number)"], "Unavailable");
  assert.deepEqual(pos.reasons, [PHOENIX_REASON_TEXT.market_unknown]);
  assert.equal(pos.supported, false);
});

test("liquidation states, nullable side and tri-state orders read honestly", () => {
  const nb = phoenixView(edit((r) => Object.assign(r.positions[0], { liquidation: "no_boundary", liquidationPriceUsd: null })));
  assert.equal(rows(nb.subaccounts[1].positions[0].rows)["Liquidation estimate (venue)"], "No boundary reported by the venue");
  const unk = phoenixView(edit((r) => Object.assign(r.positions[0], { liquidation: "unknown", liquidationPriceUsd: null, sizeUsd: null, supported: false, unsupportedReason: "margin_unavailable", unsupportedReasons: ["margin_unavailable"] })));
  assert.equal(rows(unk.subaccounts[1].positions[0].rows)["Liquidation estimate (venue)"], "Unknown");
  assert.equal(rows(unk.subaccounts[1].positions[0].rows)["Position value (venue-reported, absolute)"], "Unavailable");
  const flat = phoenixView(edit((r) => Object.assign(r.positions[0], { side: null, sizeLots: "0", sizeSol: "0", sizeUsd: "0", supported: false, unsupportedReason: "missing_size", unsupportedReasons: ["missing_size"] })));
  assert.equal(flat.subaccounts[1].positions[0].title, "SOL-PERP · NO SIDE (zero lots)");
  const unknownOrders = phoenixView(edit((r) => { r.hasOpenOrders = null; r.incomplete = ["subaccount:0.orders"]; Object.assign(r.positions[0], { supported: false, unsupportedReason: "incomplete_context", unsupportedReasons: ["incomplete_context"] }); }));
  assert.equal(unknownOrders.orders, "Open orders: unknown (not shown by the source)");
  assert.deepEqual(unknownOrders.gaps, ["Not shown by the source (unknown, not empty): subaccount:0.orders"]);
  const open = phoenixView(edit((r) => { r.hasOpenOrders = true; Object.assign(r.positions[0], { supported: false, unsupportedReason: "open_orders", unsupportedReasons: ["open_orders"] }); }));
  assert.equal(open.orders, "Open orders: present");
});

test("every unsupported reason is explained, first one first; states without rows say what is and is not known", () => {
  const many = phoenixView(edit((r) => { r.hasOpenOrders = true; Object.assign(r.positions[0], { supported: false, unsupportedReason: "spot_collateral", unsupportedReasons: ["spot_collateral", "open_orders", "triggers", "splines", "escrow"] }); }));
  assert.deepEqual(many.subaccounts[1].positions[0].reasons, ["spot_collateral", "open_orders", "triggers", "splines", "escrow"].map((x) => PHOENIX_REASON_TEXT[x as keyof typeof PHOENIX_REASON_TEXT]));
  const none = (state: string, f: (r: A) => void = () => {}) => phoenixView(edit((r) => {
    r.positions = []; r.subaccounts[1].positionCount = 0; r.state = state;
    r.market = { status: "not_requested", errorCode: null, symbol: "SOL-PERP", marketStatus: null, baseLotsDecimals: null, isolatedOnly: null };
    r.mark = { ...r.mark, status: "not_requested", priceUsd: null, priceSlot: null, responseSlot: null, responseSlotIndex: null };
    f(r);
  }));
  assert.match(none("empty").stateText!, /no open position/i);
  assert.match(none("no_account", (r) => (r.subaccounts = [])).stateText!, /no Phoenix trader account/i);
  assert.match(none("incomplete_context", (r) => { r.hasOpenOrders = null; r.incomplete = ["subaccount:0.orders"]; }).stateText!, /cannot tell/i);
  assert.deepEqual(none("empty").sources, ["Market details (SOL-PERP only): not requested (no position)", "Mark (SOL-PERP only): not requested (no position)"]);
  assert.equal(phoenixView(demoPhoenixPerps(NOW)).stateText, null);
});

test("PerpsPanel targets Phoenix v2 only: strict parser, synthetic demo, demo-only scenario, no Flash copy, memory-only and race-guarded", () => {
  const src = readFileSync(new URL("../src/PerpsPanel.tsx", import.meta.url), "utf8");
  for (const needle of [/demoPhoenixPerps\(/, /demoPhoenixScenario\(/, /phoenixScenarioGate\(/, /phoenixView\(/, /from "\.\/core\/perpsPhoenix"/]) assert.match(src, needle);
  assert.doesNotMatch(src, /\bparsePerps\(|\bdemoPerps\(|\bscenarioGate\(|\bproximity\(|\bscenario\(/, "no Flash-v1 consumer remains in the visible panel");
  assert.doesNotMatch(src, /Flash|flash/, "the visible perps UI names Phoenix only");
  assert.match(src, /<WalletDiscoveryPanel/);
  assert.doesNotMatch(src, /fetchPerps\(c\)/);
  assert.doesNotMatch(src, /AsyncStorage|saveState|notifyEvent|setInterval|setTimeout/);
  assert.match(src, /generation !== epoch\.current/);
  assert.match(src, /Explore synthetic scenario/);
  assert.match(src, /sampleRef\.current/);
  for (const code of ["PERPS_DISABLED", "PERPS_SOURCE_NOT_CONFIGURED", "PHOENIX_DEADLINE", "PHOENIX_BAD_REQUEST", "PERPS_CONSENT_REQUIRED", "PERPS_VENUE_REQUIRED"]) assert.match(src, new RegExp(code), `${code} has its own message`);
  assert.match(src, /DEMO_SCENARIO_ASSUMPTIONS/);
  assert.doesNotMatch(src, /toLocaleString|Number\(p\.|Number\(r\.|Number\(v\)/, "venue numbers are shown as exact text");
});
