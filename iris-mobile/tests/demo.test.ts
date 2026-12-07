import { test } from "node:test";
import assert from "node:assert/strict";

import { buildDemoCross } from "../src/core/demo";
import { evaluateRule, type AlertRule, type RuleState } from "../src/core/alerts";
import { addToInbox } from "../src/core/inbox";

const NOW = Date.parse("2026-11-22T18:00:00Z") + 437;

for (const direction of ["above", "below"] as const) {
  for (const createdOffset of [0, -500, -90_000, -6 * 3_600_000]) {
    test(`demo cross fires exactly once for a ${direction} rule created ${createdOffset}ms ago`, () => {
      const rule: AlertRule = {
        id: "demo",
        instrumentId: "crypto:JUP",
        symbol: "JUP",
        direction,
        threshold: 0.25,
        createdAt: new Date(NOW + createdOffset).toISOString(),
      };
      const series = buildDemoCross(rule, NOW);
      assert.equal(series.length, 2);
      for (const o of series) {
        assert.equal(o.source, "fixture");
        assert.equal(o.instrumentId, "crypto:JUP");
      }
      let state: RuleState = {};
      const events = [];
      for (const o of series) {
        const r = evaluateRule(rule, state, o, NOW);
        state = r.state;
        if (r.event) events.push(r.event);
      }
      assert.equal(events.length, 1);
      assert.equal(addToInbox([], events[0], NOW).notify, true);
    });
  }
}

test("demo cross works for small-unit thresholds without crossing zero", () => {
  const rule: AlertRule = { id: "d", instrumentId: "crypto:BONK", symbol: "BONK", direction: "below", threshold: 0.000002, createdAt: new Date(NOW - 60_000).toISOString() };
  const [a, b] = buildDemoCross(rule, NOW);
  assert.ok(a.value > rule.threshold && b.value < rule.threshold && b.value > 0);
});
