// The selected Brief palette: warm paper, ink and teal, exactly the study's
// light tokens, and every text colour readable on every surface it sits on.
import assert from "node:assert/strict";
import test from "node:test";
import { BRIEF_TOKENS, colors, contrast } from "../src/palette";

test("colours are the selected Brief light tokens", () => {
  assert.deepEqual(BRIEF_TOKENS, {
    bg: "#f4f3ef", panel: "#ebeae5", raised: "#e8e7e1", ink: "#18282d", muted: "#56666d", line: "#c9ceca",
    brand: "#225954", brandTint: "#dce7df", red: "#a03e39", green: "#216452", amber: "#785516", amberTint: "#eee7d7",
  });
  assert.deepEqual(colors, {
    bg: "#f4f3ef", card: "#ebeae5", raised: "#e8e7e1", border: "#c9ceca", text: "#18282d", muted: "#56666d",
    accent: "#225954", accentSoft: "#dce7df", onAccent: "#ffffff", good: "#216452", warn: "#785516", warnSoft: "#eee7d7", bad: "#a03e39",
  });
});

test("contrast is the WCAG ratio", () => {
  assert.equal(contrast("#000000", "#ffffff"), 21);
  assert.equal(contrast("#ffffff", "#ffffff"), 1);
  assert.ok(Math.abs(contrast("#777777", "#ffffff") - 4.478) < 0.001);
});

test("every text colour meets 4.5:1 on every surface, including the joined result panel", () => {
  for (const fg of ["text", "muted", "accent", "good", "warn", "bad"] as const)
    for (const bg of ["bg", "card", "raised", "accentSoft", "warnSoft"] as const)
      assert.ok(contrast(colors[fg], colors[bg]) >= 4.5, `${fg} on ${bg}: ${contrast(colors[fg], colors[bg]).toFixed(2)}`);
  assert.ok(contrast(colors.onAccent, colors.accent) >= 4.5, "button text on teal");
  assert.ok(contrast(colors.bg, colors.text) >= 4.5, "selected preset: paper on ink");
});
