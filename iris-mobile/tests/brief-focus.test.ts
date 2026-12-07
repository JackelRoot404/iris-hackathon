// BCR-04: screen-reader focus follows non-tab navigation to the destination
// heading, as the selected Brief's navigate(next, focusHeading) does; tab
// presses keep focus on the tab; an applied history move is announced once.
// The controller is pure (injected scheduler and focus adapter), so these are
// behaviour tests; App/PerpsPanel wiring is pinned minimally at the end. Not a
// TalkBack test: real focus on a device is the parent's emulator gate.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { FOCUS_DELAY_MS, NO_FOCUS, createFocusController, focusTargetOf, type FocusKey, type FocusTarget } from "../src/a11yFocus";
import { ROOT_NAV, backStep, goPrimary, historyAnnouncement, historyChoice, openNotification, openSecondary, type NavState } from "../src/briefModel";
import { demoHistory } from "../src/core/perps";

function rig() {
  const focused: object[] = [], announced: string[] = [];
  let queue: { run: () => void; live: boolean }[] = [];
  let cancelled = 0;
  const delays: number[] = [];
  const f = createFocusController(
    { focus: (n) => focused.push(n), announce: (t) => announced.push(t) },
    (run, ms) => { delays.push(ms); const job = { run, live: true }; queue.push(job); return () => { if (job.live) { job.live = false; cancelled++; } }; },
  );
  const flush = () => { const q = queue; queue = []; for (const j of q) if (j.live) { j.live = false; j.run(); } };
  const mount = (key: FocusKey, laidOut = true) => { const node = { key }; f.ref(key)(node); if (laidOut) f.layout(key)(); return node; };
  return { f, focused, announced, flush, mount, pending: () => queue.filter((j) => j.live).length, cancelled: () => cancelled, delays };
}
const T = (n: NavState): FocusTarget => focusTargetOf(n);
const at = (page: NavState["page"]) => goPrimary(ROOT_NAV, page);

test("destination keys follow what App renders, innermost first", () => {
  assert.deepEqual(T(ROOT_NAV), { key: "page:position", id: "page:position" });
  assert.deepEqual(T(at("sources")), { key: "page:sources", id: "page:sources" });
  for (const s of ["desk", "moves", "calendar", "alerts", "account"] as const) assert.equal(T(openSecondary(ROOT_NAV, s)).key, `screen:${s}`);
  const desk = openSecondary(at("context"), "desk");
  assert.deepEqual(T({ ...desk, detailId: "sol" }), { key: "detail", id: "detail:sol" });
  assert.deepEqual(T(openNotification(ROOT_NAV, "e1")), { key: "evidence", id: "evidence:e1" });
  assert.equal(T({ ...desk, holdingOpen: true }).key, "holding");
  assert.equal(T({ ...desk, reviewOpen: true }).key, "review");
  assert.equal(T({ ...desk, holdingOpen: true, detailId: "sol" }).key, "holding", "holding detail draws over the rest");
  assert.notEqual(T(openNotification(ROOT_NAV, "e1")).id, T(openNotification(ROOT_NAV, "e2")).id, "a different evidence item is a new destination");
});

test("launch does not move focus; a non-tab navigation focuses the laid-out destination heading after a deferred tick", () => {
  const r = rig();
  const pos = r.mount("page:position");
  r.f.observe(T(ROOT_NAV));
  r.flush();
  assert.deepEqual(r.focused, [], "first observation is the launch, not a navigation");
  const acct = r.mount("screen:account");
  r.f.observe(T(openSecondary(ROOT_NAV, "account")));
  assert.deepEqual(r.focused, [], "never synchronously during the commit");
  r.flush();
  assert.deepEqual(r.focused, [acct]);
  assert.deepEqual(r.delays, [FOCUS_DELAY_MS]);
  r.f.observe(T(backStep(openSecondary(ROOT_NAV, "account"))!));
  r.flush();
  assert.deepEqual(r.focused, [acct, pos], "back returns focus to the page heading");
});

test("a freshly mounted heading is focused only after its layout", () => {
  const r = rig();
  r.mount("page:position");
  r.f.observe(T(ROOT_NAV));
  const sources = { key: "sources" };
  r.f.ref("page:sources")(sources);
  r.f.observe(T(at("sources")));
  r.flush();
  assert.deepEqual(r.focused, [], "mounted but not laid out yet");
  r.f.layout("page:sources")();
  r.flush();
  assert.deepEqual(r.focused, [sources]);
  r.f.layout("page:sources")();
  r.flush();
  assert.deepEqual(r.focused, [sources], "a later relayout does not steal focus again");
});

test("hidden, unmounted and stale headings are never focused", () => {
  const r = rig();
  r.mount("page:position");
  r.f.observe(T(ROOT_NAV));
  // Account opens; its heading never mounts. The hidden Position heading must not be used.
  r.f.observe(T(openSecondary(ROOT_NAV, "account")));
  r.flush();
  assert.deepEqual(r.focused, []);
  // A heading that unmounted is forgotten.
  const old = r.mount("screen:desk");
  r.f.ref("screen:desk")(null);
  r.f.observe(T(openSecondary(ROOT_NAV, "desk")));
  r.flush();
  r.f.layout("screen:desk")();
  r.flush();
  assert.ok(!(r.focused as object[]).includes(old), "no stale node after unmount");
  // Its replacement is focused once laid out.
  const fresh = r.mount("screen:desk");
  r.flush();
  assert.deepEqual(r.focused, [fresh]);
  // A registered heading for a destination that is not the visible one is ignored.
  const r2 = rig();
  r2.mount("page:position");
  r2.mount("page:sources");
  r2.f.observe(T(ROOT_NAV));
  r2.f.observe(T(openSecondary(ROOT_NAV, "calendar")));
  r2.f.layout("page:sources")();
  r2.flush();
  assert.deepEqual(r2.focused, []);
});

test("tab presses keep focus on the tab and cancel any pending destination focus", () => {
  const r = rig();
  r.mount("page:position"); r.mount("page:context"); r.mount("page:sources"); r.mount("screen:account");
  r.f.observe(T(ROOT_NAV));
  r.f.observe(T(openSecondary(ROOT_NAV, "account")));
  assert.equal(r.pending(), 1);
  r.f.tab(T(at("context")));
  assert.equal(r.pending(), 0, "the pending Account focus is cancelled");
  r.f.observe(T(at("context")));
  r.flush();
  assert.deepEqual(r.focused, [], "a tab press does not move focus");
  r.f.tab(T(at("context")));
  r.f.observe(T(at("context")));
  r.f.observe(T(at("sources")));
  r.flush();
  assert.equal(r.focused.length, 1, "a later in-content navigation still focuses");
});

test("rapid navigation focuses only the final destination", () => {
  const r = rig();
  r.mount("page:position");
  const acct = r.mount("screen:account"), desk = r.mount("screen:desk");
  r.f.observe(T(ROOT_NAV));
  r.f.observe(T(openSecondary(ROOT_NAV, "account")));
  r.f.observe(T(openSecondary(ROOT_NAV, "desk")));
  assert.equal(r.cancelled(), 1, "the superseded attempt is cancelled");
  r.flush();
  assert.deepEqual(r.focused, [desk]);
  assert.ok(!r.focused.includes(acct));
});

test("an applied history move is announced once, with the destination focus", () => {
  const r = rig();
  const pos = r.mount("page:position");
  r.mount("page:context");
  r.f.observe(T(ROOT_NAV));
  r.f.tab(T(at("context")));
  r.f.observe(T(at("context")));
  const c = historyChoice(demoHistory(Date.parse("2026-12-02T12:00:00Z")).days.slice(-6)[0], { scenarioAvailable: true, expired: false, mode: "demo" });
  const text = historyAnnouncement(c);
  r.f.announceOnArrival("page:position", text);
  r.f.observe(T(ROOT_NAV));
  r.f.observe(T(ROOT_NAV)); // rerender before the deferred tick
  r.flush();
  r.f.observe(T(ROOT_NAV)); // rerender after
  r.flush();
  assert.deepEqual(r.focused, [pos]);
  assert.deepEqual(r.announced, [text], "exactly one announcement");
});

test("an announcement is dropped if its destination is not reached", () => {
  const r = rig();
  r.mount("page:position"); r.mount("page:context"); r.mount("screen:desk");
  r.f.observe(T(at("context")));
  r.f.announceOnArrival("page:position", "Selected history move");
  r.f.observe(T(openSecondary(at("context"), "desk")));
  r.flush();
  r.f.observe(T(ROOT_NAV));
  r.flush();
  assert.deepEqual(r.announced, [], "never replayed on a later, unrelated navigation");
  r.f.announceOnArrival("page:position", "already here");
  r.f.observe(T(at("sources")));
  r.f.observe(T(ROOT_NAV));
  r.flush();
  assert.deepEqual(r.announced, [], "an arrival for the page already shown is not kept for later");
});

test("the history announcement states the exact move and dates, and is not a forecast", () => {
  const days = demoHistory(Date.parse("2026-12-02T12:00:00Z")).days.slice(-6);
  const down = historyAnnouncement(historyChoice(days[0], { scenarioAvailable: true, expired: false, mode: "demo" }));
  assert.equal(down, "Selected synthetic daily move minus 2.5974 percent, 2026-11-26 to 2026-11-27 UTC, applied on Position. Not a forecast.");
  const up = historyAnnouncement(historyChoice(days[1], { scenarioAvailable: true, expired: false, mode: "live" }));
  assert.equal(up, "Selected CoinGecko daily move plus 2 percent, 2026-11-27 to 2026-11-28 UTC, applied on Position. Not a forecast.");
  assert.doesNotMatch(down + up, /\u2192|\u2212|predict|expect|will /i);
});

test("unmount cleanup cancels pending focus and ignores late callbacks", () => {
  const r = rig();
  r.mount("page:position");
  r.f.observe(T(ROOT_NAV));
  const acct = r.mount("screen:account");
  r.f.observe(T(openSecondary(ROOT_NAV, "account")));
  r.f.dispose();
  assert.equal(r.pending(), 0);
  r.flush();
  r.f.layout("screen:account")();
  r.f.observe(T(openSecondary(ROOT_NAV, "desk")));
  r.f.ref("screen:desk")(acct);
  r.flush();
  assert.deepEqual(r.focused, []);
  assert.deepEqual(r.announced, []);
  for (const fn of [() => NO_FOCUS.observe(T(ROOT_NAV)), () => NO_FOCUS.ref("page:position")({}), () => NO_FOCUS.layout("page:position")(), () => NO_FOCUS.tab(T(ROOT_NAV)), () => NO_FOCUS.announceOnArrival("page:position", "x"), () => NO_FOCUS.dispose()]) fn();
  assert.equal(NO_FOCUS.ref("page:position"), NO_FOCUS.ref("page:position"), "stable no-op callbacks");
});

test("ref and layout callbacks are stable per key, so rerenders do not re-register", () => {
  const f = createFocusController({ focus() {}, announce() {} }, () => () => {});
  assert.equal(f.ref("page:position"), f.ref("page:position"));
  assert.equal(f.layout("screen:desk"), f.layout("screen:desk"));
  assert.notEqual(f.ref("page:position"), f.ref("page:sources"));
});

// ---- minimal wiring (source-level, supplemental)
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("App drives the installed RN 0.88 accessibility API through the controller", () => {
  const app = read("../App.tsx");
  assert.match(app, /AccessibilityInfo\.sendAccessibilityEvent\(node as HostInstance, "focus"\)/);
  assert.match(app, /AccessibilityInfo\.announceForAccessibility\(text\)/);
  assert.doesNotMatch(app, /setAccessibilityFocus|findNodeHandle/, "no deprecated numeric-tag focus");
  assert.match(app, /const \[focus\] = useState<FocusController>\(\(\) => createFocusController\(/, "one controller from the first render");
  assert.match(app, /useEffect\(\(\) => \(\) => focus\.dispose\(\), \[focus\]\);/, "disposed on unmount");
  assert.match(app, /if \(ready\) focus\.observe\(focusTargetOf\(navRef\.current\)\);/);
  assert.match(app, /<FocusContext\.Provider value=\{focus\}>/);
  const tab = app.slice(app.indexOf('accessibilityRole="tab"'), app.indexOf('accessibilityRole="tab"') + 400);
  assert.match(tab, /onPress=\{\(\) => selectTab\(item\.id\)\}/);
  assert.match(app, /const selectTab = \(p: PrimaryPage\) => \{\s*const next = goPrimary\(navRef\.current, p\);\s*focus\.tab\(focusTargetOf\(next\)\);\s*applyNav\(next\);\s*\};/);
  for (const k of ["`screen:${screen}`", '"detail"', '"evidence"']) assert.ok(app.includes(`ref={focus.ref(${k})} onLayout={focus.layout(${k})}`), k);
});

test("every destination heading registers itself; history apply announces", () => {
  const panel = read("../src/PerpsPanel.tsx");
  for (const p of ["position", "context", "sources"]) assert.ok(panel.includes(`accessibilityRole="header" ref={focus.ref("page:${p}")} onLayout={focus.layout("page:${p}")}`), p);
  assert.match(panel, /const focus = useContext\(FocusContext\);/);
  assert.match(panel, /onNavigate\("position"\);\s*focus\.announceOnArrival\("page:position", historyAnnouncement\(choice\)\);/);
  assert.doesNotMatch(panel, /setTimeout|AccessibilityInfo/, "timing and native calls stay in the controller/App");
  assert.ok(read("../src/HoldingsViews.tsx").includes('accessibilityRole="header" ref={focus.ref("holding")} onLayout={focus.layout("holding")}'));
  assert.ok(read("../src/ReviewViews.tsx").includes('accessibilityRole="header" ref={focus.ref("review")} onLayout={focus.layout("review")}'));
});
