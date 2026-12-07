import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { parseBoard, boardFreshness, instrumentFreshness, BOARD_STALE_MS } from "../src/core/board";
import { evaluateRule, type AlertRule, type RuleState } from "../src/core/alerts";
import { searchInstruments } from "../src/core/search";
import { parseConnectUrl } from "../src/core/connect";
import { demoBoard } from "../src/core/demoBoard";

const sample = JSON.parse(readFileSync(`${import.meta.dirname}/fixtures/board.json`, "utf8"));
const GEN = Date.parse(sample.generatedAt);

test("accepts a real staging board and keeps every group", () => {
  const b = parseBoard(sample, GEN + 30_000)!;
  assert.ok(b);
  const groups = new Set(b.instruments.map((i) => i.group));
  for (const g of ["crypto", "rates", "fx", "macro", "odds"]) assert.ok(groups.has(g as any), g);
  assert.ok(b.calendar.length > 0);
  assert.ok(b.attribution.length > 0);
});

test("rejects wrong schema, future boards, and drops malformed instruments without zero-filling", () => {
  assert.equal(parseBoard({ ...sample, schemaVersion: 1 }, GEN), null);
  assert.equal(parseBoard({ ...sample, kind: "tape_snapshot" }, GEN), null);
  assert.equal(parseBoard({ ...sample, generatedAt: new Date(GEN + 5 * 60_000).toISOString() }, GEN), null);
  const bad = {
    ...sample,
    instruments: [
      ...sample.instruments.slice(0, 2),
      { ...sample.instruments[0], id: "crypto:ZERO", value: 0 },
      { ...sample.instruments[0], id: "crypto:NAN", value: "12" },
      { ...sample.instruments[0], id: "crypto:BADURL", sourceUrl: "javascript:alert(1)" },
    ],
  };
  const b = parseBoard(bad, GEN)!;
  assert.deepEqual(
    b.instruments.map((i) => i.id),
    sample.instruments.slice(0, 2).map((i: any) => i.id),
  );
});

test("freshness: realtime goes stale in minutes, daily data is judged by its publication date", () => {
  const b = parseBoard(sample, GEN)!;
  const sol = b.instruments.find((i) => i.id === "crypto:SOL")!;
  assert.equal(instrumentFreshness(sol, Date.parse(sol.observedAt) + 60_000), "fresh");
  assert.equal(instrumentFreshness(sol, Date.parse(sol.observedAt) + 11 * 60_000), "stale");
  const ten = b.instruments.find((i) => i.id === "rates:UST10Y");
  if (ten) {
    assert.equal(instrumentFreshness(ten, Date.parse(ten.asOf + "T21:00:00Z") + 2 * 86400_000), "published");
    assert.equal(instrumentFreshness(ten, Date.parse(ten.asOf + "T21:00:00Z") + 6 * 86400_000), "stale");
  }
  assert.equal(boardFreshness(b, GEN + 60_000), "fresh");
  assert.equal(boardFreshness(b, GEN + BOARD_STALE_MS + 1), "stale");
});

test("price alerts work for any priced instrument, using its own observation time", () => {
  const rule: AlertRule = { id: "r1", instrumentId: "crypto:JUP", symbol: "JUP", direction: "above", threshold: 0.3, createdAt: "2026-11-23T00:00:00Z" };
  const obs = (v: number, at: string) => ({ instrumentId: "crypto:JUP", observationId: `dexscreener:crypto:JUP:${at}`, observedAt: at, observedAtMs: Date.parse(at), value: v, source: "dexscreener" });
  let state: RuleState = {};
  state = evaluateRule(rule, state, obs(0.29, "2026-11-23T00:02:00Z"), Date.parse("2026-11-23T00:02:10Z")).state;
  const r = evaluateRule(rule, state, obs(0.31, "2026-11-23T00:04:00Z"), Date.parse("2026-11-23T00:04:10Z"));
  assert.ok(r.event);
  assert.equal(r.event!.symbol, "JUP");
  assert.equal(r.event!.instrumentId, "crypto:JUP");
  const other = evaluateRule({ ...rule, instrumentId: "crypto:SOL" }, state, obs(0.31, "2026-11-23T00:06:00Z"), Date.parse("2026-11-23T00:06:10Z"));
  assert.equal(other.event, undefined, "never fires on another instrument's data");
});

test("command search finds by ticker, name and group words", () => {
  const b = parseBoard(sample, GEN)!;
  assert.equal(searchInstruments(b.instruments, "sol")[0].id, "crypto:SOL");
  assert.equal(searchInstruments(b.instruments, "10y")[0]?.id, "rates:UST10Y");
  assert.ok(searchInstruments(b.instruments, "eur").every((i) => i.group === "fx"));
  assert.ok(searchInstruments(b.instruments, "fed").some((i) => i.group === "odds" || i.id === "rates:EFFR"));
  assert.deepEqual(searchInstruments(b.instruments, ""), []);
});

test("connect links: only https staging origins and well-formed tokens are accepted", () => {
  const good = parseConnectUrl("iris://connect?t=iris_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_&api=https%3A%2F%2Firis-desk-staging.twigzzz28.workers.dev");
  assert.deepEqual(good, { token: "iris_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_", api: "https://iris-desk-staging.twigzzz28.workers.dev" });
  assert.equal(parseConnectUrl("iris://connect?t=short"), null);
  assert.equal(parseConnectUrl("iris://connect?t=iris_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789&api=http%3A%2F%2Fevil.example"), null);
  assert.equal(parseConnectUrl("iris://connect?t=iris_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789&api=https%3A%2F%2Fevil.example"), null);
  assert.equal(parseConnectUrl("https://evil.example/connect?t=iris_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"), null);
  const noApi = parseConnectUrl("iris://connect?t=iris_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789");
  assert.equal(noApi?.api, "https://iris-desk-staging.twigzzz28.workers.dev");
});

test("demo board is clearly labelled and passes the same parser", () => {
  const d = demoBoard(Date.parse("2026-11-23T00:10:00Z"));
  const b = parseBoard(d, Date.parse("2026-11-23T00:10:30Z"))!;
  assert.ok(b);
  assert.equal(b.environment, "demo");
  assert.ok(b.instruments.every((i) => i.source === "fixture"));
  assert.ok(b.moves.length >= 1);
});
