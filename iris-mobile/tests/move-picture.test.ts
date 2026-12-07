// Design contract for the selected Brief + Cut I picture components. This
// replaces the rejected pulsing-hero contract (position-hero.png and a
// looping Animated scale): the only pictures are the exact Cut I mark, the
// labelled adaptive rail of the chosen move and signed bars of listed history.
// Source-level and supplemental: behaviour is pinned in tests/brief-*.test.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("no generated hero, no looping animation, no old chevron mark", () => {
  const picture = read("../src/MovePicture.tsx");
  assert.doesNotMatch(picture, /position-hero\.png|history-context\.png|android-icon-foreground\.png/, "generated hero/context pictures and the old mark are retired");
  assert.doesNotMatch(picture, /Animated|\.loop\(|breath|useNativeDriver/, "nothing pulses or loops");
  assert.doesNotMatch(picture, /Flash|candle|live price/i);
});

test("the header mark is the exact Cut I raster, tinted to ink", () => {
  const picture = read("../src/MovePicture.tsx");
  assert.match(picture, /require\("\.\.\/assets\/cut-i-mark\.png"\)/);
  assert.match(picture, /export function IrisMark/);
  assert.match(picture, /tintColor: colors\.text/);
  assert.match(picture, /bddd09aaf577f56693186a48d1af365cd2076b1ac66402abee3455b9e6b5862a/, "source binding recorded next to the asset use");
});

test("the rail and history bars draw model values, not their own numbers", () => {
  const picture = read("../src/MovePicture.tsx");
  assert.match(picture, /export function AdaptiveRail\(\{ rail \}: \{ rail: Rail \}\)/);
  assert.match(picture, /accessibilityLabel=\{rail\.accessibilityLabel\}/);
  assert.match(picture, /rail\.left[\s\S]*rail\.center[\s\S]*rail\.right/, "both scale ends and the zero centre are labelled");
  assert.match(picture, /export function HistoryBars\(\{ bars \}: \{ bars: HistoryBar\[\] \}\)/);
  assert.match(picture, /b\.direction === "down"/, "bars hang below the zero line for falls");
  assert.match(picture, /Not a market chart|Not a forecast/);
  assert.doesNotMatch(picture, /Math\.random|Date\.now/);
});

