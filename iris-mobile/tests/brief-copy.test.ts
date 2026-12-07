// BCR-01: consent copy must name a destination that exists. The More tab was
// replaced by the header Account screen, whose "Read-only access" field holds
// the holdings/review consent. Views AND shared .ts message tables are
// scanned; exported failure text is also exercised directly.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { SECONDARY_TITLES } from "../src/briefModel";
import { HOLDINGS_FAILURE_TEXT } from "../src/core/holdings";

const root = new URL("../", import.meta.url);
function sourceFiles(dir: URL, rel = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sourceFiles(new URL(`${e.name}/`, dir), `${rel}${e.name}/`) : /\.tsx?$/.test(e.name) ? [`${rel}${e.name}`] : []);
}
const files = ["App.tsx", ...sourceFiles(new URL("src/", root), "src/")];
/** Source text with the arrow escapes the views use turned into the arrow. */
const read = (f: string) => readFileSync(new URL(f, root), "utf8").replace(/\{"\\u2192"\}/g, "\u2192").replace(/\\u2192/g, "\u2192");
const MORE_DESTINATION = /\b(?:in|from|to|open|under|via)\s+(?:the\s+)?More\b(?!\s+tab\))|\bMore\s*\u2192/;

test("the scan covers every user-facing view file", () => {
  for (const f of ["App.tsx", "src/PerpsPanel.tsx", "src/HoldingsViews.tsx", "src/ReviewViews.tsx", "src/MovePicture.tsx", "src/BriefIcons.tsx", "src/core/holdings.ts"]) assert.ok(files.includes(f), f);
});

test("no user-facing copy sends people to the removed More tab", () => {
  const hits = files.flatMap((f) => read(f).split("\n").map((line, i) => [f, i + 1, line] as const).filter(([, , l]) => MORE_DESTINATION.test(l)));
  assert.deepEqual(hits.map(([f, n, l]) => `${f}:${n}: ${l.trim()}`), []);
  // The historical note on the Account screen is not a destination.
  assert.ok(!MORE_DESTINATION.test("read-only access (formerly the More tab)."));
  assert.ok(MORE_DESTINATION.test("Turn it off any time in More.") && MORE_DESTINATION.test("Turn it back on in More \u2192 Read-only access."));
});

test("consent surfaces point at Account \u2192 Read-only access, which exists", () => {
  assert.equal(SECONDARY_TITLES.account, "Account & access");
  const app = read("App.tsx");
  assert.match(app, /accessibilityLabel="Account and access"/, "the header Account action");
  assert.match(app, /label="Read-only access"/, "the consent field on the Account screen");
  assert.match(read("src/HoldingsViews.tsx"), /Turn it off any time in Account \u2192 Read-only access\. Signing out turns it off too\./);
  assert.match(read("src/ReviewViews.tsx"), /Turn it back on in Account \u2192 Read-only access\./);
});

test("shared holdings failure messages name existing Account destinations", () => {
  assert.equal(HOLDINGS_FAILURE_TEXT.consent_required, "Holdings and the trader review are off for this sign-in. Turn them on in Account \u2192 Read-only access.");
  assert.equal(HOLDINGS_FAILURE_TEXT.unauthorized, "Your Seeker session has ended. Sign in again from Account.");
  for (const [kind, text] of Object.entries(HOLDINGS_FAILURE_TEXT)) assert.ok(!MORE_DESTINATION.test(text), kind);
});
