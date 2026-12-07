// Threshold alerts for any priced instrument (crypto price, yield, FX rate,
// odds probability).
//
// A rule fires only on an observed transition between two ordered, fresh,
// contiguous samples taken after the rule existed. Anything else (first
// sample, stale data, a gap, an out-of-order or repeated observation, another
// instrument's data) updates or keeps the baseline without firing.

import { REALTIME_STALE_MS, type Observation } from "./board";
import type { InboxEvent } from "./inbox";

/** Longest gap between samples that still counts as a continuous series. */
export const MAX_GAP_MS = 10 * 60_000;
export const FRESH_FOR_MS = REALTIME_STALE_MS;

export interface AlertRule {
  id: string;
  instrumentId: string;
  symbol: string;
  direction: "above" | "below";
  threshold: number;
  createdAt: string;
}

export interface RuleState {
  last?: { observationId: string; observedAtMs: number; value: number };
}

export interface Evaluation {
  state: RuleState;
  event?: InboxEvent;
}

function isPast(rule: AlertRule, v: number): boolean {
  return rule.direction === "above" ? v >= rule.threshold : v <= rule.threshold;
}

const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");

export function evaluateRule(rule: AlertRule, state: RuleState, o: Observation, nowMs: number): Evaluation {
  if (o.instrumentId !== rule.instrumentId) return { state };
  const last = state.last;
  if (last && o.observedAtMs <= last.observedAtMs) return { state };

  const next: RuleState = { last: { observationId: o.observationId, observedAtMs: o.observedAtMs, value: o.value } };

  // Observations carry whole-second timestamps, so compare at that precision.
  const ruleCreatedMs = Math.floor(Date.parse(rule.createdAt) / 1000) * 1000;
  const eligible =
    last !== undefined &&
    nowMs - o.observedAtMs <= FRESH_FOR_MS &&
    o.observedAtMs - last.observedAtMs <= MAX_GAP_MS &&
    last.observedAtMs >= ruleCreatedMs;

  if (!eligible || isPast(rule, last.value) || !isPast(rule, o.value)) return { state: next };

  return {
    state: next,
    event: {
      id: `${rule.id}:${o.observationId}`,
      ruleId: rule.id,
      instrumentId: rule.instrumentId,
      symbol: rule.symbol,
      direction: rule.direction,
      threshold: rule.threshold,
      observedValue: o.value,
      previousValue: last.value,
      previousObservedAt: iso(last.observedAtMs),
      observationId: o.observationId,
      observedAt: o.observedAt,
      source: o.source,
      firedAtMs: nowMs,
    },
  };
}
