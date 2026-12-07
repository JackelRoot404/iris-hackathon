// App chrome for Brief + Cut I. Source-level and supplemental: navigation and
// back behaviour are pinned by tests/brief-nav.test.ts and brief-back.test.ts;
// the emulator pass proves the rendered UI. These checks guard the wiring a
// model test cannot see: three-item chrome, one persistent PerpsPanel mount,
// every retained screen still rendered, hardware back through the model,
// and the read/consent/alert code byte-for-byte unchanged.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

const src = readFileSync(new URL("../App.tsx", import.meta.url), "utf8");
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
const count = (needle: string) => src.split(needle).length - 1;

test("read, consent, watchlist and alert code is byte-for-byte the pre-redesign code", () => {
  const pinned: [string, string][] = [
    ["  const evaluateBoard = useCallback(", "a9b8845ca01a10511ba7ba4087cbb4b82a30df921c2f21f2fc4b473cdf651339"],
    ["  const loadHoldings = useCallback(", "94f0153675ec364d4d569110094091a91f6b8132f7d302d088688ef03f4bd053"],
    ["  const syncHoldings = useCallback(", "abd96a9fb6887168e3fac7a746213f9079804999b4de32565f2f60f948cd8cdc"],
    ["  const runReview = useCallback(", "0c89118936428bb05ad404f99447ff152484bde5c0a0725c0a623de3ab79dd68"],
    ["  const resetHoldings = useCallback(", "fd747587ae17a529d6500f5081fe296e54ba5f38f9af091a095ef51d4d4a965d"],
    ["  const answerOffer = useCallback(", "8dd34e5ad3ed27935a6c88e82ebdb7062e4ff376d33c61b90918c9368d4d73e6"],
    ["  const turnHoldings = useCallback(", "d9994d86278e2b3e061280e29d19618c6ff35067dd64f0759638670e9d5e7170"],
    ["  const toggleWatch = ", "4c60f4845e0ea5c27c7ef170ae7900525f2ffbc8a760cec67867ac19f01cb5d1"],
    ["  const armRule = ", "fde00d3b1e5256db81a21f84cfe2b0faa29392f57741847977af51b2d21ef9f4"],
    ["  const removeRule = ", "4773ff32f4713bca2b6adda18193cd47be5aec70d0b3b465a241c4567d8453eb"],
    ["  const simulate = ", "94b4949b8c82715035f321435952b142fab28d07227dd535cc16f80ab62f2b0b"],
    ["  const disconnect = ", "ada7b3a0156f369daba7580a46d53d45b8e962a2925579e4d118f086170ed16b"],
  ];
  for (const [marker, hash] of pinned) assert.equal(sha(block(src, marker)), hash, marker.trim());
});

test("no new automatic reads: the same service calls at the same call sites", () => {
  assert.ok(src.includes('import { fetchBoard, fetchHoldings, fetchHoldingsConsent, fetchReview, setHoldingsConsent, signOutSeeker } from "./src/api";'));
  const expected: [string, number][] = [["refresh()", 5], ["syncHoldings()", 3], ["loadHoldings()", 4], ["runReview()", 2], ["fetchBoard(", 1], ["fetchHoldings(", 1], ["fetchHoldingsConsent(", 1], ["fetchReview(", 1], ["setHoldingsConsent(", 2], ["signOutSeeker(", 2], ["setInterval(", 2]];
  for (const [needle, n] of expected) assert.equal(count(needle), n, needle);
});

test("chrome: Cut I + IRIS header, status label, separate Account action, three-item nav with active dot", () => {
  assert.doesNotMatch(src, /type Tab =|setTab\(|\["more", "More"\]|\["desk", "Desk"\]/, "the old five-tab bar is gone");
  assert.match(src, /<IrisMark \/>/);
  assert.match(src, /accessibilityLabel="Account and access"/);
  assert.match(src, /<StatusBar style="dark" \/>/);
  assert.match(src, /primaryNav\(page, secondary\)\.map\(\(item\) =>/);
  assert.match(src, /accessibilityRole="tab"/);
  assert.match(src, /accessibilityState=\{\{ selected: item\.selected \}\}/);
  assert.match(src, /<BriefIcon name=\{item\.icon\}/);
  assert.match(src, /\{item\.selected && <View style=\{styles\.navDot\} \/>\}/);
  const header = src.indexOf("style={styles.header}"), scroll = src.indexOf("<ScrollView ref={scrollRef}"), nav = src.indexOf('accessibilityRole="tablist"');
  assert.ok(header > 0 && header < scroll && scroll < nav, "content scrolls between header and nav");
});

test("one persistent PerpsPanel mount; secondary screens hide it rather than unmount it", () => {
  assert.equal(count("<PerpsPanel"), 1);
  assert.match(src, /<View style=\{onPrimary \? null : styles\.hidden\}>\s*<PerpsPanel key=\{conn\?\.token \?\? "offline-demo"\} connection=\{conn\} board=\{board\} now=\{now\} page=\{page\}/);
  assert.match(src, /hidden: \{ display: "none" \}/);
});

test("every retained capability is still rendered and reachable", () => {
  for (const c of ["<DeskScreen", "<MovesScreen", "<CalendarScreen", "<AlertsScreen", "<EvidenceScreen", "<MoreScreen", "<HoldingsCard", "<ReviewCard", "<ReviewScreen", "<HoldingsDetail", "<SeekerCard", "<DetailScreen", "<HoldingsOffer"]) assert.ok(src.includes(c), c);
  assert.match(src, /links=\{<MarketLinks screens=\{CONTEXT_LINKS\}/);
  assert.match(src, /<MarketLinks screens=\{ACCOUNT_LINKS\}/);
  assert.match(src, /SECONDARY_TITLES\[secondary\]/);
  assert.match(src, /onAccount=\{\(\) => applyNav\(openSecondary\(navRef\.current, "account"\)\)\}/);
});

test("hardware back and notification taps go through the pure model", () => {
  assert.match(src, /const sub = BackHandler\.addEventListener\("hardwareBackPress", \(\) => \{/);
  assert.match(src, /const next = backStep\(navRef\.current\);\s*if \(!next\) return false;\s*applyNav\(next\);\s*return true;/);
  assert.match(src, /return \(\) => sub\.remove\(\);/);
  assert.equal(count("applyNav(openNotification(navRef.current, "), 2, "live tap and cold-start tap");
  assert.doesNotMatch(src, /from More\b|in More for/, "copy points at Account");
});
