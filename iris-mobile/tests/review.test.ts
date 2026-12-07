// The trader review's client side: what the app accepts from the desk, what it
// refuses, how the numbers are worded. The desk's own wording anchors live in
// review-contract.test.ts, which runs the real desk assembler.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  holdLabel,
  NOTE_TEXT,
  parseReview,
  REVIEW_NOTES,
  solLabel,
  swapCount,
  VERDICTS,
  verdictCopy,
  windowLabel,
  type ReviewReport,
} from "../src/core/review";

const NOW = Date.parse("2026-11-24T12:00:00Z");
const OBS = "2026-11-24T11:59:00Z";

const position = (over: Record<string, unknown> = {}) => ({
  symbol: "JUP",
  spentSol: "5",
  receivedSol: "6",
  netSol: "1",
  buys: 2,
  sells: 1,
  firstAt: "2026-11-18T10:00:00Z",
  lastAt: "2026-11-18T22:00:00Z",
  holdSecs: 43_200,
  ...over,
});

const payload = (over: Record<string, unknown> = {}) => ({
  kind: "iris_review",
  schemaVersion: 1,
  environment: "staging",
  observedAt: OBS,
  window: { requested: 12, scanned: 10, failed: 1, unreadable: 1, undated: 0, from: "2026-11-17T12:00:00Z", to: "2026-11-24T11:00:00Z" },
  activity: { buys: 3, sells: 2, tokenToToken: 1, complex: 1, tokensTraded: 4, transfersIn: 2, transfersOut: 1, solSpent: "5.25", solReceived: "6", netSol: "0.75", feesSol: "0.012345", minTradeSol: "0.005" },
  positions: [position()],
  counts: { positions: 4, roundTrips: 2, winners: 1, losers: 1, medianHoldSecs: 43_200 },
  verdict: { code: "mixed" },
  notes: ["window_only", "sol_only", "not_advice"],
  sources: [
    { source: "solana", ok: true, observedAt: OBS },
    { source: "dexscreener", ok: true, observedAt: OBS },
  ],
  ...over,
});

test("a good report parses field for field, exact SOL strings included", () => {
  const r = parseReview(payload(), NOW);
  assert.ok(r);
  assert.equal(r.observedAtMs, Date.parse(OBS));
  assert.equal(r.window.scanned, 10);
  assert.equal(r.window.fromMs, Date.parse("2026-11-17T12:00:00Z"));
  assert.equal(r.activity.solSpent, "5.25");
  assert.equal(r.activity.netSol, "0.75");
  assert.equal(r.activity.minTradeSol, "0.005");
  assert.equal(r.counts.medianHoldSecs, 43_200);
  assert.equal(r.verdict, "mixed");
  assert.deepEqual(r.notes, ["window_only", "sol_only", "not_advice"]);
  assert.equal(r.namesOk, true);
  assert.equal(r.positions.length, 1);
  assert.equal(r.positions[0].symbol, "JUP");
  assert.equal(r.positions[0].holdSecs, 43_200);
});

test("a report from a different product, environment or version is refused", () => {
  assert.equal(parseReview(payload({ kind: "iris_holdings" }), NOW), null);
  assert.equal(parseReview(payload({ schemaVersion: 2 }), NOW), null);
  assert.equal(parseReview(payload({ environment: "production" }), NOW), null);
  assert.equal(parseReview(payload({ observedAt: "not a date" }), NOW), null);
  assert.equal(parseReview(null, NOW), null);
});

test("a report dated too far in the future is refused", () => {
  const soon = payload({ observedAt: new Date(NOW + 30_000).toISOString() });
  assert.ok(parseReview(soon, NOW), "a small clock difference is fine");
  const later = payload({ observedAt: new Date(NOW + 10 * 60_000).toISOString() });
  assert.equal(parseReview(later, NOW), null);
});

test("anything that would put a wrong number on screen ends the parse", () => {
  assert.equal(parseReview(payload({ activity: { ...payload().activity, netSol: "1e3" } }), NOW), null, "no exponent forms");
  assert.equal(parseReview(payload({ activity: { ...payload().activity, solSpent: "-1" } }), NOW), null, "spent is never negative");
  assert.equal(parseReview(payload({ activity: { ...payload().activity, netSol: 1 } }), NOW), null, "a number where a string belongs");
  assert.equal(parseReview(payload({ counts: { positions: 1, roundTrips: 0, winners: 0 } }), NOW), null, "a missing count");
  assert.equal(parseReview(payload({ verdict: { code: "moonboy" } }), NOW), null, "an unknown verdict is not worded, so it is refused");
  assert.equal(parseReview(payload({ window: { ...payload().window, from: "whenever" } }), NOW), null);
  assert.equal(parseReview(payload({ window: { ...payload().window, scanned: -1 } }), NOW), null);
});

test("unknown notes are dropped, and one position too many is cut, not shown wrong", () => {
  const r = parseReview(
    payload({
      notes: ["window_only", "solar_flare", "window_only", "not_advice"],
      positions: [position(), position(), position(), position(), position(), position()],
    }),
    NOW,
  );
  assert.ok(r);
  assert.deepEqual(r.notes, ["window_only", "not_advice"], "a note without wording is not shown, and none is repeated");
  assert.equal(r.positions.length, 5);
});

test("a symbol the app cannot vouch for stays hidden, whatever the desk sent", () => {
  const r = parseReview(payload({ positions: [position({ symbol: "Claim500" }), position({ symbol: "USDC on jupdrop.com" }), position({ symbol: "USDC\u200b" }), position({ symbol: 7 })] }), NOW);
  assert.ok(r);
  assert.equal(r.positions[0].symbol, null, "a lure reads as a lure");
  assert.equal(r.positions[1].symbol, null, "a link never renders");
  assert.equal(r.positions[2].symbol, "USDC", "the invisible character is stripped, the rest is kept");
  assert.equal(r.positions[3].symbol, null);
});

test("namesOk follows the desk's own report on the names source", () => {
  const off = parseReview(payload({ sources: [{ source: "solana", ok: true, observedAt: OBS }, { source: "dexscreener", ok: false, observedAt: null, error: "UPSTREAM_UNAVAILABLE" }] }), NOW);
  assert.ok(off);
  assert.equal(off.namesOk, false);
  const none = parseReview(payload({ sources: [] }), NOW);
  assert.ok(none);
  assert.equal(none.namesOk, false, "no claim of names means no claim");
});

test("every verdict the app knows is worded, with no fallback branch hiding a gap", () => {
  for (const code of VERDICTS) {
    const stub = { ...payload(), verdict: { code } } as unknown;
    const r = parseReview(stub, NOW);
    assert.ok(r, `${code} must parse`);
    const copy = verdictCopy(r);
    assert.ok(copy.label.length > 0 && copy.blurb.length > 0, `${code} must have wording`);
  }
});

test("every note the app knows is worded", () => {
  for (const note of REVIEW_NOTES) {
    assert.ok(NOTE_TEXT[note] && NOTE_TEXT[note].length > 20, `${note} must have a real sentence`);
  }
  assert.deepEqual(Object.keys(NOTE_TEXT).sort(), [...REVIEW_NOTES].sort());
});

test("swapCount counts SOL legs, token-to-token and bundles alike", () => {
  const r = parseReview(payload(), NOW) as ReviewReport;
  assert.equal(swapCount(r), 3 + 2 + 1 + 1);
});

test("a position's open flag is read, and an older report defaults it to closed", () => {
  const open = parseReview(payload({ positions: [position({ held: true })] }), NOW) as ReviewReport;
  assert.equal(open.positions[0].held, true);
  const older = parseReview(payload(), NOW) as ReviewReport;
  assert.equal(older.positions[0].held, false, "no flag from an older desk means nothing was claimed");
});

test("SOL, hold and window wording", () => {
  assert.equal(solLabel("5"), "5 SOL");
  assert.equal(solLabel("1.000005"), "1.000005 SOL");
  assert.equal(solLabel("12.345678901"), "12.345679 SOL");
  assert.equal(solLabel("0"), "0 SOL");
  assert.equal(solLabel("0.000000002"), "<0.0001 SOL");
  assert.equal(solLabel("12", true), "+12 SOL");
  assert.equal(solLabel("-6", true), "\u22126 SOL");
  assert.equal(solLabel("1234567.89"), "1,234,567.89 SOL");

  assert.equal(holdLabel(30), "1 min");
  assert.equal(holdLabel(90), "2 min");
  assert.equal(holdLabel(3600), "1 h");
  assert.equal(holdLabel(86_400), "24 h", "under two days reads in hours");
  assert.equal(holdLabel(172_800), "2 d");

  const r = parseReview(payload(), NOW) as ReviewReport;
  assert.equal(windowLabel(r), "10 transactions · 2026-11-17 12:00 UTC \u2192 2026-11-24 11:00 UTC");
  const noDates = parseReview(payload({ window: { ...payload().window, from: null, to: null } }), NOW) as ReviewReport;
  assert.equal(windowLabel(noDates), "10 transactions");
});
