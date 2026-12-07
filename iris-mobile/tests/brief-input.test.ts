// Custom percent: the displayed Unicode minus and an explicit plus are
// accepted without losing any of the four decimal places the exact core uses.
import assert from "node:assert/strict";
import test from "node:test";
import { displayPct, normalizePct } from "../src/briefModel";
import { demoPhoenixPerps, demoPhoenixScenario } from "../src/core/perpsPhoenix";

const NOW = Date.parse("2026-12-02T00:00:00Z");
const ok = (raw: string) => { const r = normalizePct(raw); assert.ok(r.ok, `accept ${JSON.stringify(raw)}`); return r; };

test("ASCII minus, Unicode minus, explicit plus and surrounding space are one value", () => {
  for (const raw of ["-5", "\u22125", " \u22125 ", "-05", "-5.0", "-5.0000"]) assert.deepEqual(ok(raw), { ok: true, value: -5, text: "-5" }, raw);
  for (const raw of ["5", "+5", " +5.00 ", "05"]) assert.deepEqual(ok(raw), { ok: true, value: 5, text: "5" }, raw);
  for (const raw of ["0", "-0", "+0", "\u22120.0000"]) assert.deepEqual(ok(raw), { ok: true, value: 0, text: "0" }, raw);
  assert.deepEqual(ok("\u22122.5974"), { ok: true, value: -2.5974, text: "-2.5974" });
  assert.deepEqual(ok("+50"), { ok: true, value: 50, text: "50" });
  assert.deepEqual(ok("\u221250.0000"), { ok: true, value: -50, text: "-50" });
});

test("anything outside ±50 with up to four decimals is refused, never coerced", () => {
  for (const raw of ["", " ", "-", "\u2212", "+", "50.0001", "-51", "100", "1.23456", "--3", "+-3", "\u2212-3", "3-", "1e1", ".5", "5.", "1,5", "0x10", "NaN", "Infinity", "\u20133", "3 %", "\uFF13"]) {
    const r = normalizePct(raw);
    assert.equal(r.ok, false, `refuse ${JSON.stringify(raw)}`);
    if (!r.ok) assert.match(r.reason, /−50% to \+50%.*four decimal/);
  }
});

test("every four-decimal step keeps its exact ten-thousandth through the core", () => {
  for (let k = -500_000; k <= 500_000; k += 7_919) {
    const abs = Math.abs(k), text = `${k < 0 ? "\u2212" : "+"}${Math.floor(abs / 10_000)}.${String(abs % 10_000).padStart(4, "0")}`;
    const r = ok(text);
    assert.equal(Math.round(r.value * 10_000), k, text);
    assert.equal(r.value, Number(r.text));
  }
});

test("the selected fixture: −5% and the −2.5974% history move stay exact", () => {
  const demo = demoPhoenixPerps(NOW);
  assert.deepEqual(demoPhoenixScenario(demo, ok("\u22125").value), { priceUsd: "142.5", pnlChangeUsd: "-75", crossesEstimate: false });
  assert.deepEqual(demoPhoenixScenario(demo, ok("\u22122.5974").value), { priceUsd: "146.1039", pnlChangeUsd: "-38.961", crossesEstimate: false });
});

test("display carries an explicit sign: Unicode minus or plus, zero unsigned", () => {
  assert.equal(displayPct("-5"), "\u22125%");
  assert.equal(displayPct("3"), "+3%");
  assert.equal(displayPct("-2.5974"), "\u22122.5974%");
  assert.equal(displayPct("0"), "0%");
  assert.equal(displayPct("0.5"), "+0.5%");
});
