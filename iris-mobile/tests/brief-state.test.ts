// BCR-03: gated Position states are state-led, as in the selected Brief's
// setState(): without a usable demo scenario the preset/custom controls,
// chosen move, assumptions and history teaser are not rendered, and a
// prominent state card gives the reason and explicit ways forward. The pure
// matrix pins the composition; the wiring checks are source-level and
// supplemental (no renderer exists here; the emulator pass is the UI gate).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { briefPosition, positionLayout, type PositionLayout } from "../src/briefModel";
import { demoPhoenixPerps, parsePhoenixPerps, phoenixScenarioGate, type PhoenixPerpsReport } from "../src/core/perpsPhoenix";
import { phoenixView } from "../src/core/perpsPhoenixView";

const NOW = Date.parse("2026-12-02T20:00:00Z");
type A = any;
const edit = (f: (r: A) => void): PhoenixPerpsReport => { const r = JSON.parse(JSON.stringify(demoPhoenixPerps(NOW))) as A; f(r); const p = parsePhoenixPerps(r, NOW); assert.ok(p, "fixture variant must be a valid envelope"); return p!; };
const none = (state: string, f: (r: A) => void = () => {}) => edit((r) => {
  r.mode = "live"; r.state = state; r.positions = []; r.subaccounts.forEach((s: A) => (s.positionCount = 0));
  r.market = { ...r.market, status: "not_requested", marketStatus: null, baseLotsDecimals: null, isolatedOnly: null };
  r.mark = { ...r.mark, status: "not_requested", priceUsd: null, priceSlot: null, responseSlot: null, responseSlotIndex: null };
  f(r);
});
const NO_REPORT_GATE = "Read a position or open the labelled synthetic demo.";
const seekerSession = { connected: true, seeker: true, sample: false, consent: false as boolean | null, busy: false, historyBusy: false, note: null as string | null };
const layout = (report: PhoenixPerpsReport | null, o: Partial<typeof seekerSession> = {}): PositionLayout =>
  positionLayout({ ...seekerSession, ...o, report, gate: report ? phoenixScenarioGate(report) : NO_REPORT_GATE });
const ids = (l: PositionLayout) => l.card?.actions.map((a) => a.id) ?? [];
const text = (l: PositionLayout) => l.card ? [l.card.title, l.card.body, l.card.reason ?? "", ...l.card.actions.map((a) => `${a.label} ${a.accessibilityLabel}`)].join(" ") : "";

const multiple = () => edit((r) => {
  r.mode = "live";
  r.subaccounts.push({ subaccountIndex: 2, marginMode: "isolated", collateralUsd: "80", unrealizedPnlUsd: "-5", marginStatus: "ok", marginErrorCode: null, positionCount: 1 });
  r.positions.push({ ...r.positions[0], id: "2:SOL-PERP", subaccountIndex: 2, sizeLots: "-2000", side: "short", sizeSol: "2", sizeUsd: "300" });
  for (const p of r.positions) Object.assign(p, { supported: false, unsupportedReason: "multiple_positions", unsupportedReasons: ["multiple_positions"] });
});
// The strict parser accepts desk (live) envelopes only, so the demo variant is
// the demo report itself with its one position marked unsupported.
const unsupportedDemo = (): PhoenixPerpsReport => { const r = JSON.parse(JSON.stringify(demoPhoenixPerps(NOW))) as A; Object.assign(r.positions[0], { supported: false, unsupportedReason: "unsupported_market", unsupportedReasons: ["unsupported_market"] }); return r; };
const liveSingle = () => edit((r) => (r.mode = "live"));

test("the eligible synthetic demo shows the controls and no state card", () => {
  const l = layout(demoPhoenixPerps(NOW), { sample: true, connected: false, seeker: false });
  assert.deepEqual(l, { kind: "demo", showControls: true, showResult: true, showHistoryTeaser: true, showSummary: true, card: null });
  assert.deepEqual(layout(demoPhoenixPerps(NOW), { sample: true }), l, "same for a signed-in Seeker in demo mode");
});

test("an invalid custom entry on the eligible demo keeps the controls so the entry can be corrected", () => {
  // The layout does not depend on the typed text; the result panel shows the
  // invalid-entry message while presets and the custom field stay usable.
  const l = layout(demoPhoenixPerps(NOW), { sample: true });
  assert.equal(l.showControls, true);
  assert.equal(l.showResult, true);
  assert.equal(l.card, null);
});

test("every gated state hides controls, result and teaser, and leads with a state card", () => {
  const cases: [string, PhoenixPerpsReport | null, Partial<typeof seekerSession>, string][] = [
    ["none", null, {}, "No position shown"],
    ["none", null, { note: "Phoenix did not answer in time. This does not mean you have no positions." }, "No position shown"],
    ["empty", none("empty"), {}, "No open position"],
    ["no_account", none("no_account", (r) => (r.subaccounts = [])), {}, "No Phoenix trader account"],
    ["incomplete", none("incomplete_context", (r) => { r.hasOpenOrders = null; r.incomplete = ["subaccount:0.orders"]; }), {}, "Account partly unknown"],
    ["multiple", multiple(), {}, "Scenario unavailable"],
    ["unsupported", unsupportedDemo(), { sample: true }, "Scenario unavailable"],
    ["live", liveSingle(), { consent: true }, "Scenario unavailable"],
  ];
  for (const [kind, r, o, title] of cases) {
    const l = layout(r, o);
    assert.equal(l.kind, kind, kind);
    assert.equal(l.showControls, false, `${kind}: no inert preset/custom/chosen/assumption controls`);
    assert.equal(l.showResult, false, `${kind}: no empty result panel`);
    assert.equal(l.showHistoryTeaser, false, `${kind}: no history teaser into disabled choices`);
    assert.ok(l.card, `${kind}: a state card`);
    assert.equal(l.card!.title, title, kind);
    assert.ok(l.card!.body.length > 20, `${kind}: a state-specific body`);
    assert.ok(l.card!.reason, `${kind}: the reason is shown`);
    assert.ok(l.card!.actions.some((a) => a.id === "demo"), `${kind}: explicit synthetic-demo action`);
    assert.doesNotMatch(text(l), /\$\s?\d|\d+(?:\.\d+)?%/, `${kind}: no scenario, price or percent figure in the card`);
  }
});

test("each gated state has its own wording and reason", () => {
  assert.equal(layout(null).card!.reason, NO_REPORT_GATE);
  assert.equal(layout(null, { note: "Phoenix did not answer in time." }).card!.reason, "Phoenix did not answer in time.", "a failed read keeps its own reason");
  const empty = none("empty");
  assert.equal(layout(empty).card!.body, phoenixView(empty).stateText, "empty/no-account/incomplete use the view's state text");
  assert.equal(layout(empty).card!.reason, phoenixScenarioGate(empty));
  assert.match(layout(multiple()).card!.body, /does not choose one/);
  assert.match(layout(unsupportedDemo(), { sample: true }).card!.body, /not support|unsupported/i);
  assert.match(layout(liveSingle(), { consent: true }).card!.body, /venue reported/);
  assert.equal(layout(liveSingle()).card!.reason, phoenixScenarioGate(liveSingle()));
  const bodies = new Set([layout(null), layout(empty), layout(multiple()), layout(unsupportedDemo(), { sample: true }), layout(liveSingle())].map((l) => l.card!.body));
  assert.equal(bodies.size, 5);
});

test("a single or multiple position keeps its truthful summary above the card; empty states do not repeat it", () => {
  assert.equal(layout(liveSingle()).showSummary, true);
  assert.equal(briefPosition(liveSingle(), phoenixView(liveSingle())).kind, "single");
  assert.equal(layout(multiple()).showSummary, true);
  assert.equal(layout(unsupportedDemo(), { sample: true }).showSummary, true);
  for (const r of [null, none("empty"), none("no_account", (x) => (x.subaccounts = []))]) assert.equal(layout(r).showSummary, false, "the card carries the state title instead");
});

test("actions: demo for everyone; Allow or Read Phoenix for a Seeker; Account for others", () => {
  assert.deepEqual(ids(layout(null, { consent: false })), ["demo", "allow"]);
  assert.deepEqual(ids(layout(null, { consent: null })), ["demo", "allow"], "unconfirmed consent offers the consent prompt, never a read");
  assert.deepEqual(ids(layout(null, { consent: true })), ["demo", "read"]);
  assert.deepEqual(ids(layout(liveSingle(), { consent: true })), ["demo", "read"]);
  assert.deepEqual(ids(layout(null, { seeker: false })), ["demo", "account"], "a tester connection is pointed at Account for Seeker sign-in");
  assert.deepEqual(ids(layout(unsupportedDemo(), { sample: true })), ["demo"], "in demo mode the Phoenix path stays in the disclosure");
  const l = layout(null, { consent: false });
  assert.deepEqual(l.card!.actions.map((a) => a.label), ["Explore synthetic demo", "Allow Phoenix read-only"]);
  assert.equal(layout(null, { consent: true }).card!.actions[1].label, "Read my Phoenix account");
  assert.equal(layout(unsupportedDemo(), { sample: true }).card!.actions[0].label, "Reset demo");
  assert.equal(layout(null, { seeker: false }).card!.actions[1].label, "Account & access");
});

test("busy and history reads disable the card's read/consent/demo actions; Account stays usable", () => {
  for (const o of [{ busy: true }, { historyBusy: true }]) {
    for (const consent of [false, true]) {
      const l = layout(null, { ...o, consent });
      assert.ok(l.card!.actions.every((a) => a.disabled), JSON.stringify({ ...o, consent }));
    }
    const tester = layout(null, { ...o, seeker: false });
    assert.deepEqual(tester.card!.actions.map((a) => [a.id, a.disabled]), [["demo", true], ["account", false]]);
  }
  assert.equal(layout(null, { busy: true, consent: true }).card!.actions[1].label, "Reading\u2026");
  assert.ok(layout(null).card!.actions.every((a) => !a.disabled));
});

// ---- minimal wiring (source-level, supplemental)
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

test("PerpsPanel renders the layout: card before the result, controls and teaser only when allowed", () => {
  assert.match(src, /const layout = positionLayout\(\{ report, gate, note, sample, connected: !!c, seeker: !!c\?\.seeker, consent, busy, historyBusy \}\);/);
  const position = src.slice(src.indexOf('page === "position" && '), src.indexOf('page === "context" && '));
  const at = ["Start with your wallet.", "{layout.card && <View style={s.stateCard}", "{layout.showResult && <View style={s.result}", "{layout.showControls && <View style={s.scenario}>", "Inspect source & assumptions", "{layout.showHistoryTeaser && <LinkRow", "Explore synthetic scenario"].map((n) => position.indexOf(n));
  at.forEach((i, k) => assert.ok(i > 0, `missing wiring #${k}`));
  assert.deepEqual([...at].sort((a, b) => a - b), at, "recovery card first, then result/controls, Sources link always, disclosure last");
  assert.match(position, /layout\.card\.actions\.filter\(a => a\.id === "demo"\)\.map\(\(a\) => <Button key=\{a\.id\} label=\{a\.label\} a11y=\{a\.accessibilityLabel\} disabled=\{a\.disabled\} onPress=\{\(\) => runPositionAction\(a\)\} \/>\)/);
  assert.doesNotMatch(position.slice(position.indexOf("Inspect source & assumptions") - 200, position.indexOf("Inspect source & assumptions")), /layout\.show/, "the Sources link stays reachable in every state");
});

test("card actions reuse the unchanged handlers; nothing switches automatically", () => {
  const run = block(src, "  function runPositionAction(");
  assert.match(run, /if \(a\.disabled\) return;/);
  assert.match(run, /a\.id === "demo"\) switchSample\(true\)/);
  assert.doesNotMatch(run, /offerConsent|readPosition/);
  assert.match(run, /onAccount\(\)/);
  assert.equal(src.split("runPositionAction(").length - 1, 2, "declared once, called only from the card's buttons");
  assert.equal(src.split("switchSample(true)").length - 1, 2, "the disclosure button and the explicit card action; no automatic reset");
  const sha = (s: string) => createHash("sha256").update(s).digest("hex");
  assert.equal(sha(block(src, "  function switchSample(")), "29cc93b41e6bbb4d5d6373e830fb3e79616c277d0f249cf104b0ce87c4ddeb35");
});
