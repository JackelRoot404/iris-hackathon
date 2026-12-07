// NQA-03 (native QA, P1): after a valid scenario, entering an invalid or
// refused percent showed "No result for this entry" while the native view kept
// the previous numeric content-desc ("Demo price-only PnL change −$38.961 ...
// $146.1039 ..."), and TalkBack could focus and read it. The invalid branch's
// accessible View carried no label, so a reused/recycled native host kept the
// stale one. Policy: every result-region branch is its own keyed host AND
// always sets an explicit, current, number-free label when no result exists.
// The host model below is a SIMULATION of a recycled Android view (a prop that
// is absent is never cleared); only the parent's TalkBack/AX replay on the
// built APK proves the native behaviour.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { briefResult, normalizePct } from "../src/briefModel";
import { demoPhoenixPerps, demoPhoenixScenario, parsePhoenixPerps, phoenixScenarioGate, type PhoenixPerpsReport } from "../src/core/perpsPhoenix";
import { resultHost } from "../src/nativeLayout";

const NOW = Date.parse("2026-12-02T00:00:00Z");
const DEMO = demoPhoenixPerps(NOW);
const LIVE = parsePhoenixPerps({ ...demoPhoenixPerps(NOW), mode: "live" }, NOW)!;
const src = readFileSync(new URL("../src/PerpsPanel.tsx", import.meta.url), "utf8");
/** Exactly the panel's own derivation: normalizePct -> demoPhoenixScenario -> briefResult. */
function outcome(raw: string, report: PhoenixPerpsReport = DEMO, refuse = false) {
  const input = normalizePct(raw);
  const scenario = refuse ? null : input.ok ? demoPhoenixScenario(report, input.value) : null;
  return briefResult({ gate: phoenixScenarioGate(report), input, scenario });
}
/** A reused native host: props present in an update are applied; an absent
 *  accessibilityLabel leaves the previous content-desc in place. A key change
 *  mounts a fresh host only in React; the native view may still be recycled,
 *  so the model keeps the old content-desc across keys too. */
function host() {
  let desc: string | undefined;
  return { render(o: ReturnType<typeof outcome>) { const h = resultHost(o); if (h.label !== undefined) desc = h.label; return { desc, key: h.key }; } };
}
const NUMERIC = /\$\d|−\$|\+\$|PnL change/;

test("valid -> invalid (51, 52, abc, empty) clears the numeric description", () => {
  for (const bad of ["51", "52", "abc", "", "-50.00001"]) {
    const h = host();
    const before = h.render(outcome("-2.5974"));
    assert.equal(before.desc, "Demo price-only PnL change \u2212$38.961 at synthetic scenario price $146.1039 for a \u22122.5974% move. Not a forecast.");
    const o = outcome(bad);
    assert.equal(o.kind, "invalid", bad);
    const after = h.render(o);
    assert.ok(after.desc !== undefined && !NUMERIC.test(after.desc), `${JSON.stringify(bad)} keeps ${after.desc}`);
    assert.match(after.desc!, /^Check the percent\. No result for this entry\. /);
    if (o.kind === "invalid") assert.ok(after.desc!.endsWith(o.reason), "reads the visible reason");
    assert.notEqual(after.key, before.key, "a distinct keyed host branch");
  }
  const preset = host(); preset.render(outcome("5"));
  assert.doesNotMatch(preset.render(outcome("52")).desc ?? "", NUMERIC, "preset +5 -> 52");
});

test("valid -> refused (core refusal or gate) clears the numeric description", () => {
  const h = host(); h.render(outcome("-2.5974"));
  const refused = outcome("1", DEMO, true);
  assert.equal(refused.kind, "unavailable");
  const r = h.render(refused);
  assert.equal(r.desc, "Scenario unavailable. The exact core refused these inputs. Nothing has been estimated.");
  const g = host(); g.render(outcome("-3"));
  const gated = outcome("-3", LIVE);
  assert.equal(gated.kind, "unavailable");
  const gr = g.render(gated);
  assert.ok(gr.desc !== undefined && !NUMERIC.test(gr.desc), String(gr.desc));
  if (gated.kind === "unavailable") assert.equal(gr.desc, `Scenario unavailable. ${gated.reason}`);
});

test("invalid -> valid shows exactly the new result, never an older one", () => {
  const h = host();
  h.render(outcome("-2.5974")); h.render(outcome("51"));
  const v = h.render(outcome("+3"));
  assert.equal(v.desc, "Demo price-only PnL change +$45 at synthetic scenario price $154.5 for a +3% move. Not a forecast.");
  assert.equal(v.key, "result");
  const hosts = new Set([outcome("-5"), outcome("51"), outcome("1", DEMO, true)].map((o) => resultHost(o).key));
  assert.equal(hosts.size, 3, "result / invalid / unavailable are three distinct keys");
});

test("wiring: both branches are keyed hosts with the explicit current label", () => {
  assert.match(src, /  const resultAx = resultHost\(outcome\);\n/);
  assert.match(src, /\{outcome\.kind === "result" \? <Fragment key=\{resultAx\.key\}>\s*<View accessible accessibilityLabel=\{resultAx\.label\}>/);
  assert.match(src, /<\/Fragment> : <View key=\{resultAx\.key\} accessible accessibilityLabel=\{resultAx\.label\}>/);
  assert.doesNotMatch(src, /<View accessible>/, "no accessible host without an explicit label");
  assert.doesNotMatch(src, /accessibilityLabel=\{outcome\.accessibilityLabel\}/);
  assert.match(src, /<TextInput value=\{pct\} onChangeText=\{choose\} keyboardType="numbers-and-punctuation" accessibilityLabel="Custom scenario price change percent"/, "the input itself is unchanged");
});
