// Cross-package Phoenix v2 contract: the REAL desk Worker route, service,
// accepted reader and assembler (fed by in-memory fake Phoenix HTTP) → JSON →
// the REAL mobile validator and api.ts, with no hand-built DTO in between.
// All Phoenix bodies are SYNTHETIC (iris-desk/tests/phoenix-synthetic.ts and
// tests/fixtures/phoenix-demo-synthetic.json) or the archived SDK fixture with
// only its placeholder authority substituted in memory. Nothing calls Phoenix.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import worker from "../../iris-desk/src/worker.ts";
import { assembleBoard } from "../../iris-desk/src/board.ts";
import { PHOENIX_SERVICE_DEADLINE_MS } from "../../iris-desk/src/perps-phoenix-service.ts";
import { MAX_MARGIN_POSITIONS as DESK_MAX_MARGIN_POSITIONS, MAX_POSITIONS_PER_SUBACCOUNT as DESK_MAX_POSITIONS_PER_SUBACCOUNT, MAX_ROWS as DESK_MAX_ROWS, MAX_SUBACCOUNTS as DESK_MAX_SUBACCOUNTS, MAX_TRIGGER_GROUPS as DESK_MAX_TRIGGER_GROUPS, PHOENIX_MAX_BYTES, PHOENIX_ORIGIN as DESK_ORIGIN, PHOENIX_REASONS as DESK_REASONS, PHOENIX_SOL_SYMBOLS, PHOENIX_TIMEOUT_MS } from "../../iris-desk/src/perps-phoenix.ts";
import { perpsConsentKey } from "../../iris-desk/src/seeker.ts";
import { HOLDER, mem, seedSession, SGT, ORIGIN, type MemStore } from "../../iris-desk/tests/support.ts";
import { escrow, fakeHttp, isolatedLong, margin, mark, market, order, pos, posMargin, sdkFixtureText, SOL, spline, spot, state, sub, tp, type Answer, type J } from "../../iris-desk/tests/phoenix-synthetic.ts";
import { demoPhoenixPerps, MAX_INCONSISTENT_PATHS, MAX_OMISSION_PATHS, MAX_OMITTED_AS_EMPTY_PATHS, parsePhoenixPerps, PHOENIX_DESK_MAX_ROWS, PHOENIX_DESK_MAX_SUBACCOUNTS, PHOENIX_ORIGIN, PHOENIX_REASONS, PHOENIX_SYMBOL_PINS } from "../src/core/perpsPhoenix";
import { phoenixView } from "../src/core/perpsPhoenixView";
import { fetchPerps, fetchPerpsConsent, PERPS_TIMEOUT_MS, setPerpsConsent } from "../src/api";
import type { Connection } from "../src/core/connect";

const SECRET = "test-secret-0123456789abcdef0123456789abcdef";

/** A desk with Phoenix enabled and an injected fake transport, plus a mobile
 *  Connection whose global fetch is routed in memory to worker.fetch. Any
 *  other URL the app (or anything else) asks the global fetch for is counted
 *  and refused: the desk must never use the global fetch for Phoenix. */
async function deskAndApp(answers: Partial<Record<"trader" | "market" | "mark", Answer>>, over: J = {}, grant = true) {
  const store: MemStore = mem();
  store.m.set("board:v2", JSON.stringify(assembleBoard({} as any, Date.now(), [])));
  const h = fakeHttp({ trader: answers.trader ?? { body: state(HOLDER) }, market: answers.market ?? { body: market() }, mark: answers.mark ?? { body: mark() } });
  const env = { BOARD: store, SIWS_SECRET: SECRET, PERPS_ENABLED: "true", PERPS_PHOENIX: { fetchImpl: h.fetchImpl, solSymbol: SOL, wireProfile: "openapi-v1", ...over } } as any;
  const a = await seedSession(store);
  const c: Connection = { token: a.token, api: ORIGIN, seeker: { wallet: HOLDER, skr: null, memberNumber: "7", trialEndsAt: a.row.trialEndsAt, sessionExpiresAt: a.row.expiresAt } };
  const stray: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith(`${ORIGIN}/`)) {
      stray.push(url);
      throw new TypeError("network denied");
    }
    return worker.fetch(new Request(url, init), env, {} as any);
  }) as typeof fetch;
  const restore = () => void (globalThis.fetch = original);
  try {
    if (grant) assert.equal(await setPerpsConsent(c, true), true);
  } catch (e) {
    restore();
    throw e;
  }
  return { store, h, c, stray, restore, env, a };
}

/** One read through mobile api.fetchPerps → Worker → service → reader → fake HTTP. */
async function viaApp(answers: Partial<Record<"trader" | "market" | "mark", Answer>>, over: J = {}) {
  const d = await deskAndApp(answers, over);
  try {
    const res = await fetchPerps(d.c);
    assert.ok(res, "the desk answered");
    return { status: res!.status, body: res!.body as any, parsed: res!.status === 200 ? parsePhoenixPerps(res!.body, Date.now()) : null, h: d.h, stray: d.stray };
  } finally {
    d.restore();
  }
}

test("app and desk share one reason list, origin, symbol pins and a deadline below the app's actual request timeout", () => {
  assert.deepEqual([...PHOENIX_REASONS], [...DESK_REASONS]);
  assert.equal(PHOENIX_ORIGIN, DESK_ORIGIN);
  assert.deepEqual([...PHOENIX_SYMBOL_PINS], [...PHOENIX_SOL_SYMBOLS]);
  assert.equal(PERPS_TIMEOUT_MS, 20_000);
  assert.ok(PHOENIX_SERVICE_DEADLINE_MS < PERPS_TIMEOUT_MS, "the desk returns before the app gives up");
  assert.ok(PHOENIX_TIMEOUT_MS <= PHOENIX_SERVICE_DEADLINE_MS, "the reader's 8 s is per GET, inside the aggregate");
});

test("end to end: app consent (venue-bound) → app read → desk route → real reader over fake HTTP → strict app parser, byte-exact", async () => {
  const d = await deskAndApp({}, {}, false);
  try {
    assert.equal(await fetchPerpsConsent(d.c), false);
    d.store.m.set(perpsConsentKey(SGT), JSON.stringify({ wallet: HOLDER, session: d.a.id, grantedAt: "2026-11-23T22:00:00Z" }));
    assert.equal(await fetchPerpsConsent(d.c), false, "a Flash-era row never reads as Phoenix consent");
    const refused = await fetchPerps(d.c);
    assert.deepEqual([refused?.status, (refused?.body as any)?.error], [403, "PERPS_CONSENT_REQUIRED"]);
    assert.equal(d.h.calls.length, 0);
    assert.equal(await setPerpsConsent(d.c, true), true);
    assert.equal(await fetchPerpsConsent(d.c), true);
    const res = await fetchPerps(d.c);
    assert.equal(res?.status, 200);
    const app = parsePhoenixPerps(res!.body, Date.now());
    assert.ok(app, JSON.stringify(res!.body).slice(0, 400));
    assert.deepEqual(app, res!.body, "nothing is rewritten between desk and app");
    assert.deepEqual([app!.positions[0].id, app!.positions[0].sizeSol, app!.positions[0].sizeUsd, app!.subaccounts[0].collateralUsd, app!.sourceAt, app!.liveScenarioEnabled], ["1:SOL-PERP", "1", "1423.15", "250.5", null, false]);
    assert.deepEqual(d.h.calls.map((c) => c.route), ["trader", "market", "mark"]);
    assert.deepEqual(d.stray, [], "only the desk origin was fetched globally; Phoenix only through the injected transport");
    assert.equal(await setPerpsConsent(d.c, false), false);
    assert.equal((await fetchPerps(d.c))?.status, 403);
    assert.equal(await fetchPerpsConsent(d.c), false);
  } finally {
    d.restore();
  }
});

const lone = (over: J = {}, lots = "1000") => state(HOLDER, [sub(0), isolatedLong(lots, over)]);
const REASON_CASES: [string, { trader: J; m?: Answer }][] = [
  ["incomplete_context", { trader: (() => { const b = lone(); delete b.snapshot.subaccounts[1].escrowRequests; return b; })() }],
  ["margin_inconsistent", { trader: lone({ margin: margin({ [SOL]: posMargin({ positionValue: "-1423.15" }) }) }) }],
  ["unsupported_market", { trader: lone({ positions: [pos("BTC-PERP", "1000")], margin: margin({ "BTC-PERP": posMargin() }) }) }],
  ["market_unknown", { trader: lone(), m: { status: 500, text: "{}" } }],
  ["market_inactive", { trader: lone(), m: { body: market({ marketStatus: "paused" }) } }],
  ["missing_size", { trader: lone({ margin: margin({ [SOL]: posMargin({ positionValue: "0" }) }) }, "0") }],
  ["cross_margin", { trader: state(HOLDER, [sub(0, { positions: [pos(SOL, "1000")], margin: margin({ [SOL]: posMargin() }) })]) }],
  ["multiple_positions", { trader: state(HOLDER, [isolatedLong(), sub(2, { positions: [pos("BTC-PERP", "5")], margin: margin({ "BTC-PERP": posMargin() }) })]) }],
  ["margin_unavailable", { trader: lone({ margin: margin({}) }) }],
  ["spot_collateral", { trader: state(HOLDER, [sub(0, { spotCollaterals: [spot("SOL", "5")] }), isolatedLong()]) }],
  ["open_orders", { trader: lone({ orders: [{ symbol: SOL, orders: [order()] }] }) }],
  ["triggers", { trader: lone({ positions: [pos(SOL, "1000", { takeProfitTriggers: [tp()] })] }) }],
  ["splines", { trader: lone({ splines: [spline()] }) }],
  ["escrow", { trader: lone({ escrowRequests: [escrow()] }) }],
];

test("all 14 desk reasons, produced by the real route, parse in the app unchanged and keep figures visible", async () => {
  assert.deepEqual(REASON_CASES.map(([r]) => r), [...DESK_REASONS]);
  for (const [reason, { trader, m }] of REASON_CASES) {
    const r = await viaApp({ trader: { body: trader }, market: m ?? { body: market() } });
    assert.equal(r.status, 200, reason);
    assert.ok(r.parsed, `desk reason ${reason} must survive in the app`);
    assert.deepEqual(r.parsed, r.body);
    assert.ok(r.parsed!.positions.some((p) => p.unsupportedReasons.includes(reason as never)), reason);
    assert.ok(r.parsed!.positions.every((p) => !p.supported || p.unsupportedReasons.length === 0));
  }
});

test("states, both wire profiles, the SDK fixture, identity grammar and partial sources reach the app exactly", async () => {
  const bodies: [string, Partial<Record<"trader" | "market" | "mark", Answer>>, J][] = [
    ["empty", { trader: { body: state(HOLDER, [sub(0)]) } }, {}],
    ["no_account", { trader: { body: state(HOLDER, []) } }, {}],
    ["incomplete", { trader: { body: (() => { const b = state(HOLDER, [sub(0)]); delete b.snapshot.subaccounts[0].orders; return b; })() } }, {}],
    ["sdk fixture openapi", { trader: { text: sdkFixtureText(HOLDER) } }, {}],
    ["sdk fixture sdk profile", { trader: { text: sdkFixtureText(HOLDER) } }, { wireProfile: "sdk-930d6004-v1" }],
    ["sdk omission", { trader: { body: (() => { const b = state(HOLDER, [isolatedLong()]); delete b.snapshot.subaccounts[0].orders; return b; })() } }, { wireProfile: "sdk-930d6004-v1" }],
    ["short", { trader: { body: lone({}, "-1000") } }, {}],
    ["zero lots", { trader: { body: lone({ margin: margin({ [SOL]: posMargin({ positionValue: "0" }) }) }, "0") } }, {}],
    ["negative exponent", { trader: { body: lone({}, "7") }, market: { body: market({ baseLotsDecimals: -2 }) } }, {}],
    ["30 fraction digits", { trader: { body: lone({}, "1") }, market: { body: market({ baseLotsDecimals: 30 }) } }, {}],
    ["i64 max lots", { trader: { body: lone({}, "9223372036854775807") }, market: { body: market({ baseLotsDecimals: 0 }) } }, {}],
    ["hyphenated multi", { trader: { body: state(HOLDER, [isolatedLong(), sub(2, { positions: [pos("JITO-SOL-PERP", "5"), pos("BTC-PERP", "-3")], margin: margin({ "JITO-SOL-PERP": posMargin(), "BTC-PERP": posMargin({ positionValue: "-1" }) }) })]) } }, {}],
    ["no boundary", { trader: { body: lone({ margin: margin({ [SOL]: posMargin({ liquidationPrice: "-1" }) }) }) } }, {}],
    ["margin error", { trader: { body: state(HOLDER, [sub(0), isolatedLong("1000", { margin: null, marginError: "insufficient_data" })]) } }, {}],
    ["mark error", { mark: { status: 503, text: "{}" } }, {}],
    ["mark null", { mark: { body: mark(null) } }, {}],
    ["mark out of range", { mark: { body: mark(1e21) } }, {}],
    ["market bad", { market: { body: { nope: true } } }, {}],
  ];
  for (const [name, answers, over] of bodies) {
    const r = await viaApp(answers, over);
    assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body).slice(0, 200)}`);
    assert.ok(r.parsed, `${name} must parse in the app: ${JSON.stringify(r.body).slice(0, 600)}`);
    assert.deepEqual(r.parsed, r.body, name);
    assert.deepEqual(r.stray, [], name);
  }
});

// B1 (fix1): the mark belongs to the one pinned market. A real multi-market
// desk read → app parse → display model must never show the pinned SOL-PERP
// mark (or a SOL conversion) on another market's row; matching is exact and
// case-sensitive, and an unread pinned mark stays honestly unavailable.
const multiMarket = () => state(HOLDER, [
  isolatedLong(),
  sub(2, { positions: [pos("BTC-PERP", "5"), pos("sol-perp", "-3")], margin: margin({ "BTC-PERP": posMargin(), "sol-perp": posMargin({ positionValue: "-1" }) }) }),
]);
test("B1: only the pinned market's row shows the mark; other rows (case-sensitive) never show the pinned price, end to end", async () => {
  const r = await viaApp({ trader: { body: multiMarket() }, mark: { body: mark(143.21) } });
  assert.equal(r.status, 200);
  assert.ok(r.parsed, JSON.stringify(r.body).slice(0, 400));
  assert.deepEqual(r.parsed, r.body);
  assert.deepEqual(r.stray, []);
  assert.equal(r.parsed!.source.symbolPin, "SOL-PERP");
  assert.deepEqual([r.parsed!.mark.status, r.parsed!.mark.priceUsd], ["ok", "143.21"]);
  const v = phoenixView(r.parsed!);
  const rowsOf = (id: string) => Object.fromEntries(v.subaccounts.flatMap((s) => s.positions).find((p) => p.key === id)!.rows);
  const pinned = rowsOf("1:SOL-PERP");
  assert.equal(pinned["Mark (venue, JSON number)"], "$143.21", "the pinned row keeps its exact venue mark");
  assert.equal(pinned["Size in SOL (exact lot shift)"], "1");
  for (const id of ["2:BTC-PERP", "2:sol-perp"]) {
    const row = rowsOf(id);
    assert.equal(row["Mark (venue, JSON number)"], "Not read (only the SOL-PERP mark is read)", id);
    assert.equal(row["Size in SOL (exact lot shift)"], "Not converted (only SOL-PERP is converted to SOL)", id);
    for (const [, value] of Object.entries(row)) assert.doesNotMatch(value, /143\.21/, `${id} never shows the pinned mark`);
  }
  assert.deepEqual(v.sources, ["Market details (SOL-PERP only): read (active)", "Mark (SOL-PERP only): read"]);
  // The pinned mark unread: the pinned row says unavailable; other rows still say not read.
  const down = await viaApp({ trader: { body: multiMarket() }, mark: { status: 503, text: "{}" } });
  assert.equal(down.status, 200);
  assert.ok(down.parsed);
  const dv = phoenixView(down.parsed!);
  const all = Object.fromEntries(dv.subaccounts.flatMap((s) => s.positions).map((p) => [p.key, Object.fromEntries(p.rows)["Mark (venue, JSON number)"]]));
  assert.deepEqual(all, { "1:SOL-PERP": "Unavailable", "2:BTC-PERP": "Not read (only the SOL-PERP mark is read)", "2:sol-perp": "Not read (only the SOL-PERP mark is read)" });
  assert.deepEqual(dv.sources, ["Market details (SOL-PERP only): read (active)", "Mark (SOL-PERP only): unavailable (Phoenix was unreachable or refused)"]);
  // Pin "SOL": a SOL-PERP row is another market, exactly as the desk classifies it.
  const sol = await viaApp({
    trader: { body: state(HOLDER, [isolatedLong("1000", { positions: [pos("SOL", "1000")], margin: margin({ SOL: posMargin() }) }), sub(2, { positions: [pos(SOL, "5")], margin: margin({ [SOL]: posMargin() }) })]) },
    market: { body: market({ symbol: "SOL" }) },
    mark: { body: mark(99.5, { symbol: "SOL" }) },
  }, { solSymbol: "SOL" });
  assert.equal(sol.status, 200);
  assert.ok(sol.parsed, JSON.stringify(sol.body).slice(0, 400));
  const sv = phoenixView(sol.parsed!);
  const marks = Object.fromEntries(sv.subaccounts.flatMap((s) => s.positions).map((p) => [p.key, Object.fromEntries(p.rows)["Mark (venue, JSON number)"]]));
  assert.deepEqual(marks, { "1:SOL": "$99.5", "2:SOL-PERP": "Not read (only the SOL mark is read)" });
  assert.deepEqual(sv.sources, ["Market details (SOL only): read (active)", "Mark (SOL only): read"]);
});

// B2 (fix1): omission-path lists. The accepted reader records one path per
// omitted list: 6 subaccount lists, 4 legacy trigger lists per position row and
// 4 per canonical trigger group, so valid desk output exceeds 1024 paths.
// SYNTHETIC, hand-written bodies: zero-lot rows on made-up symbols.
const LEGACY = ["takeProfitTriggers", "stopLossTriggers", "conditionalTakeProfitTriggers", "conditionalStopLossTriggers"];
function zeroLotBody(rows: number, o: { symbolLen?: number; firstSub?: number } = {}) {
  const subs: J[] = [];
  for (let i = 0, left = rows; left > 0; i++) {
    const n = Math.min(32, left);
    left -= n;
    const positions = Array.from({ length: n }, (_, j) => {
      const p: J = pos(o.symbolLen ? `X${String(j).padStart(o.symbolLen - 1, "0")}` : `X${j}`, "0");
      for (const k of LEGACY) delete p[k];
      return p;
    });
    subs.push(sub((o.firstSub ?? 0) + i, { positions, spotCollaterals: [], margin: margin({}) }));
  }
  return state(HOLDER, subs);
}
test("B2: desk 200 envelopes with more than 1024 omission paths reach the app through the real route and parse (1024/1028/1152, both profiles)", async () => {
  const cases: [number, string, "incomplete" | "omittedAsEmpty", number][] = [
    [256, "openapi-v1", "incomplete", 1024],
    [257, "openapi-v1", "incomplete", 1028],
    [288, "openapi-v1", "incomplete", 1152],
    [256, "sdk-930d6004-v1", "omittedAsEmpty", 1024],
    [257, "sdk-930d6004-v1", "omittedAsEmpty", 1028],
    [288, "sdk-930d6004-v1", "omittedAsEmpty", 1152],
  ];
  for (const [rows, wireProfile, list, paths] of cases) {
    const body = zeroLotBody(rows);
    const text = JSON.stringify(body);
    assert.ok(Buffer.byteLength(text) < 262_144, "inside the reader's body cap");
    const r = await viaApp({ trader: { text } }, { wireProfile });
    const name = `${rows} rows ${wireProfile}`;
    assert.equal(r.status, 200, name);
    assert.ok(r.body, `${name}: the app kept the body`);
    assert.equal(r.body[list].length, paths, name);
    assert.equal(r.body.positions.length, rows, name);
    assert.ok(r.parsed, `${name}: a valid desk envelope must validate in the app`);
    assert.deepEqual(r.parsed, r.body, name);
    assert.deepEqual(r.h.calls.map((c) => c.route), ["trader", "market", "mark"], name);
    assert.deepEqual(r.stray, [], name);
  }
});

test("B2 bound basis: the app's path caps are derived from the accepted reader's exported element caps", () => {
  assert.equal(PHOENIX_DESK_MAX_ROWS, DESK_MAX_ROWS);
  assert.equal(PHOENIX_DESK_MAX_SUBACCOUNTS, DESK_MAX_SUBACCOUNTS);
  assert.deepEqual([DESK_MAX_POSITIONS_PER_SUBACCOUNT, DESK_MAX_TRIGGER_GROUPS, DESK_MAX_MARGIN_POSITIONS, PHOENIX_MAX_BYTES], [32, 32, 64, 262_144]);
  assert.equal(MAX_OMISSION_PATHS, 4 * DESK_MAX_ROWS + 2 * DESK_MAX_SUBACCOUNTS);
  assert.equal(MAX_OMITTED_AS_EMPTY_PATHS, 4 * DESK_MAX_ROWS);
  assert.equal(MAX_INCONSISTENT_PATHS, DESK_MAX_ROWS);
});

// High-expansion SYNTHETIC bodies: 32-character made-up symbols, 3-digit
// subaccount indices, every optional list omitted, minimal unused raw values.
const sym32 = (i: number, j: number) => `Z${String(i).padStart(3, "0")}${String(j).padStart(28, "0")}`;
const minRow = (symbol: string, lots = "0", entry = "0") => ({ symbol, positionSequenceNumber: "0", basePositionLots: lots, entryPriceTicks: "0", entryPriceUsd: entry, virtualQuotePositionLots: "0", unsettledFundingQuoteLots: "0", accumulatedFundingQuoteLots: "0" });
const bareSub = (i: number, over: J = {}) => ({ subaccountIndex: i, sequence: 0, collateral: "0", ...over });
function wide(o: { rowSubs: number; rows: number; bareSubs: number; groups?: boolean; risks?: boolean; entry?: string; fill?: number }) {
  const subs: J[] = [];
  let idx = 192, left = o.rows;
  for (let s = 0; s < o.rowSubs; s++, idx++) {
    const n = Math.min(32, left);
    left -= n;
    const positions: J[] = Array.from({ length: n }, (_, j) => minRow(sym32(idx, j), o.risks && s === 0 && j < 2 ? "-1" : "0"));
    const x: J = bareSub(idx, { positions });
    if (o.groups) x.triggers = Array.from({ length: n }, (_, j) => ({ symbol: sym32(idx, j) }));
    if (o.risks && s === 0) positions[0].takeProfitTriggers = [tp()];
    subs.push(x);
  }
  if (o.risks) {
    // One subaccount carries every account-wide reason: spot, an order, a spline, escrow and an orphan margin entry.
    subs.push(bareSub(idx++, { spotCollaterals: [spot("SOL", "5")], positions: [], orders: [{ symbol: "Q", orders: [order()] }], triggers: [], splines: [spline("Q")], escrowRequests: [{ ...escrow(), actions: [] }], margin: margin({ ORPHAN: posMargin() }) }));
  }
  for (let b = 0; b < o.bareSubs; b++) subs.push(bareSub(idx++));
  const body = state(HOLDER, subs);
  if (o.entry) {
    // Lengthen entry prices (copied 1:1 into the envelope) until the body is at `fill` bytes.
    let size = Buffer.byteLength(JSON.stringify(body));
    for (const s of subs) for (const p of s.positions ?? []) {
      const grow = o.entry.length - p.entryPriceUsd.length;
      if (size + grow > (o.fill ?? 262_000)) break;
      p.entryPriceUsd = o.entry;
      size += grow;
    }
  }
  return JSON.stringify(body);
}
test("B2 response budget: maximal-path and high-expansion desk envelopes stay under the app's 1,000,000-char response cap and parse", async (t) => {
  const LONG = `${"0".repeat(15)}${"9".repeat(15)}.${"9".repeat(30)}`; // 61-char venue decimal, 15 significant integer digits
  const cases: [string, string, string, Record<string, number>][] = [
    ["64 subs, 960 rows, 4194 paths", "openapi-v1", wide({ rowSubs: 30, rows: 960, bareSubs: 34 }), { incomplete: 4194 }],
    ["64 subs, 960 rows, SDK", "sdk-930d6004-v1", wide({ rowSubs: 30, rows: 960, bareSubs: 34 }), { incomplete: 128, omittedAsEmpty: 4066 }],
    ["480 rows + 480 trigger groups", "openapi-v1", wide({ rowSubs: 15, rows: 480, bareSubs: 49, groups: true }), { incomplete: 4194 }],
    ["32 subs, 992 rows", "openapi-v1", wide({ rowSubs: 31, rows: 992, bareSubs: 1 }), { incomplete: 4129 }],
    ["every account-wide reason, body filled to the cap", "openapi-v1", wide({ rowSubs: 31, rows: 985, bareSubs: 0, risks: true, entry: LONG }), {}],
    ["every account-wide reason, SDK, body filled to the cap", "sdk-930d6004-v1", wide({ rowSubs: 31, rows: 985, bareSubs: 0, risks: true, entry: LONG }), {}],
  ];
  for (const [name, wireProfile, text, counts] of cases) {
    const inputBytes = Buffer.byteLength(text);
    assert.ok(inputBytes <= 262_144, `${name}: ${inputBytes} B is inside the reader cap`);
    const started = Date.now();
    const d = await deskAndApp({ trader: { text } }, { wireProfile });
    try {
      const raw = await (await globalThis.fetch(`${ORIGIN}/v1/perp`, { headers: { authorization: `Bearer ${d.c.token}` } })).text();
      const viaApi = await fetchPerps(d.c);
      const ms = Date.now() - started;
      assert.equal(viaApi?.status, 200, `${name}: ${raw.slice(0, 200)}`);
      assert.ok(raw.length < 1_000_000, `${name}: ${raw.length} chars`);
      assert.ok(viaApi!.body, `${name}: api.call kept the body`);
      const body = viaApi!.body as any;
      for (const [k, n] of Object.entries(counts)) assert.equal(body[k].length, n, `${name} ${k}`);
      const t0 = Date.now();
      const parsed = parsePhoenixPerps(body, Date.now());
      const parseMs = Date.now() - t0;
      assert.ok(parsed, `${name}: must validate in the app`);
      assert.ok(JSON.stringify(body).length < 1_000_000, name);
      assert.deepEqual(d.stray, [], name);
      t.diagnostic(JSON.stringify({ case: name, wireProfile, inputBytes, envelopeChars: raw.length, envelopeBytes: Buffer.byteLength(raw), positions: body.positions.length, subaccounts: body.subaccounts.length, incomplete: body.incomplete.length, omittedAsEmpty: body.omittedAsEmpty.length, inconsistent: body.inconsistent.length, reasonsPerRow: body.positions[0].unsupportedReasons.length, providerCalls: d.h.calls.length, roundTripMs: ms, parseMs }));
    } finally {
      d.restore();
    }
  }
});

test("the app's synthetic demo is exactly the real desk assembler's output for the declared synthetic fixture (only mode differs)", async () => {
  const fx = JSON.parse(readFileSync(new URL("./fixtures/phoenix-demo-synthetic.json", import.meta.url), "utf8"));
  assert.match(fx._provenance, /SYNTHETIC/);
  assert.match(fx._provenance, /NOT a Phoenix capture/);
  const trader = { ...fx.trader, authority: HOLDER };
  const r = await viaApp({ trader: { body: trader }, market: { body: fx.market }, mark: { body: fx.mark } });
  assert.equal(r.status, 200);
  assert.equal(r.body.mode, "live", "the route labels its own reads");
  const demo = demoPhoenixPerps(Date.parse(r.body.observedAt));
  assert.deepEqual({ ...r.body, mode: "demo" }, demo, "demo = assembler(synthetic fixture), relabelled demo; nothing invented");
  assert.ok(parsePhoenixPerps(demo, Date.now()));
});

test("timeouts: a hung Phoenix market still returns to the app well inside its request timeout, with the deadline recorded", async () => {
  const started = Date.now();
  const r = await viaApp({ market: { hang: true } }, { deadlineMs: 250 });
  const elapsed = Date.now() - started;
  assert.equal(r.status, 200);
  assert.ok(r.parsed);
  assert.deepEqual([r.parsed!.market.status, r.parsed!.market.errorCode], ["error", "PHOENIX_DEADLINE"]);
  assert.ok(elapsed < PERPS_TIMEOUT_MS && elapsed < 2_000, `${elapsed} ms`);
  const dead = await viaApp({ trader: { hang: true } }, { deadlineMs: 200 });
  assert.deepEqual([dead.status, dead.body], [503, { error: "PHOENIX_DEADLINE" }], "a timed-out account is an error, never an empty account");
});

test("desk refusals reach the app as errors the parser never mistakes for an account", async () => {
  for (const [answers, status, error] of [
    [{ trader: { status: 500, text: "{}" } }, 503, "PHOENIX_UNAVAILABLE"],
    [{ trader: { text: "{" } }, 502, "PHOENIX_BAD_RESPONSE"],
  ] as [Partial<Record<"trader", Answer>>, number, string][]) {
    const r = await viaApp(answers);
    assert.deepEqual([r.status, r.body], [status, { error }]);
    assert.equal(parsePhoenixPerps(r.body, Date.now()), null);
  }
});
