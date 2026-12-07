// App and desk, one contract: the desk's real review code runs here, and the
// app has to accept what it produces. The lists of verdicts and notes are
// compared both ways, so neither side can grow one the other cannot word.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  assembleReview,
  buildLedger,
  MAX_TXS,
  REVIEW_NOTES as DESK_NOTES,
  VERDICTS as DESK_VERDICTS,
  type RawTx,
} from "../../iris-desk/src/review.ts";
import { NOTE_TEXT, parseReview, REVIEW_NOTES, swapCount, VERDICTS, verdictCopy, type ReviewReport } from "../src/core/review";

const NOW = Date.parse("2026-11-24T12:00:00Z");
const T0 = 1_765_000_000;
const LAMP = 1_000_000_000n;
const W = "Ho1derWa11etAddress1111111111111111111111111";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const TOK = (i: number) => `Tok${String(i).padStart(2, "0")}11111111111111111111111111111111111111`;
const UNKNOWN_WALLET = "ZtherWa11etAddress11111111111111111111111111";

/** A RawTx built by hand: this file tests the desk's assembler, not its RPC
 *  parsing (that has its own suite next door). */
const rawTx = (o: { sol: bigint; tokens?: Record<string, bigint>; time?: number | null; fee?: number; wallet?: string; err?: unknown }): RawTx => {
  const wallet = o.wallet ?? W;
  const mints = Object.entries(o.tokens ?? {});
  return {
    signature: "Sig".padEnd(88, "1"),
    blockTime: o.time === undefined ? T0 : o.time,
    err: o.err ?? null,
    fee: o.fee ?? 5000,
    feePayer: wallet,
    accountKeys: [wallet],
    preBalances: [Number(20n * LAMP)],
    postBalances: [Number(20n * LAMP + o.sol)],
    preTokens: mints.map(([mint, d]) => ({ mint, owner: wallet, amount: (d < 0n ? -d : 0n).toString() })),
    postTokens: mints.map(([mint, d]) => ({ mint, owner: wallet, amount: ((d < 0n ? -d : 0n) + d).toString() })),
  };
};

const deskReport = (txs: RawTx[], o: { requested?: number; failed?: number; names?: Map<string, string | null> } = {}) =>
  assembleReview(buildLedger({ requested: o.requested ?? txs.length, failed: o.failed ?? 0, txs }, W), o.names ?? new Map(), true, NOW);

const appSide = (txs: RawTx[], o: { requested?: number; failed?: number; names?: Map<string, string | null> } = {}): ReviewReport => {
  const r = parseReview(deskReport(txs, o), NOW);
  assert.ok(r, "the app must accept the desk's own report");
  return r;
};

test("the app and the desk share one verdict list and one note list", () => {
  assert.deepEqual([...VERDICTS].sort(), [...DESK_VERDICTS].sort(), "a desk verdict the app cannot word would show nothing");
  assert.deepEqual([...REVIEW_NOTES].sort(), [...DESK_NOTES].sort(), "a desk note the app cannot word would show nothing");
});

test("every desk note survives the app's parse, in the desk's order", () => {
  const txs = [
    rawTx({ sol: -5n * LAMP, tokens: { [BONK]: 1_000n } }), // buy
    rawTx({ sol: 6n * LAMP, tokens: { [BONK]: -1_000n }, time: T0 + 3600 }), // sell → a round trip inside a week
    rawTx({ sol: 0n, tokens: { [TOK(1)]: 5_000n } }), // transfer in
    rawTx({ sol: -5000n, tokens: { [TOK(2)]: -1_000n, [TOK(3)]: 2_000n } }), // token-to-token
    rawTx({ sol: -2n * LAMP, tokens: { [TOK(4)]: 1n, [TOK(5)]: 1n } }), // a bundle
    rawTx({ sol: 0n, wallet: UNKNOWN_WALLET }), // unreadable: the wallet is not in it
  ];
  const report = deskReport(txs, { requested: txs.length + 1, failed: 1 });
  assert.deepEqual([...report.notes].sort(), [...DESK_NOTES].sort(), "the fixture triggers every note the desk has");
  const r = parseReview(report, NOW);
  assert.ok(r);
  assert.deepEqual(r.notes, report.notes, "the app shows every note the desk attached, in that order");
});

test("the desk's exact SOL strings reach the screen unchanged", () => {
  const txs = [rawTx({ sol: -5_250_000_000n, tokens: { [BONK]: 1_000n } }), rawTx({ sol: 6_000_000_000n, tokens: { [BONK]: -1_000n }, time: T0 + 60 })];
  const desk = deskReport(txs);
  const app = appSide(txs);
  assert.equal(app.activity.solSpent, desk.activity.solSpent);
  assert.equal(app.activity.netSol, desk.activity.netSol);
  assert.equal(app.activity.feesSol, desk.activity.feesSol);
  assert.equal(app.activity.minTradeSol, desk.activity.minTradeSol);
  assert.equal(app.counts.medianHoldSecs, desk.counts.medianHoldSecs);
  assert.equal(app.verdict, desk.verdict.code);
  assert.equal(swapCount(app), desk.activity.buys + desk.activity.sells + desk.activity.tokenToToken + desk.activity.complex);
});

test("a name the desk vouched for renders; one it let through as a lure does not", () => {
  const txs = [rawTx({ sol: -5n * LAMP, tokens: { [BONK]: 1_000n } }), rawTx({ sol: 6n * LAMP, tokens: { [BONK]: -1_000n }, time: T0 + 60 })];
  const good = appSide(txs, { names: new Map([[BONK, "BONK"]]) });
  assert.equal(good.positions[0].symbol, "BONK");
  const lured = appSide(txs, { names: new Map([[BONK, "Claim500"]]) });
  assert.equal(lured.positions[0].symbol, null, "the app cleans again rather than trusting any one response");
});

test("a wallet with no history is worded too", () => {
  const empty = appSide([]);
  assert.equal(empty.verdict, "no_history");
  assert.equal(empty.positions.length, 0);
  assert.ok(verdictCopy(empty).label.length > 0);
  assert.ok(NOTE_TEXT.window_only.length > 0);
});

test("a position the desk leaves open reaches the app as open, not as a loss", () => {
  const closed = [rawTx({ sol: -5n * LAMP, tokens: { [BONK]: 1_000n } }), rawTx({ sol: 6n * LAMP, tokens: { [BONK]: -1_000n }, time: T0 + 60 })];
  const open = [rawTx({ sol: -5n * LAMP, tokens: { [BONK]: 1_000n } })];
  assert.equal(appSide(closed).positions[0].held, false);
  const o = appSide(open);
  assert.equal(o.positions[0].held, true, "nothing sold in this window is still held");
  assert.equal(o.counts.roundTrips, 0);
  assert.equal(o.counts.losers, 0, "SOL out on an open position is not a realised loss");
});

test("a bundle is a swap in the app's count too", () => {
  const txs = [rawTx({ sol: -2n * LAMP, tokens: { [TOK(4)]: 1n, [TOK(5)]: 1n } })];
  const desk = deskReport(txs);
  assert.equal(desk.activity.complex, 1);
  assert.equal(swapCount(appSide(txs)), 1, "the same report, counted the same way on both sides");
});
