// The short position summary at the top of Position. It reads the parsed
// report and its existing display view; it never picks one of several
// positions, never lets an unsupported or empty account look like the demo,
// and keeps every other subaccount visible as a pointer to Sources.
import assert from "node:assert/strict";
import test from "node:test";
import { briefPosition, modeStrip } from "../src/briefModel";
import { demoPhoenixPerps, parsePhoenixPerps, PHOENIX_REASON_TEXT, type PhoenixPerpsReport } from "../src/core/perpsPhoenix";
import { phoenixView } from "../src/core/perpsPhoenixView";

const NOW = Date.parse("2026-12-02T20:00:00Z");
type A = any;
const edit = (f: (r: A) => void): PhoenixPerpsReport => { const r = JSON.parse(JSON.stringify(demoPhoenixPerps(NOW))) as A; f(r); const p = parsePhoenixPerps(r, NOW); assert.ok(p, "fixture variant must be a valid envelope"); return p!; };
const brief = (r: PhoenixPerpsReport | null) => briefPosition(r, r ? phoenixView(r) : null);
const none = (state: string, f: (r: A) => void = () => {}) => edit((r) => {
  r.mode = "live"; r.state = state; r.positions = []; r.subaccounts.forEach((s: A) => (s.positionCount = 0));
  r.market = { ...r.market, status: "not_requested", marketStatus: null, baseLotsDecimals: null, isolatedOnly: null };
  r.mark = { ...r.mark, status: "not_requested", priceUsd: null, priceSlot: null, responseSlot: null, responseSlotIndex: null };
  f(r);
});

test("the selected demo: one supported SOL-PERP long, exact facts, null values unavailable", () => {
  const b = brief(demoPhoenixPerps(NOW));
  assert.equal(b.kind, "single");
  if (b.kind !== "single") return;
  assert.deepEqual([b.symbol, b.side, b.subline, b.supported, b.mainReason], ["SOL-PERP", "LONG", "10 SOL · Isolated · Subaccount 1", true, null]);
  assert.deepEqual(b.facts, [["Synthetic mark", "$150"], ["Synthetic entry", "$145"], ["Position PnL", "Unavailable"], ["Leverage", "Unavailable"]]);
  assert.deepEqual(b.others, ["Subaccount 0 · cross margin · no visible position · collateral $120 (whole subaccount)"], "the empty cross-margin account is not hidden");
});

test("a live single position is labelled venue, not synthetic", () => {
  const b = brief(edit((r) => (r.mode = "live")));
  assert.equal(b.kind, "single");
  if (b.kind === "single") assert.deepEqual(b.facts.slice(0, 2), [["Venue mark", "$150"], ["Entry (venue)", "$145"]]);
});

test("another market never borrows the pinned mark or SOL size, and stays unsupported", () => {
  const b = brief(edit((r) => {
    r.mode = "live";
    Object.assign(r.positions[0], { id: "1:BTC-PERP", symbol: "BTC-PERP", sizeSol: null, supported: false, unsupportedReason: "unsupported_market", unsupportedReasons: ["unsupported_market"] });
  }));
  assert.equal(b.kind, "single");
  if (b.kind !== "single") return;
  assert.deepEqual([b.symbol, b.subline, b.supported, b.mainReason], ["BTC-PERP", "10000 venue lots · Isolated · Subaccount 1", false, PHOENIX_REASON_TEXT.unsupported_market]);
  assert.deepEqual(b.facts[0], ["Venue mark", "Not read (only the SOL-PERP mark is read)"]);
});

test("several positions are never collapsed into one summary", () => {
  const b = brief(edit((r) => {
    r.mode = "live";
    r.subaccounts.push({ subaccountIndex: 2, marginMode: "isolated", collateralUsd: "80", unrealizedPnlUsd: "-5", marginStatus: "ok", marginErrorCode: null, positionCount: 1 });
    r.positions.push({ ...r.positions[0], id: "2:SOL-PERP", subaccountIndex: 2, sizeLots: "-2000", side: "short", sizeSol: "2", sizeUsd: "300" });
    for (const p of r.positions) Object.assign(p, { supported: false, unsupportedReason: "multiple_positions", unsupportedReasons: ["multiple_positions"] });
  }));
  assert.equal(b.kind, "multiple");
  if (b.kind !== "multiple") return;
  assert.equal(b.title, "2 positions across 2 subaccounts");
  assert.deepEqual(b.rows, ["Subaccount 1 · SOL-PERP · LONG", "Subaccount 2 · SOL-PERP · SHORT"]);
  assert.match(b.body, /does not choose one/);
  assert.ok(!("facts" in b), "no single position's facts are shown");
});

test("empty, no-account and partly unknown accounts are states, not positions", () => {
  const cases: [PhoenixPerpsReport, string][] = [
    [none("empty"), "No open position"],
    [none("no_account", (r) => (r.subaccounts = [])), "No Phoenix trader account"],
    [none("incomplete_context", (r) => { r.hasOpenOrders = null; r.incomplete = ["subaccount:0.orders"]; }), "Account partly unknown"],
  ];
  for (const [r, title] of cases) {
    const b = brief(r);
    assert.equal(b.kind, "state", title);
    if (b.kind === "state") { assert.equal(b.title, title); assert.equal(b.body, phoenixView(r).stateText); }
  }
  const nothing = brief(null);
  assert.equal(nothing.kind, "none");
  if (nothing.kind === "none") assert.match(nothing.body, /Nothing has been assumed/);
});

test("the mode strip names the data plainly", () => {
  assert.deepEqual(modeStrip(true, demoPhoenixPerps(NOW)), { title: "SYNTHETIC DEMO", detail: "No wallet · no live data", tone: "warn" });
  assert.deepEqual(modeStrip(false, edit((r) => (r.mode = "live"))), { title: "PHOENIX SNAPSHOT", detail: "Manual read-only snapshot · private prototype", tone: "accent" });
  assert.deepEqual(modeStrip(false, null), { title: "PRIVATE PROTOTYPE", detail: "No snapshot shown · nothing assumed", tone: "accent" });
});
