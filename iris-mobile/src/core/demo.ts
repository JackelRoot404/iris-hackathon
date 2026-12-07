// "Simulate a cross": two labelled fixture samples that straddle a rule's
// threshold, both taken after the rule existed and fresh at `nowMs`. They run
// through the same evaluator as live data.

import type { AlertRule } from "./alerts";
import type { Observation } from "./board";

const second = (ms: number) => Math.floor(ms / 1000) * 1000;
const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");

function fixture(rule: AlertRule, value: number, atMs: number): Observation {
  const observedAt = iso(atMs);
  return {
    instrumentId: rule.instrumentId,
    observationId: `fixture:${rule.instrumentId}:${observedAt}`,
    observedAt,
    observedAtMs: atMs,
    value,
    source: "fixture",
  };
}

export function buildDemoCross(rule: AlertRule, nowMs: number): [Observation, Observation] {
  const after = second(nowMs);
  const createdSecond = second(Date.parse(rule.createdAt));
  const firstAt = Math.max(createdSecond, after - 60_000);
  const secondAt = firstAt >= after ? firstAt + 1000 : after;
  // 0.5% either side of the threshold works for $70k BTC and $0.000002 BONK alike.
  const step = Math.abs(rule.threshold) * 0.005 || 0.01;
  const [from, to] = rule.direction === "above" ? [rule.threshold - step, rule.threshold + step] : [rule.threshold + step, rule.threshold - step];
  return [fixture(rule, from, firstAt), fixture(rule, to, secondAt)];
}
