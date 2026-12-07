// History context: bars are the listed daily changes, signed around zero;
// applying one is explicit and only allowed where a scenario can exist.
import assert from "node:assert/strict";
import test from "node:test";
import { historyBars, historyChoice } from "../src/briefModel";
import { demoHistory } from "../src/core/perps";

const NOW = Date.parse("2026-12-02T12:00:00Z");
const days = demoHistory(NOW).days.slice(-6);

test("bars are the actual listed changes, signed around zero, scaled to the largest listed move", () => {
  const bars = historyBars(days);
  assert.equal(bars.length, 6);
  assert.deepEqual(bars.map((b) => b.direction), ["down", "up", "down", "up", "down", "up"]);
  assert.deepEqual(bars.map((b) => b.label), ["\u22122.60%", "+2.00%", "\u22123.27%", "+2.03%", "\u22121.32%", "+0.67%"]);
  const max = Math.max(...days.map((d) => Math.abs(d.changePct)));
  bars.forEach((b, i) => {
    assert.equal(b.changePct, days[i].changePct, "the exact listed value, not a generated one");
    assert.ok(Math.abs(b.magnitude * max - Math.abs(days[i].changePct)) < 1e-12);
    assert.equal(b.key, days[i].endAt);
  });
  assert.equal(Math.max(...bars.map((b) => b.magnitude)), 1);
  assert.deepEqual(historyBars([]), []);
  assert.deepEqual(historyBars([{ ...days[0], changePct: 0 }]).map((b) => [b.direction, b.magnitude, b.label]), [["flat", 0, "0.00%"]]);
});

test("an eligible history choice applies its four-decimal move and returns to Position", () => {
  const c = historyChoice(days[0], { scenarioAvailable: true, expired: false, mode: "demo" });
  assert.deepEqual(c, {
    enabled: true, pctText: "-2.5974", label: "Use \u22122.5974%",
    accessibilityLabel: "Use \u22122.5974% synthetic daily move ending " + days[0].endAt.slice(0, 10),
    selection: `${days[0].startAt.slice(0, 10)} → ${days[0].endAt.slice(0, 10)} UTC (synthetic)`, reason: null, returnToPosition: true,
  });
  assert.equal(historyChoice(days[1], { scenarioAvailable: true, expired: false, mode: "live" }).label, "Use +2%");
  assert.match(historyChoice(days[1], { scenarioAvailable: true, expired: false, mode: "live" }).selection, /\(CoinGecko\)$/);
});

test("history cannot conjure a position, outlive its cache or exceed the range", () => {
  const none = historyChoice(days[0], { scenarioAvailable: false, expired: false, mode: "live" });
  assert.deepEqual([none.enabled, none.returnToPosition], [false, false]);
  assert.match(none.reason!, /no position or sample is substituted/);
  const expired = historyChoice(days[0], { scenarioAvailable: true, expired: true, mode: "demo" });
  assert.deepEqual([expired.enabled, expired.returnToPosition], [false, false]);
  assert.match(expired.reason!, /expired/);
  const huge = historyChoice({ ...days[0], changePct: -50.00005 }, { scenarioAvailable: true, expired: false, mode: "demo" });
  assert.deepEqual([huge.enabled, huge.returnToPosition], [false, false]);
  assert.match(huge.reason!, /±50%/);
  for (const c of [none, expired, huge]) assert.ok(!("reset" in c) && !("sample" in c), "a refused choice never resets to the demo");
});
