// The joined result: explicit sign, exact core text, adaptive rail, and
// failure honesty (a gate or a refusal never shows a number).
import assert from "node:assert/strict";
import test from "node:test";
import { briefResult, normalizePct, signedUsd } from "../src/briefModel";
import { exactPriceScenario } from "../src/core/perps";
import { demoPhoenixPerps, demoPhoenixScenario, phoenixScenarioGate, parsePhoenixPerps } from "../src/core/perpsPhoenix";
import { exactUsd } from "../src/core/perpsPhoenixView";

const NOW = Date.parse("2026-12-02T00:00:00Z");
function run(raw: string, report = demoPhoenixPerps(NOW)) {
  const input = normalizePct(raw);
  const gate = phoenixScenarioGate(report);
  const scenario = input.ok ? demoPhoenixScenario(report, input.value) : null;
  return briefResult({ gate, input, scenario });
}

test("signed USD wraps exactUsd: Unicode minus, explicit plus, unsigned zero, exactUsd unchanged", () => {
  assert.equal(signedUsd("-75"), "\u2212$75");
  assert.equal(signedUsd("45"), "+$45");
  assert.equal(signedUsd("0"), "$0");
  assert.equal(signedUsd("-38.961"), "\u2212$38.961");
  assert.equal(signedUsd("1234567.12345678"), "+$1,234,567.12345678");
  assert.equal(signedUsd(null), "Unavailable");
  assert.equal(signedUsd("1e5"), "Unavailable");
  assert.equal(exactUsd("-75"), "-$75", "the core formatter keeps its own contract");
});

test("the selected fixture: 10 SOL long, mark 150", () => {
  const cases: [string, string, string, "down" | "up" | "flat", string][] = [
    ["-5", "\u2212$75", "$142.5", "down", "\u22125%"],
    ["\u22123", "\u2212$45", "$145.5", "down", "\u22123%"],
    ["+3", "+$45", "$154.5", "up", "+3%"],
    ["0", "$0", "$150", "flat", "0%"],
    ["-2.5974", "\u2212$38.961", "$146.1039", "down", "\u22122.5974%"],
  ];
  for (const [raw, change, price, tone, pct] of cases) {
    const r = run(raw);
    assert.equal(r.kind, "result", raw);
    if (r.kind !== "result") continue;
    assert.deepEqual([r.change, r.price, r.tone, r.pct], [change, price, tone, pct], raw);
    assert.equal(r.rail.scale, 10);
    assert.match(r.heading, /DEMO · PRICE-ONLY PNL CHANGE/);
    assert.match(r.crossing, /does not cross the synthetic estimate\. Not a safety guarantee/);
    assert.ok(r.accessibilityLabel.includes(change) && r.accessibilityLabel.includes(price) && r.accessibilityLabel.includes(pct));
  }
});

test("a large move widens the rail and reports a crossing as a comparison only", () => {
  const r = run("-20");
  assert.equal(r.kind, "result");
  if (r.kind !== "result") return;
  assert.deepEqual([r.change, r.price, r.rail.scale], ["\u2212$300", "$120", 20]);
  assert.match(r.crossing, /crosses the synthetic liquidation estimate\. A comparison, not a liquidation calculation/);
});

test("tone follows the exact PnL sign, not the price direction (short)", () => {
  const input = normalizePct("+5");
  assert.ok(input.ok);
  const scenario = exactPriceScenario({ markPriceUsd: "150", sizeBase: "10", side: "short", liquidationPriceUsd: null }, 5);
  const r = briefResult({ gate: null, input, scenario });
  assert.equal(r.kind, "result");
  if (r.kind !== "result") return;
  assert.deepEqual([r.change, r.tone, r.rail.direction], ["\u2212$75", "down", "up"]);
  assert.match(r.crossing, /No liquidation boundary available/);
});

test("a gate, an invalid entry or a core refusal shows no number", () => {
  const live = parsePhoenixPerps({ ...demoPhoenixPerps(NOW), mode: "live" }, NOW)!;
  const gated = run("-5", live);
  assert.deepEqual(gated, { kind: "unavailable", title: "Scenario unavailable", reason: phoenixScenarioGate(live) });
  const bad = run("-51");
  assert.equal(bad.kind, "invalid");
  if (bad.kind === "invalid") assert.match(bad.reason, /−50% to \+50%/);
  const input = normalizePct("1");
  assert.ok(input.ok);
  const refused = briefResult({ gate: null, input, scenario: null });
  assert.equal(refused.kind, "unavailable");
  for (const r of [gated, bad, refused]) assert.doesNotMatch(JSON.stringify(r), /\$\d/, "no dollar figure on any failure");
});
