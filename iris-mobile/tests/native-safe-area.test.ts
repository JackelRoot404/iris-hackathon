// NQA-01 (native QA, P2): chrome must follow the device's ACTUAL system
// insets (react-native-safe-area-context), not fixed 52/24 constants. The
// reproduced failure: 390dp x 844dp, Android three-button navigation, system
// bar 796..844dp, app tabs 772..820dp, so only 24dp of each tab was above the
// bar. Pure layout model plus source wiring; the rendered geometry is proven
// only by the parent's emulator replay (both navigation modes, 1.0 and 1.3).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CHROME, safeChrome, type EdgeInsets } from "../src/nativeLayout";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const MIN_TARGET = 44;

/** Vertical geometry, in dp, of the header Account action and the tab items
 *  for a full-window (edge-to-edge) root padded by safeChrome(insets). */
function chrome(height: number, insets: EdgeInsets) {
  const root = safeChrome(insets);
  const accountTop = root.paddingTop + CHROME.headerTop;
  const navItemBottom = height - root.paddingBottom - CHROME.navBottom;
  const navItemTop = navItemBottom - CHROME.navItemMin;
  const barTop = height - insets.bottom;
  return { root, accountTop, accountBottom: accountTop + CHROME.accountTarget, navItemTop, navItemBottom, barTop, visibleTab: Math.min(navItemBottom, barTop) - navItemTop };
}
const CASES: [string, number, EdgeInsets][] = [
  ["reproduced 390dp three-button", 844, { top: 24, right: 0, bottom: 48, left: 0 }],
  ["reproduced 320dp three-button", 844, { top: 24, right: 0, bottom: 48, left: 0 }],
  ["gesture navigation", 844, { top: 24, right: 0, bottom: 24, left: 0 }],
  ["tall cutout status bar", 800, { top: 60, right: 0, bottom: 48, left: 0 }],
  ["no system bars", 844, { top: 0, right: 0, bottom: 0, left: 0 }],
];

test("root padding is exactly the actual insets on all four edges", () => {
  for (const [name, , i] of CASES) assert.deepEqual(safeChrome(i), { paddingTop: i.top, paddingRight: i.right, paddingBottom: i.bottom, paddingLeft: i.left }, name);
  assert.deepEqual(safeChrome({ top: 24, right: 48, bottom: 0, left: 0 }), { paddingTop: 24, paddingRight: 48, paddingBottom: 0, paddingLeft: 0 }, "landscape three-button bar on the side");
  assert.deepEqual(safeChrome({ top: Number.NaN, right: -3, bottom: Number.POSITIVE_INFINITY, left: 12.5 }), { paddingTop: 0, paddingRight: 0, paddingBottom: 0, paddingLeft: 12.5 }, "non-finite or negative insets never become layout");
});

test("every tab item is fully above the system bar with a >=44dp target; Account is below the status bar", () => {
  for (const [name, h, i] of CASES) {
    const g = chrome(h, i);
    assert.ok(g.navItemBottom <= g.barTop, `${name}: tab bottom ${g.navItemBottom} is under the system bar at ${g.barTop}`);
    assert.ok(g.visibleTab >= MIN_TARGET, `${name}: only ${g.visibleTab}dp of the tab is unobscured`);
    assert.ok(g.accountTop >= i.top, `${name}: Account top ${g.accountTop} is under the status bar ${i.top}`);
    assert.ok(g.accountBottom - g.accountTop >= MIN_TARGET, name);
  }
  assert.ok(CHROME.navItemMin >= 48 && CHROME.accountTarget >= MIN_TARGET, "touch targets are not shrunk to fit");
});

test("spacing tracks the insets instead of a guessed constant", () => {
  const offsets = CASES.map(([, h, i]) => { const g = chrome(h, i); return [g.accountTop - i.top, g.barTop - g.navItemBottom]; });
  for (const o of offsets) assert.deepEqual(o, offsets[0], "the same breathing room above and below on every device");
});

test("dependency: only the SDK 58 recommended react-native-safe-area-context", () => {
  const pkg = JSON.parse(read("../package.json")) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
  const bundled = JSON.parse(read("../node_modules/expo/bundledNativeModules.json")) as Record<string, string>;
  assert.equal(bundled["react-native-safe-area-context"], "~5.11.1", "Expo SDK 58 recommendation");
  assert.equal(pkg.dependencies["react-native-safe-area-context"], "~5.11.1");
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), ["@react-native-async-storage/async-storage", "@solana-mobile/mobile-wallet-adapter-protocol", "expo", "expo-build-properties", "expo-linking", "expo-notifications", "expo-secure-store", "expo-status-bar", "expo-system-ui", "react", "react-native", "react-native-safe-area-context"]);
  assert.deepEqual(Object.keys(pkg.devDependencies).sort(), ["@types/node", "@types/react", "tsx", "typescript"]);
  const lock = JSON.parse(read("../package-lock.json")) as { packages: Record<string, { version?: string; dependencies?: Record<string, string> }> };
  assert.equal(lock.packages[""].dependencies?.["react-native-safe-area-context"], "~5.11.1");
  assert.match(lock.packages["node_modules/react-native-safe-area-context"]?.version ?? "", /^5\.11\.\d+$/);
  const installed = JSON.parse(read("../node_modules/react-native-safe-area-context/package.json")) as { version: string };
  assert.equal(installed.version, lock.packages["node_modules/react-native-safe-area-context"]?.version);
});

test("wiring: provider at the true root, actual insets on the App root, no constant or screen-size guesses", () => {
  const index = read("../index.ts"), app = read("../App.tsx");
  assert.match(index, /import \{ SafeAreaProvider, initialWindowMetrics \} from "react-native-safe-area-context";/);
  assert.match(index, /createElement\(SafeAreaProvider, \{ initialMetrics: initialWindowMetrics \}, createElement\(App\)\)/);
  assert.match(index, /registerRootComponent\(Root\);/);
  assert.match(app, /import \{ useSafeAreaInsets \} from "react-native-safe-area-context";/);
  const hook = app.indexOf("  const insets = useSafeAreaInsets();"), early = app.indexOf("  if (!ready) {");
  assert.ok(hook > 0 && hook < early, "the inset hook runs on every render, before the loading early return");
  assert.equal(app.split("style={[styles.root, safeChrome(insets)]}").length - 1, 2, "loading and main roots are both inset");
  assert.doesNotMatch(app, /<View style=\{styles\.root\}>/);
  assert.match(app, /header: \{[^}]*paddingTop: CHROME\.headerTop,[^}]*\}/);
  assert.match(app, /nav: \{[^}]*paddingBottom: CHROME\.navBottom[^}]*\}/);
  assert.match(app, /navItem: \{[^}]*minHeight: CHROME\.navItemMin[^}]*\}/);
  assert.match(app, /accountButton: \{ width: CHROME\.accountTarget, height: CHROME\.accountTarget,/);
  assert.doesNotMatch(app, /paddingTop: 52|paddingBottom: 24\b/, "no guessed system-bar constants");
  assert.doesNotMatch(app, /SafeAreaView|Dimensions|StatusBar\.currentHeight|useWindowDimensions/, "no plain-View SafeAreaView or screen/window subtraction");
  assert.doesNotMatch(app + index, /allowFontScaling=\{false\}|maxFontSizeMultiplier/, "font scaling stays on");
});
