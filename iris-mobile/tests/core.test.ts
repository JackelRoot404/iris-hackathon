import { test } from "node:test";
import assert from "node:assert/strict";

import { parseBoard, observationOf, type Observation } from "../src/core/board";
import { evaluateRule, FRESH_FOR_MS, type AlertRule, type RuleState } from "../src/core/alerts";
import { addToInbox, type InboxEvent } from "../src/core/inbox";

const T0 = Date.parse("2026-11-22T18:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");

function boardWith(value: unknown, atMs: number) {
  return {
    schemaVersion: 2,
    kind: "iris_board",
    environment: "staging",
    generatedAt: iso(atMs),
    instruments: [
      {
        id: "crypto:SOL",
        group: "crypto",
        symbol: "SOL",
        name: "Solana",
        value,
        unit: "usd",
        changeKind: "pct",
        change: { h1: 0.4, h24: 1.2, prior: null },
        cadence: "realtime",
        asOf: iso(atMs),
        observedAt: iso(atMs),
        source: "dexscreener",
        sourceUrl: "https://dexscreener.com/solana/x",
      },
    ],
    calendar: [],
    filings: [],
    moves: [],
    sources: [],
    attribution: [],
  };
}

function obs(price: number, atMs: number): Observation {
  const b = parseBoard(boardWith(price, atMs), atMs);
  assert.ok(b && b.instruments[0], "fixture observation must parse");
  return observationOf(b.instruments[0]);
}

// ---- observation parsing -------------------------------------------------

test("an instrument becomes an observation with a stable id and source", () => {
  const o = obs(150.25, T0);
  assert.equal(o.value, 150.25);
  assert.equal(o.observedAt, "2026-11-22T18:00:00Z");
  assert.equal(o.source, "dexscreener");
  assert.equal(o.observationId, "dexscreener:crypto:SOL:2026-11-22T18:00:00Z");
});

test("rejects missing, zero, negative and non-finite prices instead of showing zero", () => {
  for (const bad of [null, undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, "150"]) {
    const b = parseBoard(boardWith(bad, T0), T0);
    assert.ok(b);
    assert.equal(b.instruments.length, 0, `price ${String(bad)}`);
  }
});

test("rejects a board from the future beyond clock skew", () => {
  assert.equal(parseBoard(boardWith(150, T0 + 5 * 60_000), T0), null);
  assert.ok(parseBoard(boardWith(150, T0 + 30_000), T0), "30s skew is tolerated");
});

// ---- alert evaluation ---------------------------------------------------

const above: AlertRule = { id: "r1", instrumentId: "crypto:SOL", symbol: "SOL", direction: "above", threshold: 150, createdAt: iso(T0 - 60_000) };
const below: AlertRule = { id: "r2", instrumentId: "crypto:SOL", symbol: "SOL", direction: "below", threshold: 140, createdAt: iso(T0 - 60_000) };

function run(rule: AlertRule, series: Array<[number, number]>, nowOffset = 0) {
  let state: RuleState = {};
  const events: InboxEvent[] = [];
  for (const [price, at] of series) {
    const r = evaluateRule(rule, state, obs(price, at), at + nowOffset);
    state = r.state;
    if (r.event) events.push(r.event);
  }
  return { state, events };
}

test("first sample only sets a baseline and never fires", () => {
  assert.equal(run(above, [[155, T0]]).events.length, 0);
});

test("fires once when price crosses up through the threshold", () => {
  const { events } = run(above, [[149, T0], [151, T0 + 120_000]]);
  assert.equal(events.length, 1);
  const e = events[0];
  assert.equal(e.ruleId, "r1");
  assert.equal(e.symbol, "SOL");
  assert.equal(e.threshold, 150);
  assert.equal(e.observedValue, 151);
  assert.equal(e.previousValue, 149);
  assert.equal(e.observationId, "dexscreener:crypto:SOL:2026-11-22T18:02:00Z");
  assert.equal(e.id, "r1:dexscreener:crypto:SOL:2026-11-22T18:02:00Z");
});

test("touching the threshold exactly counts as a cross", () => {
  assert.equal(run(above, [[149, T0], [150, T0 + 120_000]]).events.length, 1);
  assert.equal(run(below, [[141, T0], [140, T0 + 120_000]]).events.length, 1);
});

test("holding above the threshold does not fire again", () => {
  assert.equal(run(above, [[149, T0], [151, T0 + 120_000], [152, T0 + 240_000], [153, T0 + 360_000]]).events.length, 1);
});

test("re-arms after the price returns below the threshold", () => {
  assert.equal(run(above, [[149, T0], [151, T0 + 120_000], [148, T0 + 240_000], [151, T0 + 360_000]]).events.length, 2);
});

test("fires on a downward cross for a below rule", () => {
  const { events } = run(below, [[141, T0], [139.5, T0 + 120_000]]);
  assert.equal(events.length, 1);
  assert.equal(events[0].direction, "below");
});

test("a stale observation never fires an alert", () => {
  let state: RuleState = {};
  state = evaluateRule(above, state, obs(149, T0), T0).state;
  const late = evaluateRule(above, state, obs(151, T0 + 120_000), T0 + 120_000 + FRESH_FOR_MS + 1);
  assert.equal(late.event, undefined);
});

test("an out-of-order or repeated observation is ignored", () => {
  let state: RuleState = {};
  state = evaluateRule(above, state, obs(149, T0 + 120_000), T0 + 120_000).state;
  const older = evaluateRule(above, state, obs(151, T0), T0 + 130_000);
  assert.equal(older.event, undefined);
  assert.deepEqual(older.state, state);
  assert.equal(evaluateRule(above, state, obs(151, T0 + 120_000), T0 + 130_000).event, undefined);
});

test("an unobserved gap re-baselines instead of firing", () => {
  const { events, state } = run(above, [[149, T0], [151, T0 + 30 * 60_000]]);
  assert.equal(events.length, 0);
  assert.equal(state.last?.value, 151);
});

test("samples taken before the rule existed never fire", () => {
  const late: AlertRule = { ...above, createdAt: iso(T0 + 60_000) };
  assert.equal(run(late, [[149, T0], [151, T0 + 30_000]]).events.length, 0);
});

// ---- inbox --------------------------------------------------------------

test("the inbox dedupes by event id and keeps newest first", () => {
  const { events } = run(above, [[149, T0], [151, T0 + 120_000], [148, T0 + 240_000], [151, T0 + 360_000]]);
  let inbox: InboxEvent[] = [];
  inbox = addToInbox(inbox, events[0]).inbox;
  const dup = addToInbox(inbox, events[0]);
  assert.equal(dup.added, false);
  assert.equal(dup.inbox.length, 1);
  inbox = addToInbox(dup.inbox, events[1]).inbox;
  assert.deepEqual(inbox.map((e) => e.id), [events[1].id, events[0].id]);
});

test("an event that expired before delivery is filed but not notified", () => {
  const { events } = run(above, [[149, T0], [151, T0 + 120_000]]);
  const later = addToInbox([], events[0], T0 + 120_000 + 60 * 60_000);
  assert.equal(later.added, true);
  assert.equal(later.notify, false);
  assert.equal(addToInbox([], events[0], T0 + 125_000).notify, true);
});
