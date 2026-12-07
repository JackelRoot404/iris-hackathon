// PerpsPanel composition for Brief + Cut I. Source-level and supplemental:
// the behaviour it wires is pinned by the pure model tests (brief-*.test.ts);
// the emulator pass proves the rendered UI. These checks guard the parts a
// model test cannot see: one persistent mount, result before controls, the
// raw reader result going straight into the strict parser, and the consent
// and race guards kept byte-for-byte.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

const src = readFileSync(new URL("../src/PerpsPanel.tsx", import.meta.url), "utf8");
function block(s: string, marker: string): string {
  const i = s.indexOf(marker);
  assert.ok(i >= 0, `missing ${JSON.stringify(marker)}`);
  let d = 0;
  for (let k = s.indexOf("{", i); k < s.length; k++) {
    if (s[k] === "{") d++;
    else if (s[k] === "}" && --d === 0) return s.slice(i, k + 1);
  }
  throw new Error("unbalanced");
}
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

test("wallet discovery replaces Phoenix reads while synthetic scenario stays explicit", () => {
 assert.match(src, /<WalletDiscoveryPanel/);
 assert.doesNotMatch(src, /fetchPerpsConsent\(c\)|offerConsent\(|readPosition\(/);
 assert.match(src, /useState\(false\)/);
 assert.match(src, /Explore synthetic scenario/);
});
test("raw activity is parsed in its panel and history remains strictly parsed", () => {
 const discovery = readFileSync(new URL("../src/WalletDiscoveryPanel.tsx", import.meta.url), "utf8");
 assert.match(discovery, /parseDiscovery\(r.body\)/);
 assert.doesNotMatch(discovery, /setRaw|rawRef|AsyncStorage/);
 assert.match(src, /parseHistory\(result.body, Date.now\(\)\)/);
});

test("one persistent mount renders a page; nothing is unmounted by switching", () => {
  assert.match(src, /export function PerpsPanel\(\{ connection: c, board, now, page, onNavigate, onAccount, links \}: \{ connection: Connection \| null; board: Board \| null; now: number; page: PrimaryPage; onNavigate: \(p: PrimaryPage\) => void; onAccount: \(\) => void; links: ReactNode \}\)/);
  for (const p of ["position", "context", "sources"]) assert.match(src, new RegExp(`page === "${p}" && `), p);
  assert.doesNotMatch(src, /if \(page[^\n]*\) return/, "no early return that would skip hooks or state");
});

test("Position: editorial heading, short summary, joined result/price/rail BEFORE controls, then disclosure", () => {
  const order = ["Start with your wallet.", "{summary.kind === \"single\" ? <View style={s.instrument}>", "s.result", "<AdaptiveRail rail={", "Choose a price move", "accessibilityLabel=\"Custom scenario price change percent\"", "Inspect source & assumptions", "Try a historical-sized move", "Explore synthetic scenario"];
  const at = order.map((n) => src.indexOf(n));
  at.forEach((i, k) => assert.ok(i > 0, `missing ${order[k]}`));
  assert.deepEqual([...at].sort((a, b) => a - b), at, "composition order");
  assert.match(src, /const summary = briefPosition\(report, view\);/);
  assert.match(src, /briefResult\(\{ gate, input, scenario \}\)/);
  assert.match(src, /const input = normalizePct\(pct\);/);
  assert.match(src, /const scenario = report && input\.ok \? demoPhoenixScenario\(report, input\.value\) : null;/);
  assert.match(src, /fontFamily: "serif"/, "editorial serif heading");
  assert.match(src, /accessibilityState=\{\{ selected:/, "presets expose their selected state");
  assert.match(src, /accessibilityLiveRegion="polite"/);
});

test("Context: signed listed history, explicit eligible choice, event, market links", () => {
  assert.match(src, /<HistoryBars bars=\{historyBars\(shownDays\)\} \/>/);
  assert.match(src, /const shownDays = history \? history\.days\.slice\(-6\) : \[\];/);
  const apply = block(src, "  function applyHistory(");
  assert.match(apply, /if \(!choice\.enabled\) return;/);
  assert.match(apply, /onNavigate\("position"\)/);
  assert.doesNotMatch(apply, /switchSample|setReport|setSample|setHistory|demoPhoenixPerps|demoHistory/, "history never resets to or substitutes a demo");
  assert.match(src, /scenarioAvailable: !!report && gate === null/);
  assert.match(src, /\{links\}/);
  assert.match(src, /NEXT SOURCED EVENT/);
});

test("Sources: the full provenance wall, every subaccount, only when a report exists", () => {
  const i = src.indexOf('page === "sources" && ');
  const sources = src.slice(i);
  for (const n of ["view.badge", "view.provenance.map", "view.orders", "view.sources.map", "view.gaps.map", "view.stateText", "view.subaccounts.map", "sub.empty", "p.reasons.map", "!p.supported", "DEMO_SCENARIO_ASSUMPTIONS", "EVIDENCE & LIMITS", "onAccount"]) assert.ok(sources.includes(n), n);
  assert.match(sources, /\{report && view && <View/);
  assert.match(sources, /Collateral and unrealized PnL belong to the whole subaccount/);
});

test("touch targets and copy fit the new chrome", () => {
  assert.match(src, /minHeight: 44/);
  assert.doesNotMatch(src, /from More\b/, "the More tab is now the Account screen");
  assert.doesNotMatch(src, /Animated|MovePicture \}|<MovePicture/);
});
