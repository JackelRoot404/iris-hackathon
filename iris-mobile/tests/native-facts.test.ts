// NQA-02 (native QA, P2): at 320dp and font scale 1.3 the Position facts
// split "$150" into "$1/50", "$145" into "$1/45" and "Unavailable" into three
// mid-word lines, because each label and its value shared one 120dp row.
// Policy: the label is stacked above its value and a cell's minimum width grows
// with the user's font scale and the longest value, so flex wrap gives every
// value one full line. Text is never shrunk, truncated or unscaled. Pure layout
// model plus source wiring; the rendered result is proven only by the parent's
// emulator replay.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { briefPosition } from "../src/briefModel";
import { demoPhoenixPerps, parsePhoenixPerps } from "../src/core/perpsPhoenix";
import { phoenixView } from "../src/core/perpsPhoenixView";
import { FACT_FONT, FACT_GAP, factCell } from "../src/nativeLayout";

const NOW = Date.parse("2026-12-02T20:00:00Z");
const src = readFileSync(new URL("../src/PerpsPanel.tsx", import.meta.url), "utf8");
/** Conservative one-line width of tabular/sans text: 0.62em per character. */
const textWidth = (text: string, fontScale: number) => text.length * FACT_FONT * fontScale * 0.62;
const LABEL_GAP = 8; // the old row gap between label and value
/** Yoga flex-wrap model: cells of the same basis share a line while their
 *  bases plus gaps fit, then grow equally to fill it. */
function valueWidth(windowWidth: number, fontScale: number, facts: [string, string][]) {
  const content = windowWidth - 32; // ScrollView body paddingHorizontal 16
  const cell = factCell(fontScale, facts.map(([, v]) => v));
  const perLine = Math.max(1, Math.floor((content + FACT_GAP) / (cell.flexBasis + FACT_GAP)));
  const width = (content - (perLine - 1) * FACT_GAP) / perLine;
  return facts.map(([label, value]) => ({ value, room: cell.flexDirection === "column" ? width : width - textWidth(label, fontScale) - LABEL_GAP, needs: textWidth(value, fontScale) }));
}
const demo = briefPosition(demoPhoenixPerps(NOW), phoenixView(demoPhoenixPerps(NOW)));
const demoFacts = demo.kind === "single" ? demo.facts : [];
const longFacts: [string, string][] = [["Venue mark", "$1,234,567.12345678"], ["Entry (venue)", "$1,234,560.5"], ["Position PnL", "Unavailable"], ["Leverage", "Unavailable"]];

test("the reproduced 320dp / font 1.3 demo facts each get one full line", () => {
  assert.deepEqual(demoFacts, [["Synthetic mark", "$150"], ["Synthetic entry", "$145"], ["Position PnL", "Unavailable"], ["Leverage", "Unavailable"]], "values come unchanged from the existing model");
  for (const f of valueWidth(320, 1.3, demoFacts)) assert.ok(f.needs <= f.room, `${f.value} needs ${f.needs.toFixed(1)}dp, has ${f.room.toFixed(1)}dp`);
});

test("every width and font scale keeps each value on one line, including long exact venue decimals", () => {
  for (const w of [320, 360, 390, 412]) for (const fs of [1, 1.15, 1.3, 1.5, 2]) for (const facts of [demoFacts, longFacts]) {
    for (const f of valueWidth(w, fs, facts)) assert.ok(f.needs <= f.room, `${w}dp x${fs}: ${f.value} needs ${f.needs.toFixed(1)}dp, has ${f.room.toFixed(1)}dp`);
  }
});

test("label stacks above value; the cell grows with font scale; wide screens still pair cells", () => {
  const a = factCell(1, ["$150"]), b = factCell(1.3, ["$150"]), c = factCell(Number.NaN, ["$150"]);
  assert.equal(a.flexDirection, "column");
  assert.ok(b.flexBasis > a.flexBasis, "larger text gets a wider cell, not smaller text");
  assert.equal(c.flexBasis, a.flexBasis, "an unknown font scale is treated as 1, never as smaller");
  assert.equal(factCell(0.85, ["$150"]).flexBasis, a.flexBasis, "a small font scale never shrinks the cell below its default");
  const content = 390 - 32;
  assert.ok(2 * a.flexBasis + FACT_GAP <= content, "390dp at 1.0 keeps two facts per line");
});

test("wiring: PerpsPanel uses the live font scale and stacked cells; text is not shrunk or truncated", () => {
  assert.match(src, /import \{ Linking, Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions \} from "react-native";/);
  assert.match(src, /import \{ FACT_GAP, factCell(, [A-Za-z]+)* \} from "\.\/nativeLayout";/);
  assert.match(src, /  const \{ fontScale \} = useWindowDimensions\(\);\n/);
  assert.match(src, /\{summary\.facts\.map\(\(\[label, value\]\) => <View key=\{label\} style=\{factCell\(fontScale, summary\.facts\.map\(\(\[, v\]\) => v\)\)\}>/);
  assert.match(src, /<Text style=\{s\.factLabel\}>\{label\}<\/Text>\s*<Text style=\{s\.factValue\}>\{value\}<\/Text>/);
  assert.match(src, /facts: \{[^}]*columnGap: FACT_GAP[^}]*\}/);
  assert.match(src, /factValue: \{ color: colors\.text, fontSize: 12, /, "value font size unchanged");
  assert.doesNotMatch(src, /\n  fact: \{/, "the old side-by-side row cell is gone");
  assert.doesNotMatch(src, /numberOfLines|adjustsFontSizeToFit|ellipsizeMode|allowFontScaling|maxFontSizeMultiplier|minimumFontScale/, "no truncation, shrinking or font-scale disabling");
});
