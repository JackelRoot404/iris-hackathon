import { test } from "node:test";
import assert from "node:assert/strict";
import { demoPerps, demoHistory, parsePerps, parseHistory, scenario, scenarioGate, nearestEvent, proximity } from "../src/core/perps";

const NOW = Date.parse("2026-12-01T23:00:00Z");
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v));

test("explicit synthetic demo passes the exact parser and is never live", () => {
  const r = parsePerps(demoPerps(NOW), NOW)!;
  assert.ok(r);
  assert.equal(r.mode, "demo");
  assert.equal(r.positions[0].sizeSol, "10");
  assert.equal(parseHistory(demoHistory(NOW), NOW)?.mode, "demo");
});

test("wrong schema, fake links, malformed rows and future timestamps refuse the whole account", () => {
  for (const edit of [
    (r: any) => r.schemaVersion = 2,
    (r: any) => r.sourceUrl = "https://evil.example/",
    (r: any) => r.positions[0].side = "buy",
    (r: any) => r.positions[0].sizeSol = "1e8",
    (r: any) => r.positions[0].pnlUsd = "NaN",
    (r: any) => r.observedAt = new Date(NOW + 61_000).toISOString(),
    (r: any) => r.positions.push(r.positions[0]),
    (r: any) => r.state = "empty",
    (r: any) => r.hasOpenOrders = "false",
  ]) {
    const r = copy(demoPerps(NOW)); edit(r);
    assert.equal(parsePerps(r, NOW), null);
  }
});

test("missing values remain null; unknown account time disables live math even after fresh HTTP", () => {
  const raw = { ...demoPerps(NOW), mode: "live", sourceAt: null };
  raw.positions[0].liquidationPriceUsd = null;
  const r = parsePerps(raw, NOW)!;
  assert.ok(r);
  assert.equal(r.positions[0].liquidationPriceUsd, null);
  assert.match(scenarioGate(r, NOW)!, /timestamp/i);
  assert.equal(scenario(r, -3, NOW), null);
});

test("scenario computes signed PRICE-ONLY change with exact decimal input, not equity or total PnL", () => {
  const r = parsePerps(demoPerps(NOW), NOW)!;
  const down = scenario(r, -5, NOW)!;
  assert.equal(down.priceUsd, "142.5");
  assert.equal(down.pnlChangeUsd, "-75");
  assert.equal(down.crossesEstimate, false);
  assert.equal(scenario(r, -20, NOW)?.crossesEstimate, true);
  r.positions[0].side = "short";
  assert.equal(scenario(r, 3, NOW)?.pnlChangeUsd, "-45");
  r.positions[0].sizeSol = "0.000000001";
  r.mark.priceUsd = "0.000001";
  assert.equal(scenario(r, -5, NOW)?.pnlChangeUsd, "0"); // below USD display resolution
});

test("stale/multi-position/orders/unsupported/demo-live mix/absent size fail closed", () => {
  for (const edit of [
    (r: any) => r.sourceAt = new Date(NOW - 120_001).toISOString(),
    (r: any) => r.mark.observedAt = null,
    (r: any) => r.hasOpenOrders = true,
    (r: any) => r.positions[0].collateralSymbol = "SOL",
    (r: any) => r.positions[0].sizeSol = null,
    (r: any) => r.positions[0].supported = false,
    (r: any) => r.positions.push({ ...r.positions[0], id: "2".repeat(32) }),
  ]) {
    const r = copy(demoPerps(NOW)); edit(r);
    assert.equal(scenario(r, -3, NOW), null);
  }
  assert.equal(scenario(demoPerps(NOW), -50.01, NOW), null);
  assert.equal(scenario(demoPerps(NOW), NaN, NOW), null);
  assert.equal(scenario(demoPerps(NOW), 1.234567, NOW), null);
  assert.equal(scenario(demoPerps(NOW), 0, NOW)?.pnlChangeUsd, "0");
});

test("history only accepts derived chronological daily moves with self-consistent arithmetic", () => {
  const raw = demoHistory(NOW);
  assert.ok(parseHistory(raw, NOW));
  for (const edit of [
    (h: any) => h.days[0].changePct = 100,
    (h: any) => h.days[0].endPriceUsd = "0",
    (h: any) => h.days[0].endAt = h.days[0].startAt,
    (h: any) => h.days[0].startPriceUsd = "Infinity",
    (h: any) => h.days.reverse(),
    (h: any) => h.sourceUrl = "http://www.coingecko.com/en/api",
    (h: any) => h.asOf = new Date(NOW + 120_000).toISOString(),
  ]) {
    const h = copy(raw); edit(h);
    assert.equal(parseHistory(h, NOW), null);
  }
});

test("history expiry and incomplete last-day provenance cannot masquerade as fresh", () => {
  const h = demoHistory(NOW);
  h.asOf = new Date(NOW - 3 * 86400_000).toISOString();
  assert.equal(parseHistory(h, NOW), null);
  const r = demoPerps(NOW);
  assert.equal(proximity(r, NOW), null, "demo never generates live alerts");
});

test("next calendar event is scheduled context only, ignores past and untrusted links", () => {
  const event = { id: "x", kind: "macro" as const, title: "CPI", at: new Date(NOW + 3600_000).toISOString(), source: "bls", sourceUrl: "https://www.bls.gov/schedule/" };
  assert.equal(nearestEvent([event], NOW)?.id, "x");
  assert.equal(nearestEvent([{ ...event, at: new Date(NOW - 1).toISOString() }], NOW), null);
  assert.equal(nearestEvent([{ ...event, sourceUrl: "https://evil.example/" }], NOW), null);
});
