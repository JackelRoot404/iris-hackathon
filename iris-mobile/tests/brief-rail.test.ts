// The sensitivity rail: adaptive minimum ±10%, expands for larger chosen
// moves, zero always at the centre. A picture of the chosen move only.
import assert from "node:assert/strict";
import test from "node:test";
import { adaptiveRail } from "../src/briefModel";

test("the minimum scale is ±10% with zero at the centre", () => {
  const r = adaptiveRail(-3);
  assert.equal(r.scale, 10);
  assert.deepEqual([r.left, r.center, r.right], ["\u221210%", "0", "+10%"]);
  assert.equal(r.dot, 0.35);
  assert.deepEqual([r.rangeStart, r.rangeWidth], [0.35, 0.15]);
  assert.equal(r.direction, "down");
  assert.match(r.caption, /adaptive scale/);
  assert.match(r.accessibilityLabel, /−3% .*±10% scale.*Not a market chart/);
});

test("zero sits exactly on the centre line with no range", () => {
  const r = adaptiveRail(0);
  assert.deepEqual([r.scale, r.dot, r.rangeStart, r.rangeWidth, r.direction], [10, 0.5, 0.5, 0, "flat"]);
});

test("the scale expands in tens only for larger selected moves", () => {
  const cases: [number, number, number][] = [[10, 10, 1], [-10, 10, 0], [10.5, 20, 0.7625], [-25, 30, 1 / 12], [50, 50, 1], [-50, 50, 0], [4.9999, 10, 0.749995]];
  for (const [pct, scale, dot] of cases) {
    const r = adaptiveRail(pct);
    assert.equal(r.scale, scale, `scale for ${pct}`);
    assert.ok(Math.abs(r.dot - dot) < 1e-12, `dot for ${pct}: ${r.dot}`);
    assert.ok(r.dot >= 0 && r.dot <= 1);
    assert.equal(r.left, `\u2212${scale}%`);
    assert.equal(r.right, `+${scale}%`);
    assert.ok(Math.abs(r.rangeStart + r.rangeWidth - Math.max(0.5, r.dot)) < 1e-12, "range runs from the centre to the dot");
    assert.equal(r.direction, pct > 0 ? "up" : "down");
  }
});
