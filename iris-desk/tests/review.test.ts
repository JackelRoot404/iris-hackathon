// Desk side of the Seeker trader review: reading a bounded window of the
// signed-in wallet's transactions, counting its SOL-denominated trades, the
// deterministic verdict, consent and limits. Every fixture is a synthetic RPC
// response, so the suite never touches the network.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  assembleReview,
  buildLedger,
  dexNameReader,
  MAX_TXS,
  MIN_TRADE_LAMPORTS,
  parseTx,
  REVIEW_PER_MIN,
  reviewFor,
  rpcHistoryReader,
  sol,
  verdictFor,
  type HistoryReader,
  type HistoryWindow,
  type NameReader,
  type RawTx,
  type ReviewSources,
} from "../src/review.ts";
import { consentKey, KNOWN_TOKENS, setConsent, WSOL_MINT } from "../src/holdings.ts";
import { SeekerError } from "../src/seeker.ts";
import { sha256Hex } from "../src/auth.ts";
import { assembleBoard } from "../src/board.ts";
import worker from "../src/worker.ts";
import { fakeMint, HOLDER, mem, NOW, ORIGIN, seedSession, SGT } from "./support.ts";

const W = HOLDER;
/** A valid-looking 88-character base58 signature, as the RPC returns them. */
const SIG = (i: number) => fakeMint("Sig", i).repeat(2);
/** A second wallet. Every letter here is inside base58 (no 0, O, I or l). */
const OTHER = fakeMint("Payer", 1);
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const TOK = (i: number) => fakeMint("Tok", i);
const LAMP = 1_000_000_000n;
const START = 20n * LAMP;
const T0 = 1_765_000_000;

// ---------------------------------------------------------------- fixtures

interface TxOpts {
  sig: string;
  /** Unix seconds; null leaves the RPC's own blockTime off the result. */
  time?: number | null;
  feePayer?: string;
  wallet?: string;
  /** The wallet's lamport delta, in lamports (signed). */
  sol: bigint;
  /** A wSOL token delta, kept separate because it folds into the SOL leg. */
  wrap?: bigint;
  tokens?: Record<string, bigint>;
  fee?: number;
  err?: unknown;
}

function txResult(o: TxOpts) {
  const wallet = o.wallet ?? W;
  const feePayer = o.feePayer ?? wallet;
  const tokens: Record<string, bigint> = { ...(o.tokens ?? {}) };
  if (o.wrap !== undefined) tokens[WSOL_MINT] = o.wrap;
  const preTokens: unknown[] = [];
  const postTokens: unknown[] = [];
  let index = 1;
  for (const [mint, d] of Object.entries(tokens)) {
    const before = d < 0n ? -d : 0n;
    // The RPC's own jsonParsed shape, not the desk's internal one.
    preTokens.push({ accountIndex: index, mint, owner: wallet, uiTokenAmount: { amount: before.toString(), decimals: 5, uiAmount: null } });
    postTokens.push({ accountIndex: index, mint, owner: wallet, uiTokenAmount: { amount: (before + d).toString(), decimals: 5, uiAmount: null } });
    index += 1;
  }
  const keys = [...new Set([feePayer, wallet, fakeMint("Sys", 9)])];
  const preBalances = keys.map((k) => (k === wallet ? Number(START) : Number(50n * LAMP)));
  const postBalances = keys.map((k) => (k === wallet ? Number(START + o.sol) : Number(50n * LAMP)));
  return {
    blockTime: o.time === null ? undefined : (o.time ?? T0),
    meta: { err: o.err ?? null, fee: o.fee ?? 5000, preBalances, postBalances, preTokenBalances: preTokens, postTokenBalances: postTokens },
    transaction: { message: { accountKeys: keys.map((k, i) => ({ pubkey: k, signer: i === 0, writable: i === 0, source: "transaction" })) } },
  };
}

function raw(o: TxOpts): RawTx {
  const t = parseTx(txResult(o), o.sig);
  assert.ok(t, `the fixture ${o.sig} parses as a transaction`);
  return t;
}

const buy = (sig: string, mint: string, spent: bigint, time?: number) => raw({ sig, time, sol: -spent, tokens: { [mint]: 1_000_000n } });
const sell = (sig: string, mint: string, got: bigint, time?: number) => raw({ sig, time, sol: got, tokens: { [mint]: -1_000_000n } });

const ledgerOf = (txs: RawTx[], o: { requested?: number; failed?: number } = {}) => buildLedger({ requested: o.requested ?? txs.length, failed: o.failed ?? 0, txs }, W);
const reportOf = (l: ReturnType<typeof buildLedger>, names = new Map<string, string | null>(), namesOk = true) => assembleReview(l, names, namesOk, NOW);

const historyOf = (win: { txs: RawTx[]; requested?: number; failed?: number }): HistoryReader => ({
  transactions: async () => ({ requested: win.requested ?? win.txs.length, failed: win.failed ?? 0, txs: win.txs }),
});
const namesOf = (names = new Map<string, string | null>(), ok = true): NameReader => ({ names: async () => ({ names, ok }) });
const src = (history: HistoryReader, names: NameReader = namesOf()): ReviewSources => ({ history, names });

function fakeRpc(spec: { sigs: { sig: string; time?: number; failed?: boolean }[]; results: Record<string, unknown> }) {
  const calls: any[] = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push(body);
    if (Array.isArray(body)) {
      return Response.json(
        body.map((c: any) => {
          const r = spec.results[c.params[0]];
          return r === undefined ? { jsonrpc: "2.0", id: c.id, error: { code: -32602, message: "not found" } } : { jsonrpc: "2.0", id: c.id, result: r };
        }),
      );
    }
    assert.equal(body.method, "getSignaturesForAddress");
    return Response.json({
      jsonrpc: "2.0",
      id: body.id,
      result: spec.sigs.map((s) => ({ signature: s.sig, slot: 1, blockTime: s.time ?? T0, err: s.failed ? { InstructionError: [0, "Custom"] } : null })),
    });
  }) as unknown as typeof fetch;
  return { reader: rpcHistoryReader("https://rpc.example.test/with-a-key", fetchImpl), calls };
}

// ---------------------------------------------------------------- accounting

test("a buy and a sell of one token: one round trip, exact SOL strings, too_few at two swaps", () => {
  const r = reportOf(ledgerOf([buy("b1", BONK, 5n * LAMP), sell("s1", BONK, 6n * LAMP, T0 + 3600)]));
  assert.equal(r.activity.buys, 1);
  assert.equal(r.activity.sells, 1);
  assert.equal(r.activity.tokensTraded, 1);
  assert.equal(r.activity.solSpent, "5");
  assert.equal(r.activity.solReceived, "6");
  assert.equal(r.activity.netSol, "1");
  assert.equal(r.counts.roundTrips, 1);
  assert.equal(r.counts.winners, 1);
  assert.equal(r.counts.losers, 0);
  assert.equal(r.counts.medianHoldSecs, 3600);
  assert.equal(r.verdict.code, "too_few");
  assert.equal(r.positions[0].spentSol, "5");
  assert.equal(r.positions[0].netSol, "1");
  assert.equal(r.positions[0].holdSecs, 3600);
  assert.equal(r.window.scanned, 2);
  assert.ok(r.notes.includes("short_history"), "an hour is a short window");
  assert.equal(r.sources[0].source, "solana");
});

test("a losing round trip is a loser, and the net is signed", () => {
  const r = reportOf(ledgerOf([buy("b1", BONK, 10n * LAMP), sell("s1", BONK, 4n * LAMP, T0 + 60)]));
  assert.equal(r.activity.netSol, "-6");
  assert.equal(r.counts.winners, 0);
  assert.equal(r.counts.losers, 1);
  assert.equal(r.positions[0].netSol, "-6");
});

test("wrapping SOL is not a trade: the wSOL leg folds into the SOL leg", () => {
  const l = ledgerOf([raw({ sig: "w1", sol: -1n * LAMP, wrap: 1n * LAMP })]);
  assert.equal(l.buys + l.sells + l.tokenToToken, 0);
  assert.equal(l.transfersIn + l.transfersOut, 0);
  assert.equal(reportOf(l).verdict.code, "no_trades");
});

test("a swap out of a wSOL account is still priced in SOL", () => {
  const l = ledgerOf([raw({ sig: "w2", sol: -5000n, wrap: -1n * LAMP, tokens: { [BONK]: 1_000_000n } })]);
  assert.equal(l.buys, 1);
  assert.equal(reportOf(l).activity.solSpent, "1.000005");
});

test("a token-to-token swap is counted, never valued", () => {
  const l = ledgerOf([raw({ sig: "t2t", sol: -5000n, tokens: { [TOK(1)]: -1_000n, [TOK(2)]: 2_000n } })]);
  assert.equal(l.tokenToToken, 1);
  assert.equal(l.buys, 0);
  assert.equal(l.solSpent, 0n);
  const r = reportOf(l);
  assert.ok(r.notes.includes("t2t_excluded"));
  assert.equal(r.positions.length, 0, "no SOL leg means nothing to show");
  assert.equal(r.counts.positions, 0);
});

test("token transfers are transfers, not trades", () => {
  const l = ledgerOf([raw({ sig: "ti", sol: 0n, tokens: { [TOK(3)]: 5_000n } }), raw({ sig: "to", sol: 0n, tokens: { [TOK(4)]: -5_000n } })]);
  assert.equal(l.transfersIn, 1);
  assert.equal(l.transfersOut, 1);
  const r = reportOf(l);
  assert.ok(r.notes.includes("transfers_excluded"));
  assert.equal(r.verdict.code, "no_trades");
});

test("a leg under the minimum is rent or a fee, not a trade", () => {
  const l = ledgerOf([raw({ sig: "d", sol: -2_000_000n, tokens: { [TOK(5)]: 5_000n } })]);
  assert.equal(l.buys, 0);
  assert.equal(l.transfersIn, 1);
  assert.equal(reportOf(l).activity.minTradeSol, "0.005");
});

test("two tokens bought in one transaction are counted but never valued", () => {
  const l = ledgerOf([raw({ sig: "bundle", sol: -2n * LAMP, tokens: { [TOK(6)]: 1n, [TOK(7)]: 1n } })]);
  assert.equal(l.complex, 1);
  assert.equal(l.buys, 0);
  assert.equal(l.solSpent, 0n);
  const r = reportOf(l);
  assert.equal(r.activity.complex, 1);
  assert.ok(r.notes.includes("bundle_excluded"));
});

test("a token balance the RPC left unreadable makes the whole transaction unreadable", () => {
  const res = txResult({ sig: "bad", sol: 0n }) as any;
  res.meta.preTokenBalances = [{ accountIndex: 1, mint: BONK, owner: W, uiTokenAmount: { amount: null, decimals: 5 } }];
  assert.equal(parseTx(res, "bad"), null, "a delta that cannot be read is not a delta of zero");
});

// ---------------------------------------------------------------- the window

test("a failed transaction is counted and never fetched", async () => {
  const { reader, calls } = fakeRpc({ sigs: [{ sig: SIG(1) }, { sig: SIG(2), failed: true }], results: { [SIG(1)]: txResult({ sig: SIG(1), sol: 0n }) } });
  const win = await reader.transactions(W, MAX_TXS);
  assert.equal(win.requested, 2);
  assert.equal(win.failed, 1);
  assert.equal(win.txs.length, 1);
  const batches = calls.filter(Array.isArray);
  assert.equal(batches.length, 1);
  assert.deepEqual(
    batches[0].map((c: any) => c.params[0]),
    [SIG(1)],
    "a failed transaction moved nothing, so no credit is spent on it",
  );
  assert.equal(batches[0][0].params[1].encoding, "jsonParsed");
  assert.equal(batches[0][0].params[1].maxSupportedTransactionVersion, 1, "version 1 transactions are most mainnet swaps in 2026-11");
});

test("sixty signatures are fetched in batches of ten, one request each", async () => {
  const sigs = Array.from({ length: MAX_TXS }, (_, i) => ({ sig: SIG(i + 10) }));
  const results = Object.fromEntries(sigs.map((s) => [s.sig, txResult({ sig: s.sig, sol: 0n })]));
  const { reader, calls } = fakeRpc({ sigs, results });
  const win = await reader.transactions(W, MAX_TXS);
  assert.equal(win.txs.length, MAX_TXS);
  const batches = calls.filter(Array.isArray);
  assert.equal(batches.length, MAX_TXS / 10);
  for (const b of batches) assert.ok(b.length <= 10);
  for (const b of batches) for (const c of b) assert.equal(c.method, "getTransaction");
  const ids = batches.flatMap((b: any[]) => b.map((c) => c.id));
  assert.equal(new Set(ids).size, MAX_TXS, "every batched call has its own id");
});

test("a transaction the RPC cannot return is counted unreadable, not guessed", async () => {
  const { reader } = fakeRpc({ sigs: [{ sig: SIG(80) }], results: {} });
  const win = await reader.transactions(W, MAX_TXS);
  assert.equal(win.txs.length, 0);
  const l = buildLedger(win, W);
  assert.equal(l.unreadable, 1);
  assert.equal(l.parsed, 0);
  const r = reportOf(l);
  assert.equal(r.verdict.code, "unreadable", "a window that could not be read is not a wallet with no history");
  assert.ok(r.notes.includes("unreadable_rows"));
});

test("a transaction that never names the wallet is unreadable", () => {
  const t = parseTx(txResult({ sig: "x", wallet: OTHER, sol: 0n }), "x");
  assert.ok(t);
  const l = ledgerOf([t!]);
  assert.equal(l.unreadable, 1);
  assert.equal(l.parsed, 0);
});

test("a transaction with no block time is counted, not dated", () => {
  const t = parseTx(txResult({ sig: "u", time: null, sol: -1n * LAMP, tokens: { [BONK]: 1n } }), "u");
  assert.ok(t);
  const l = ledgerOf([t!]);
  assert.equal(l.undated, 1);
  assert.equal(l.buys, 0);
  assert.ok(reportOf(l).notes.includes("unreadable_rows"));
});

test("the window reports the oldest and newest transactions it read", () => {
  const t2 = T0 + 10 * 86_400;
  const r = reportOf(ledgerOf([buy("b1", BONK, LAMP, T0), buy("b2", BONK, LAMP, t2)]));
  assert.equal(r.window.from, new Date(T0 * 1000).toISOString().replace(".000Z", "Z"));
  assert.equal(r.window.to, new Date(t2 * 1000).toISOString().replace(".000Z", "Z"));
  assert.equal(r.window.scanned, 2);
  assert.ok(!r.notes.includes("short_history"), "ten days is not a short window");
});

// ---------------------------------------------------------------- verdict

test("verdict rules, in order, at their boundaries", () => {
  const v = (o: Partial<Parameters<typeof verdictFor>[0]>) =>
    verdictFor({ scanned: 10, swaps: 5, buys: 3, sells: 2, roundTrips: 2, other: 0, medianHoldSecs: null, ...o });
  assert.equal(v({ scanned: 0 }), "no_history");
  assert.equal(v({ swaps: 0 }), "no_trades");
  assert.equal(v({ swaps: 2 }), "too_few");
  assert.equal(v({ swaps: 8, buys: 4, sells: 4, medianHoldSecs: 3600 }), "flipper");
  assert.equal(v({ swaps: 8, buys: 4, sells: 4, medianHoldSecs: 6 * 3600 }), "swing", "six hours exactly is not 'fast'");
  assert.equal(v({ swaps: 8, buys: 4, sells: 4, medianHoldSecs: 72 * 3600 }), "mixed", "three days exactly is not 'days or less'");
  assert.equal(v({ swaps: 6, buys: 5, sells: 1, medianHoldSecs: null }), "accumulator");
  assert.equal(v({ swaps: 24, buys: 12, sells: 12, medianHoldSecs: null }), "active");
  assert.equal(v({ swaps: 7, buys: 4, sells: 3, medianHoldSecs: null }), "mixed");
  // A verdict that needs a hold time never gets one from swaps alone.
  assert.equal(v({ swaps: 12, buys: 6, sells: 6, medianHoldSecs: null }), "mixed");
  // A median of one round trip is that trade, not a style.
  assert.equal(v({ swaps: 8, buys: 4, sells: 4, roundTrips: 1, medianHoldSecs: 3600 }), "mixed");
  // Rotating tokens means not accumulating, however lopsided the buys are.
  assert.equal(v({ swaps: 6, buys: 4, sells: 1, other: 2 }), "mixed");
  // A bundle is a swap: a wallet that only bundled has traded.
  assert.equal(v({ swaps: 1, buys: 0, sells: 0, other: 1, roundTrips: 0 }), "too_few");
  assert.equal(v({ swaps: 4, buys: 0, sells: 0, other: 4, roundTrips: 0 }), "mixed");
});

test("the hold median is over round trips only", () => {
  const l = ledgerOf([
    buy("a1", TOK(8), LAMP, T0),
    sell("a2", TOK(8), LAMP, T0 + 100),
    buy("b1", TOK(9), LAMP, T0),
    sell("b2", TOK(9), LAMP, T0 + 300),
    buy("c1", TOK(10), LAMP, T0), // never sold: not a round trip, not a hold time
  ]);
  const r = reportOf(l);
  assert.equal(r.counts.roundTrips, 2);
  assert.equal(r.counts.positions, 3);
  assert.equal(r.counts.medianHoldSecs, 200);
});

test("positions are ranked by size of net flow and capped at five", () => {
  const txs = [1, 2, 3, 4, 5, 6].flatMap((i) => [buy(`b${i}`, TOK(20 + i), BigInt(i) * LAMP), sell(`s${i}`, TOK(20 + i), BigInt(i) * 3n * LAMP, T0 + 60)]);
  const r = reportOf(ledgerOf(txs));
  assert.equal(r.counts.positions, 6);
  assert.equal(r.positions.length, 5);
  assert.deepEqual(
    r.positions.map((p) => p.netSol),
    ["12", "10", "8", "6", "4"],
  );
});

// ---------------------------------------------------------------- names

test("names come from the desk's own list, then one DEX call; a lure is withheld", async () => {
  const urls: string[] = [];
  const f = (async (url: string) => {
    urls.push(String(url));
    return Response.json([
      { chainId: "solana", baseToken: { address: TOK(1), symbol: "SCAM", name: "SCAM" } },
      { chainId: "solana", baseToken: { address: TOK(2), symbol: "Claim500", name: "Claim 500 USDC at jupdrop.com" } },
    ]);
  }) as unknown as typeof fetch;
  const r = await dexNameReader(f).names([BONK, TOK(1), TOK(2)]);
  assert.equal(r.ok, true);
  assert.equal(r.names.get(BONK), KNOWN_TOKENS[BONK].symbol);
  assert.equal(r.names.get(TOK(1)), "SCAM");
  assert.equal(r.names.get(TOK(2)), null, "a lure is withheld, not cleaned into something else");
  assert.equal(urls.length, 1);
  assert.ok(urls[0].includes(TOK(1)) && urls[0].includes(TOK(2)));
  assert.ok(!urls[0].includes(BONK), "a mint the desk knows costs no lookup");
});

test("a name outage leaves symbols null and the review intact", async () => {
  const f = (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch;
  const r = await dexNameReader(f).names([TOK(3)]);
  assert.equal(r.ok, false);
  assert.equal(r.names.size, 0);
  const namesOk = reportOf(ledgerOf([buy("b", TOK(3), LAMP)]), r.names, r.ok);
  assert.equal(namesOk.sources[1].ok, false, "the report says the names are missing");
  assert.equal(namesOk.positions[0].symbol, null);
});

// ---------------------------------------------------------------- consent + limits

test("no consent, no review — refused before any Solana call", async () => {
  const store = mem();
  const { s } = await seedSession(store);
  let called = 0;
  const h: HistoryReader = {
    transactions: async () => {
      called += 1;
      return { requested: 0, failed: 0, txs: [] };
    },
  };
  await assert.rejects(reviewFor({}, store, s, src(h)), (e: unknown) => e instanceof SeekerError && e.status === 403 && e.code === "REVIEW_CONSENT_REQUIRED");
  assert.equal(called, 0, "a refused review spends nothing");
});

test("two reviews a minute per Genesis Token; the third is refused without a read", async () => {
  const store = mem();
  const prep = await seedSession(store);
  await setConsent(store, prep.s, { granted: true }, NOW);
  let called = 0;
  const h: HistoryReader = {
    transactions: async () => {
      called += 1;
      return { requested: 0, failed: 0, txs: [] };
    },
  };
  for (let i = 0; i < REVIEW_PER_MIN; i += 1) await reviewFor({}, store, prep.s, src(h), NOW + i);
  await assert.rejects(reviewFor({}, store, prep.s, src(h), NOW + 1000), (e: unknown) => e instanceof SeekerError && e.status === 429 && e.code === "RATE_LIMITED");
  assert.equal(called, REVIEW_PER_MIN);
});

test("REVIEW_LOOKUPS_PER_MIN=0 turns reviews off desk-wide, before any read", async () => {
  const store = mem();
  const prep = await seedSession(store);
  await setConsent(store, prep.s, { granted: true }, NOW);
  let called = 0;
  const h: HistoryReader = {
    transactions: async () => {
      called += 1;
      return { requested: 0, failed: 0, txs: [] };
    },
  };
  await assert.rejects(reviewFor({ REVIEW_LOOKUPS_PER_MIN: "0" }, store, prep.s, src(h), NOW), (e: unknown) => e instanceof SeekerError && e.status === 429);
  assert.equal(called, 0);
});

test("a consent withdrawn while the read ran drops the report", async () => {
  const store = mem();
  const prep = await seedSession(store);
  await setConsent(store, prep.s, { granted: true }, NOW);
  store.hook = (op, key) => {
    if (op === "increment" && key.includes(":review:")) {
      store.m.delete(`current:${SGT}`);
      store.m.delete(consentKey(SGT));
    }
  };
  const h = historyOf({ txs: [buy("b", BONK, LAMP)] });
  await assert.rejects(reviewFor({}, store, prep.s, src(h), NOW), (e: unknown) => e instanceof SeekerError && e.code === "REVIEW_CONSENT_REQUIRED");
});

// ---------------------------------------------------------------- exact strings

test("SOL strings are exact, never floats", () => {
  assert.equal(sol(12_345_678_901n), "12.345678901");
  assert.equal(sol(0n), "0");
  assert.equal(sol(-1n), "-0.000000001");
  assert.equal(sol(MIN_TRADE_LAMPORTS), "0.005");
});

// ---------------------------------------------------------------- HTTP

const call = (e: any, path: string, init: RequestInit = {}) => worker.fetch(new Request(`${ORIGIN}${path}`, init), e, {} as any);

test("HTTP: a Seeker session with consent gets the review; testers, strangers and other methods are refused", async () => {
  const store = mem();
  store.m.set("board:v2", JSON.stringify(assembleBoard({} as any, NOW, [])));
  const prep = await seedSession(store);
  await setConsent(store, prep.s, { granted: true }, NOW);
  const tok = "iris_test_tok_abcdefghijklmnopqrstuvwxyz012345";
  const e = { BOARD: store, TESTER_TOKEN_HASHES: await sha256Hex(tok), REVIEW_SOURCES: src(historyOf({ txs: [buy("b1", BONK, 3n * LAMP)] })) } as any;
  const auth = { authorization: `Bearer ${prep.token}` };

  const r = await call(e, "/v1/review", { headers: auth });
  assert.equal(r.status, 200, await r.clone().text());
  const report = (await r.json()) as any;
  assert.equal(report.kind, "iris_review");
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.environment, "staging");
  assert.equal(report.activity.buys, 1);
  assert.equal(report.verdict.code, "too_few");
  assert.equal(r.headers.get("cache-control"), "no-store");

  assert.equal((await call(e, "/v1/review")).status, 401);
  assert.equal((await call(e, "/v1/review", { headers: { authorization: "Bearer not-a-real-token-but-long-enough" } })).status, 401);
  const tester = await call(e, "/v1/review", { headers: { authorization: `Bearer ${tok}` } });
  assert.equal(tester.status, 403);
  assert.equal(((await tester.json()) as any).error, "SEEKER_ONLY");
  assert.equal((await call(e, "/v1/review", { method: "POST", headers: auth })).status, 405);

  await setConsent(store, prep.s, { granted: false }, NOW);
  const off = await call(e, "/v1/review", { headers: auth });
  assert.equal(off.status, 403);
  assert.equal(((await off.json()) as any).error, "REVIEW_CONSENT_REQUIRED");
});

// ---------------------------------------------------------------- provider shapes

test("a per-call `error: null` is a success; only a real error is unreadable", async () => {
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (Array.isArray(body)) {
      // A provider that sends the field explicitly, null included.
      return Response.json(body.map((c: any) => ({ jsonrpc: "2.0", id: c.id, result: txResult({ sig: c.params[0], sol: 0n }), error: null })));
    }
    return Response.json({ jsonrpc: "2.0", id: body.id, result: [{ signature: SIG(1), slot: 1, blockTime: T0, err: null }] });
  }) as unknown as typeof fetch;
  const win = await rpcHistoryReader("https://rpc.example.test/k", fetchImpl).transactions(W, MAX_TXS);
  assert.equal(win.txs.length, 1, "`error: null` is not an error");
  assert.equal(buildLedger(win, W).unreadable, 0);
});

test("more signature rows than asked for are cut, not counted", async () => {
  const sigs = Array.from({ length: 80 }, (_, i) => ({ sig: SIG(200 + i) }));
  const results = Object.fromEntries(sigs.map((s) => [s.sig, txResult({ sig: s.sig, sol: 0n })]));
  const { reader } = fakeRpc({ sigs, results });
  const win = await reader.transactions(W, MAX_TXS);
  assert.equal(win.requested, MAX_TXS, "the window cannot claim more rows than it asked for");
  assert.equal(win.txs.length, MAX_TXS);
  assert.equal(buildLedger(win, W).unreadable, 0);
});

test("an absurd block time is undated, never a thrown date", () => {
  for (const time of [1e15, -5, 0.5, 4_102_444_801]) {
    const t = parseTx(txResult({ sig: "huge", time, sol: -1n * LAMP, tokens: { [BONK]: 1n } }), "huge");
    assert.ok(t);
    assert.equal(t!.blockTime, null, `${time} is not a date Iris will format`);
    assert.equal(buildLedger({ requested: 1, failed: 0, txs: [t!] }, W).undated, 1);
  }
  const t = parseTx(txResult({ sig: "huge", time: 1e15, sol: 0n }), "huge")!;
  assert.equal(reportOf(ledgerOf([t])).verdict.code, "unreadable", "assembly never throws on it");
});

test("a batch that fails outright is a 503, not a smaller window", async () => {
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (Array.isArray(body)) return new Response("upstream down", { status: 500 });
    return Response.json({ jsonrpc: "2.0", id: body.id, result: Array.from({ length: 15 }, (_, i) => ({ signature: SIG(300 + i), slot: 1, blockTime: T0, err: null })) });
  }) as unknown as typeof fetch;
  await assert.rejects(
    rpcHistoryReader("https://rpc.example.test/k", fetchImpl).transactions(W, MAX_TXS),
    (e: unknown) => e instanceof SeekerError && e.status === 503,
    "half a history would make every number below it wrong",
  );
});

test("a batch that answers with something other than an array is a 503", async () => {
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (Array.isArray(body)) return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "bad batch" } });
    return Response.json({ jsonrpc: "2.0", id: body.id, result: [{ signature: SIG(400), slot: 1, blockTime: T0, err: null }] });
  }) as unknown as typeof fetch;
  await assert.rejects(rpcHistoryReader("https://rpc.example.test/k", fetchImpl).transactions(W, MAX_TXS), (e: unknown) => e instanceof SeekerError && e.status === 503);
});

// ---------------------------------------------------------------- what it never says

test("the report, the response and the log line carry no wallet, mint or signature", async () => {
  const store = mem();
  store.m.set("board:v2", JSON.stringify(assembleBoard({} as any, NOW, [])));
  const prep = await seedSession(store);
  await setConsent(store, prep.s, { granted: true }, NOW);
  const seen: string[] = [];
  const log = console.log, err = console.error, warn = console.warn;
  console.log = console.error = console.warn = (...a: unknown[]) => {
    seen.push(a.map(String).join(" "));
  };
  try {
    const e = { BOARD: store, REVIEW_SOURCES: src(historyOf({ txs: [buy("b1", BONK, 3n * LAMP), sell("s1", BONK, 4n * LAMP, T0 + 60)] })) } as any;
    const r = await call(e, "/v1/review", { headers: { authorization: `Bearer ${prep.token}` } });
    assert.equal(r.status, 200, await r.clone().text());
    const body = await r.text();
    for (const secret of [W, BONK]) assert.ok(!body.includes(secret), `the body must not carry ${secret}`);
    const joined = seen.join("\n");
    assert.ok(joined.includes("review_read"), "the read is still logged");
    for (const secret of [W, BONK]) assert.ok(!joined.includes(secret), `the log must not carry ${secret}`);
  } finally {
    console.log = log;
    console.error = err;
    console.warn = warn;
  }
});

// ---------------------------------------------------------------- consent ordering

test("consent withdrawn while the chain read runs is refused before the name call", async () => {
  const store = mem();
  const prep = await seedSession(store);
  await setConsent(store, prep.s, { granted: true }, NOW);
  let named = 0;
  const h: HistoryReader = {
    transactions: async () => {
      store.m.delete(consentKey(SGT));
      return { requested: 1, failed: 0, txs: [buy("b1", BONK, LAMP)] };
    },
  };
  const names: NameReader = {
    names: async () => {
      named += 1;
      return { names: new Map(), ok: true };
    },
  };
  await assert.rejects(reviewFor({}, store, prep.s, src(h, names), NOW), (e: unknown) => e instanceof SeekerError && e.code === "REVIEW_CONSENT_REQUIRED");
  assert.equal(named, 0, "no upstream call once the consent is gone");
});

test("a review uses its own budget: no holdings bucket, and a switched-off desk spends nothing", async () => {
  const store = mem();
  const prep = await seedSession(store);
  await setConsent(store, prep.s, { granted: true }, NOW);
  const h = historyOf({ txs: [] });
  await reviewFor({ REVIEW_LOOKUPS_PER_MIN: "2" }, store, prep.s, src(h), NOW);
  const keys = [...store.m.keys()];
  assert.ok(keys.some((k) => k.includes(":review:")), "the per-caller bucket was used");
  assert.ok(keys.some((k) => k.includes(":review-all:")), "the desk-wide bucket was used");
  assert.ok(!keys.some((k) => k.startsWith("rate:") && k.includes("holdings")), "holdings keeps its own buckets");

  const callerKey = keys.find((k) => k.includes(":review:"))!;
  const before = store.m.get(callerKey);
  await assert.rejects(reviewFor({ REVIEW_LOOKUPS_PER_MIN: "0" }, store, prep.s, src(h), NOW + 1), (e: unknown) => e instanceof SeekerError && e.status === 429);
  assert.equal(store.m.get(callerKey), before, "a desk that is switched off must not also spend the caller's minute");
});

// ---------------------------------------------------------------- positions

test("a half-sold position is not a loss, and a token swapped away is not held", () => {
  // Bought 1.0 of a token and sold 0.4: the rest is still there, so the SOL
  // that went out is not a realised loss.
  const half = ledgerOf([buy("b1", BONK, 2n * LAMP), raw({ sig: "s1", sol: 500_000_000n, tokens: { [BONK]: -400_000n }, time: T0 + 60 })]);
  const r = reportOf(half);
  assert.equal(r.positions[0].held, true);
  assert.equal(r.counts.roundTrips, 0, "half a position is not a round trip");
  assert.equal(r.counts.losers, 0);

  // Bought, then swapped away for another token: nothing is still held, and
  // there is no SOL hold time, because it was never sold for SOL.
  const away = ledgerOf([buy("b1", TOK(30), LAMP), raw({ sig: "t1", sol: -5000n, tokens: { [TOK(30)]: -1_000_000n, [TOK(31)]: 5_000n } })]);
  const r2 = reportOf(away);
  assert.equal(r2.positions[0].held, false, "a token swapped away is not still held");
  assert.equal(r2.positions[0].holdSecs, null);
});

test("a bundle-only trader is not told they made no trades", () => {
  const r = reportOf(ledgerOf([raw({ sig: "bundle", sol: -2n * LAMP, tokens: { [TOK(6)]: 1n, [TOK(7)]: 1n } })]));
  assert.equal(r.activity.complex, 1);
  assert.equal(r.activity.tokensTraded, 2, "both tokens moved");
  assert.notEqual(r.verdict.code, "no_trades");
  assert.equal(r.verdict.code, "too_few", "one bundle is one swap");
});

test("a token-to-token trader is not called an accumulator", () => {
  const txs = [1, 2, 3, 4].flatMap((i) => [
    buy(`b${i}`, TOK(40 + i), LAMP),
    raw({ sig: `x${i}`, sol: -5000n, tokens: { [TOK(40 + i)]: -1_000_000n, [TOK(50 + i)]: 1_000n } }),
  ]);
  const r = reportOf(ledgerOf(txs));
  assert.equal(r.activity.buys, 4);
  assert.equal(r.activity.sells, 0);
  assert.equal(r.activity.tokenToToken, 4);
  assert.notEqual(r.verdict.code, "accumulator");
  assert.equal(r.verdict.code, "mixed");
});

test("a DEX symbol that copies a known token is withheld", async () => {
  const f = (async () => Response.json([{ chainId: "solana", baseToken: { address: TOK(3), symbol: "USDC", name: "USD Coin" } }])) as unknown as typeof fetch;
  const r = await dexNameReader(f).names([TOK(3)]);
  assert.equal(r.ok, true);
  assert.equal(r.names.get(TOK(3)), null, "a copycat symbol is withheld, not shown");
});
