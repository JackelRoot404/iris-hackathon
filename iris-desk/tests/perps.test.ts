// Perps companion (Flash, read-only): parser, fixed-origin reader, consent and
// the /v1/perp route. Every test here uses fixtures or fakes; nothing calls
// flashapi.trade.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  assemblePerps,
  flashReader,
  FLASH_ORIGIN,
  hasPerpsConsent,
  MAX_POSITIONS,
  parseMark,
  parseOwner,
  perpsConsentKey,
  perpsEnabled,
  perpsFor,
  PERPS_SOURCE_URL,
  setPerpsConsent,
    type PerpsSources,
} from "../src/perps.ts";
import { consentKey, hasConsent, setConsent } from "../src/holdings.ts";
import { issueSiws, sessionFor, signIn, signOut, sweep, SeekerError, type SgtLookup } from "../src/seeker.ts";
import { fakeMint, HOLDER, landSignIn, mem, NOW, ORIGIN, prepareSession, seedSession, SGT, wallet } from "./support.ts";

const THIEF = "ThiefWa11etAddress11111111111111111111111111";
const BASKET = "Bask3tPubkey11111111111111111111111111111111";
const MKT = fakeMint("Mkt", 1);
const MKT2 = fakeMint("Mkt", 2);

const SOL_LONG = {
  marketSymbol: "SOL",
  collateralSymbol: "USDC",
  sideUi: "Long",
  entryPriceUi: "142.315",
  sizeAmountUi: "1.25",
  sizeUsdUi: "177.89375",
  collateralUsdUi: "35.5",
  pnlWithFeeUsdUi: "-1.204",
  liquidationPriceUi: "118.4",
  leverageUi: "5.01",
};

const ownerBody = (positions: Record<string, unknown> | null = { [MKT]: SOL_LONG }, orders: Record<string, unknown> | null = {}, owner = HOLDER) => ({
  owner,
  basketPubkey: BASKET,
  basketData: "AQIDBA==",
  positionMetrics: positions,
  orderMetrics: orders,
});
const priceBody = (ms = NOW - 5_000, price: unknown = 143.21) => ({ priceUi: price, timestampUs: ms * 1000 });

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof SeekerError ? e.code : `other:${String(e)}`;
  }
  return "no-throw";
};
const codeAsync = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e instanceof SeekerError ? e.code : `other:${String(e)}`;
  }
  return "no-throw";
};

// ---------------------------------------------------------------- parser

test("parseOwner: one SOL/USDC position, decimal strings preserved, mapped to the contract fields", () => {
  const r = parseOwner(ownerBody(), HOLDER);
  assert.equal(r.state, "positions");
  assert.equal(r.hasOpenOrders, false);
  assert.deepEqual(r.positions, [
    {
      id: MKT,
      symbol: "SOL",
      collateralSymbol: "USDC",
      side: "long",
      entryPriceUsd: "142.315",
      sizeUsd: "177.89375",
      sizeSol: "1.25",
      collateralUsd: "35.5",
      pnlUsd: "-1.204",
      liquidationPriceUsd: "118.4",
      leverage: "5.01",
      supported: true,
      unsupportedReason: null,
    },
  ]);
});

test("parseOwner: documented BasketSnapshotDto (basketData is a base64 string) parses; any other basketData type or malformed base64 fails", () => {
  // Shape from Flash's Account & positions reference: basketData is
  // "Base64 raw basket bytes; null if not yet ingested". Never decoded here.
  const documented = { owner: HOLDER, basketPubkey: BASKET, basketData: "AQIDBA==", positionMetrics: { [MKT]: SOL_LONG }, orderMetrics: {} };
  const r = parseOwner(documented, HOLDER);
  assert.equal(r.state, "positions");
  assert.equal(r.positions.length, 1);
  assert.equal(r.positions[0].supported, true);
  assert.equal(parseOwner({ ...documented, positionMetrics: {} }, HOLDER).state, "empty");
  for (const ok of ["AQID", "AQI=", "AQ==", "+/+/"]) assert.equal(parseOwner({ ...documented, basketData: ok }, HOLDER).state, "positions", ok);
  for (const bad of [{}, { owner: HOLDER, positions: [] }, [], 5, true, "", "AQIDBA=", "AQIDBA===", "AQ=D", "AQ ID", "AQIDBA==\n", "-_-_", undefined]) {
    assert.equal(code(() => parseOwner({ ...documented, basketData: bad }, HOLDER)), "FLASH_BAD_RESPONSE", JSON.stringify(bad));
  }
  // Documented null (not yet ingested) stays not_indexed.
  assert.equal(parseOwner({ ...documented, basketPubkey: null, basketData: null, positionMetrics: {} }, HOLDER).state, "not_indexed");
});

test("parseOwner: a null basket is not indexed, never an empty account", () => {
  for (const body of [
    { owner: HOLDER, basketPubkey: null, basketData: null, positionMetrics: {}, orderMetrics: {} },
    { owner: HOLDER, basketPubkey: null, basketData: null, positionMetrics: null, orderMetrics: null },
    { owner: HOLDER, basketPubkey: null, basketData: null },
  ]) {
    const r = parseOwner(body, HOLDER);
    assert.equal(r.state, "not_indexed");
    assert.deepEqual(r.positions, []);
  }
  // A null basket that still claims positions contradicts itself.
  assert.equal(code(() => parseOwner({ owner: HOLDER, basketPubkey: null, basketData: null, positionMetrics: { [MKT]: SOL_LONG }, orderMetrics: {} }, HOLDER)), "FLASH_BAD_RESPONSE");
});

test("parseOwner: an indexed basket with no positions is empty; missing maps are malformed, not empty", () => {
  assert.equal(parseOwner(ownerBody({}), HOLDER).state, "empty");
  assert.equal(code(() => parseOwner(ownerBody(null), HOLDER)), "FLASH_BAD_RESPONSE");
  assert.equal(code(() => parseOwner({ ...ownerBody(), positionMetrics: undefined }, HOLDER)), "FLASH_BAD_RESPONSE");
  assert.equal(code(() => parseOwner(ownerBody({}, null), HOLDER)), "FLASH_BAD_RESPONSE");
  assert.equal(code(() => parseOwner(ownerBody({}, [] as any), HOLDER)), "FLASH_BAD_RESPONSE");
});

test("parseOwner: sentinels and non-finite values become null; negative PnL stays; junk fails the whole response", () => {
  const r = parseOwner(
    ownerBody({
      [MKT]: {
        ...SOL_LONG,
        entryPriceUi: "NaN",
        sizeUsdUi: "Infinity",
        collateralUsdUi: "",
        liquidationPriceUi: "0",
        leverageUi: "18446744073709551615",
        pnlWithFeeUsdUi: "-12.5",
      },
    }),
    HOLDER,
  );
  const p = r.positions[0];
  assert.equal(p.entryPriceUsd, null);
  assert.equal(p.sizeUsd, null);
  assert.equal(p.collateralUsd, null);
  assert.equal(p.liquidationPriceUsd, null, "a zero liquidation price is a sentinel, not a price");
  assert.equal(p.leverage, null, "u64::MAX is a sentinel");
  assert.equal(p.pnlUsd, "-12.5");
  assert.equal(parseOwner(ownerBody({ [MKT]: { ...SOL_LONG, entryPriceUi: "-3" } }), HOLDER).positions[0].entryPriceUsd, null, "a negative price is no price");
  assert.equal(parseOwner(ownerBody({ [MKT]: { ...SOL_LONG, pnlWithFeeUsdUi: null } }), HOLDER).positions[0].pnlUsd, null);
  assert.equal(parseOwner(ownerBody({ [MKT]: { ...SOL_LONG, pnlWithFeeUsdUi: "0" } }), HOLDER).positions[0].pnlUsd, "0", "zero PnL is a value");
  // Every positive-only field: zero or negative is null.
  for (const [field, out] of [["entryPriceUi", "entryPriceUsd"], ["sizeAmountUi", "sizeSol"], ["sizeUsdUi", "sizeUsd"], ["collateralUsdUi", "collateralUsd"], ["liquidationPriceUi", "liquidationPriceUsd"], ["leverageUi", "leverage"]] as const) {
    for (const v of ["0", "0.000", "-0", "-1.5"]) {
      assert.equal((parseOwner(ownerBody({ [MKT]: { ...SOL_LONG, [field]: v } }), HOLDER).positions[0] as any)[out], null, `${field}=${v}`);
    }
  }
  for (const bad of [142.3, "1e5", "12,5", "0x10", { v: 1 }, true]) {
    assert.equal(code(() => parseOwner(ownerBody({ [MKT]: { ...SOL_LONG, entryPriceUi: bad } }), HOLDER)), "FLASH_BAD_RESPONSE", JSON.stringify(bad));
  }
});

test("parseOwner: owner mismatch, bad keys, bad side, bad symbols and non-objects are FLASH_BAD_RESPONSE", () => {
  assert.equal(code(() => parseOwner(ownerBody(undefined, undefined, THIEF), HOLDER)), "FLASH_BAD_RESPONSE");
  assert.equal(code(() => parseOwner(null, HOLDER)), "FLASH_BAD_RESPONSE");
  assert.equal(code(() => parseOwner([], HOLDER)), "FLASH_BAD_RESPONSE");
  assert.equal(code(() => parseOwner(ownerBody({ "not base58!": SOL_LONG }), HOLDER)), "FLASH_BAD_RESPONSE");
  assert.equal(code(() => parseOwner(ownerBody({ [MKT]: { ...SOL_LONG, sideUi: "long" } }), HOLDER)), "FLASH_BAD_RESPONSE");
  assert.equal(code(() => parseOwner(ownerBody({ [MKT]: { ...SOL_LONG, sideUi: "Flat" } }), HOLDER)), "FLASH_BAD_RESPONSE");
  assert.equal(code(() => parseOwner(ownerBody({ [MKT]: { ...SOL_LONG, marketSymbol: "SOL<script>" } }), HOLDER)), "FLASH_BAD_RESPONSE");
  assert.equal(code(() => parseOwner(ownerBody({ [MKT]: { ...SOL_LONG, collateralSymbol: 5 } }), HOLDER)), "FLASH_BAD_RESPONSE");
  assert.equal(code(() => parseOwner(ownerBody({ [MKT]: "row" }), HOLDER)), "FLASH_BAD_RESPONSE");
  assert.equal(code(() => parseOwner({ ...ownerBody(), basketPubkey: "bad pubkey" }, HOLDER)), "FLASH_BAD_RESPONSE");
  assert.equal(parseOwner(ownerBody({ [MKT]: { ...SOL_LONG, sideUi: "Short" } }), HOLDER).positions[0].side, "short");
});

test("parseOwner: more than MAX_POSITIONS is an error, never a truncated list", () => {
  const many: Record<string, unknown> = {};
  for (let i = 0; i < MAX_POSITIONS + 1; i += 1) many[fakeMint("Mkt", i + 10)] = SOL_LONG;
  assert.equal(code(() => parseOwner(ownerBody(many), HOLDER)), "FLASH_BAD_RESPONSE");
  const atCap: Record<string, unknown> = {};
  for (let i = 0; i < MAX_POSITIONS; i += 1) atCap[fakeMint("Mkt", i + 10)] = SOL_LONG;
  assert.equal(parseOwner(ownerBody(atCap), HOLDER).positions.length, MAX_POSITIONS);
});

test("parseOwner: only one SOL/USDC position with no open order is supported; the rest are still shown, with a reason", () => {
  const two = parseOwner(ownerBody({ [MKT]: SOL_LONG, [MKT2]: { ...SOL_LONG, marketSymbol: "BTC", sizeAmountUi: "0.01" } }), HOLDER);
  assert.equal(two.positions.length, 2);
  const btc = two.positions.find((p) => p.symbol === "BTC")!;
  const sol = two.positions.find((p) => p.symbol === "SOL")!;
  assert.deepEqual([btc.supported, btc.unsupportedReason, btc.sizeSol], [false, "unsupported_market", null], "a BTC amount is never a SOL amount");
  assert.deepEqual([sol.supported, sol.unsupportedReason], [false, "multiple_positions"]);

  const orders = parseOwner(ownerBody({ [MKT]: SOL_LONG }, { [MKT2]: { side: "Long" } }), HOLDER);
  assert.equal(orders.hasOpenOrders, true);
  assert.deepEqual([orders.positions[0].supported, orders.positions[0].unsupportedReason], [false, "open_orders"]);

  const solColl = parseOwner(ownerBody({ [MKT]: { ...SOL_LONG, collateralSymbol: "SOL" } }), HOLDER);
  assert.deepEqual([solColl.positions[0].supported, solColl.positions[0].unsupportedReason], [false, "unsupported_market"]);

  const noSize = parseOwner(ownerBody({ [MKT]: { ...SOL_LONG, sizeAmountUi: "NaN" } }), HOLDER);
  assert.deepEqual([noSize.positions[0].supported, noSize.positions[0].unsupportedReason], [false, "missing_size"]);
  const zeroSize = parseOwner(ownerBody({ [MKT]: { ...SOL_LONG, sizeAmountUi: "0" } }), HOLDER);
  assert.deepEqual([zeroSize.positions[0].sizeSol, zeroSize.positions[0].supported, zeroSize.positions[0].unsupportedReason], [null, false, "missing_size"]);
});

test("parseMark: a finite positive priceUi number becomes a decimal string; anything else or a future stamp is null", () => {
  assert.deepEqual(parseMark(priceBody(NOW - 5_000, 143.21), NOW), { priceUsd: "143.21", observedAt: "2026-11-23T21:59:55Z" });
  for (const price of [NaN, Infinity, -1, 0, "143.21", null, 1e12, 1e-9]) {
    assert.deepEqual(parseMark(priceBody(NOW - 5_000, price), NOW), { priceUsd: null, observedAt: null }, String(price));
  }
  assert.deepEqual(parseMark(priceBody(NOW + 120_000), NOW), { priceUsd: null, observedAt: null }, "a stamp from the future");
  assert.deepEqual(parseMark({ priceUi: 143.21, timestampUs: 1.5 }, NOW), { priceUsd: null, observedAt: null });
  assert.deepEqual(parseMark({ priceUi: 143.21, timestampUs: "1764000000000000" }, NOW), { priceUsd: null, observedAt: null });
  assert.deepEqual(parseMark(null, NOW), { priceUsd: null, observedAt: null });
});

test("assemblePerps: the envelope is exact; sourceAt and slot are null because Flash documents no account time", () => {
  const r = assemblePerps(parseOwner(ownerBody(), HOLDER), parseMark(priceBody(), NOW), NOW);
  assert.deepEqual(Object.keys(r).sort(), ["environment", "hasOpenOrders", "kind", "mark", "mode", "observedAt", "positions", "schemaVersion", "slot", "sourceAt", "sourceUrl", "state", "venue"].sort());
  assert.equal(r.kind, "iris_perps");
  assert.equal(r.schemaVersion, 1);
  assert.equal(r.environment, "staging");
  assert.equal(r.mode, "live");
  assert.equal(r.venue, "flash");
  assert.equal(r.observedAt, "2026-11-23T22:00:00Z");
  assert.equal(r.sourceAt, null);
  assert.equal(r.slot, null);
  assert.equal(r.sourceUrl, PERPS_SOURCE_URL);
  assert.equal(PERPS_SOURCE_URL, "https://docs.flash.trade/flash-trade/flash-trade-protocol/build-on-flash/flash-trade-v2/reference/account-and-positions");
});

// ---------------------------------------------------------------- reader

function fakeFetch(respond: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    return respond(url, init);
  }) as typeof fetch;
  return { f, calls };
}
const jsonRes = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

test("flashReader: only the fixed flashapi.trade paths, GET, manual redirects, a timeout signal", async () => {
  const { f, calls } = fakeFetch((url) => jsonRes(url.endsWith("/prices/SOL") ? priceBody() : ownerBody()));
  const r = flashReader(f);
  await r.owner(HOLDER);
  await r.solPrice();
  assert.equal(FLASH_ORIGIN, "https://flashapi.trade");
  assert.deepEqual(calls.map((c) => c.url), [`https://flashapi.trade/owner/${HOLDER}`, "https://flashapi.trade/prices/SOL"]);
  for (const c of calls) {
    assert.equal(c.init.method ?? "GET", "GET");
    assert.equal(c.init.redirect, "manual");
    assert.ok(c.init.signal instanceof AbortSignal);
    assert.equal(c.init.body, undefined);
    assert.equal((c.init.headers as Record<string, string>)["user-agent"], "IrisPrivatePrototype/0.6 (+https://irisdata.tech; contact iris.xyz.sol@gmail.com)");
  }
  assert.equal(await codeAsync(r.owner("../prices/SOL")), "FLASH_BAD_REQUEST");
  assert.equal(await codeAsync(r.owner(`${HOLDER}?x=1`)), "FLASH_BAD_REQUEST");
  assert.equal(calls.length, 2, "an invalid owner is refused before any fetch");
});

test("flashReader: redirects, HTTP errors and network failures are FLASH_UNAVAILABLE; oversize and non-JSON are FLASH_BAD_RESPONSE", async () => {
  const cases: [() => Response | Promise<Response>, string][] = [
    [() => new Response(null, { status: 302, headers: { location: "https://evil.example/" } }), "FLASH_UNAVAILABLE"],
    [() => jsonRes({}, 404), "FLASH_UNAVAILABLE"],
    [() => jsonRes({}, 500), "FLASH_UNAVAILABLE"],
    [() => jsonRes({}, 429), "FLASH_UNAVAILABLE"],
    [() => Promise.reject(new TypeError("network")), "FLASH_UNAVAILABLE"],
    [() => Promise.reject(Object.assign(new Error("t"), { name: "TimeoutError" })), "FLASH_UNAVAILABLE"],
    [() => new Response("not json", { status: 200 }), "FLASH_BAD_RESPONSE"],
    [() => new Response("{}", { status: 200, headers: { "content-length": "999999999" } }), "FLASH_BAD_RESPONSE"],
    [
      () =>
        new Response(
          new ReadableStream({
            start(c) {
              for (let i = 0; i < 400; i += 1) c.enqueue(new Uint8Array(1024).fill(32));
              c.close();
            },
          }),
          { status: 200 },
        ),
      "FLASH_BAD_RESPONSE",
    ],
  ];
  for (const [respond, want] of cases) {
    const { f } = fakeFetch(respond);
    assert.equal(await codeAsync(flashReader(f).owner(HOLDER)), want);
  }
});

// ---------------------------------------------------------------- consent

test("perps consent is its own row: holdings consent does not grant it and it does not grant holdings", async () => {
  const store = mem();
  const a = await seedSession(store);
  const env = { PERPS_ENABLED: "true" };
  await setConsent(store, a.s, { granted: true }, NOW);
  assert.equal(await hasPerpsConsent(store, a.s), false, "holdings consent is not perps consent");
  assert.deepEqual(await setPerpsConsent(env, store, a.s, { granted: true }, NOW), { perpsConsent: true });
  assert.equal(await hasPerpsConsent(store, a.s), true);
  assert.notEqual(perpsConsentKey(SGT), consentKey(SGT));
  assert.deepEqual(await setPerpsConsent(env, store, a.s, { granted: false }, NOW), { perpsConsent: false });
  assert.equal(await hasPerpsConsent(store, a.s), false);
  assert.equal(await hasConsent(store, a.s), true, "withdrawing perps leaves holdings alone");
  await setConsent(store, a.s, { granted: false }, NOW);
  await setPerpsConsent(env, store, a.s, { granted: true }, NOW);
  assert.equal(await hasConsent(store, a.s), false, "and perps never turns holdings on");
});

test("perps consent: bound to wallet and current session; grants refused while disabled; withdrawal always works and is never limited", async () => {
  const store = mem();
  const a = await seedSession(store);
  assert.equal(await codeAsync(setPerpsConsent({}, store, a.s, { granted: true }, NOW)), "PERPS_DISABLED");
  assert.equal(store.m.has(perpsConsentKey(SGT)), false);
  const on = { PERPS_ENABLED: "true" };
  for (const bad of [{}, { granted: "yes" }, null, [true]]) assert.equal(await codeAsync(setPerpsConsent(on, store, a.s, bad, NOW)), "BAD_REQUEST");
  await setPerpsConsent(on, store, a.s, { granted: true }, NOW);
  assert.equal(await hasPerpsConsent(store, { ...a.s, wallet: THIEF }), false, "another wallet on the same row is refused");
  // Withdrawal still works with the feature off.
  assert.deepEqual(await setPerpsConsent({}, store, a.s, { granted: false }, NOW), { perpsConsent: false });
  for (let i = 0; i < 25; i += 1) await setPerpsConsent(on, store, a.s, { granted: i % 2 === 0 }, NOW).catch(() => {});
  assert.deepEqual(await setPerpsConsent(on, store, a.s, { granted: false }, NOW), { perpsConsent: false });
  assert.equal(await hasPerpsConsent(store, a.s), false);
});

test("perps consent race: a grant from a session retired while it was in flight writes nothing", async () => {
  const store = mem();
  const a = await seedSession(store, HOLDER, SGT, "a");
  const b = await prepareSession(HOLDER, SGT, "b");
  store.hook = (op) => {
    if (op === "putIfEquals") {
      store.hook = undefined;
      landSignIn(store, b);
    }
  };
  assert.equal(await codeAsync(setPerpsConsent({ PERPS_ENABLED: "true" }, store, a.s, { granted: true }, NOW)), "UNAUTHORIZED");
  assert.equal(store.m.has(perpsConsentKey(SGT)), false);
  assert.equal(await hasPerpsConsent(store, b.s), false, "the newer sign-in is not switched on");
});

test("perps consent ends at sign-out and at a fresh sign-in; the sweep removes dead rows", async () => {
  const env = { SIWS_SECRET: "test-secret-0123456789abcdef0123456789abcdef", PERPS_ENABLED: "true" };
  const store = mem();
  const w = await wallet();
  const lookup: SgtLookup = { sgtMints: async () => [{ mint: SGT, memberNumber: "7" }], primarySkr: async () => null };
  const now = Date.now();
  const first = await signIn(env, store, lookup, ORIGIN, await w.sign(await issueSiws(env, ORIGIN, now)), now);
  const s1 = (await sessionFor(store, `Bearer ${first.token}`))!;
  await setPerpsConsent(env, store, s1, { granted: true });
  assert.equal(await hasPerpsConsent(store, s1), true);
  const second = await signIn(env, store, lookup, ORIGIN, await w.sign(await issueSiws(env, ORIGIN, now + 1000)), now + 1000);
  assert.equal(store.m.has(perpsConsentKey(SGT)), false, "a fresh sign-in asks again");
  const s2 = (await sessionFor(store, `Bearer ${second.token}`))!;
  await setPerpsConsent(env, store, s2, { granted: true });
  // A stale bearer signing out cannot withdraw the current session's grant...
  assert.equal(await signOut(store, `Bearer ${first.token}`), false);
  assert.equal(await hasPerpsConsent(store, s2), true);
  // ...the current one does.
  assert.equal(await signOut(store, `Bearer ${second.token}`), true);
  assert.equal(store.m.has(perpsConsentKey(SGT)), false, "signing out withdraws perps consent");

  const s = mem();
  const a = await seedSession(s);
  await setPerpsConsent(env, s, a.s, { granted: true }, NOW);
  s.m.set(`session:${a.id}`, JSON.stringify({ ...a.row, expiresAt: new Date(NOW - 1000).toISOString() }));
  await sweep(s, NOW);
  await sweep(s, NOW + 61_000);
  assert.equal(s.m.has(perpsConsentKey(SGT)), false, "no wallet-linked perps row outlives its session");
});

// ---------------------------------------------------------------- perpsFor

function sources(opts: { owner?: () => unknown; price?: () => unknown } = {}) {
  const calls: string[] = [];
  const src: PerpsSources = {
    async owner(w) {
      calls.push(`owner:${w}`);
      return (opts.owner ?? (() => ownerBody()))();
    },
    async solPrice() {
      calls.push("price");
      return (opts.price ?? (() => priceBody()))();
    },
  };
  return { src, calls };
}
const ON = { PERPS_ENABLED: "true" };

test("perpsEnabled: only the exact string 'true' turns it on", () => {
  for (const v of [undefined, "", "TRUE", "True", "1", "yes", " true", "true "]) assert.equal(perpsEnabled({ PERPS_ENABLED: v }), false, String(v));
  assert.equal(perpsEnabled({ PERPS_ENABLED: "true" }), true);
});

test("perpsFor: disabled, then no consent, both refused before any read and without writing", async () => {
  const store = mem();
  const a = await seedSession(store);
  const { src, calls } = sources();
  const before = [...store.m.entries()];
  assert.equal(await codeAsync(perpsFor({}, store, a.s, src, NOW)), "PERPS_DISABLED");
  assert.equal(await codeAsync(perpsFor(ON, store, a.s, src, NOW)), "PERPS_CONSENT_REQUIRED");
  assert.deepEqual([...store.m.entries()], before);
  assert.equal(calls.length, 0);
});

test("perpsFor: per-device 2/min and desk-wide 6/min, counted before the read", async () => {
  const store = mem();
  const { src, calls } = sources();
  const a = await seedSession(store);
  await setPerpsConsent(ON, store, a.s, { granted: true }, NOW);
  await perpsFor(ON, store, a.s, src, NOW);
  await perpsFor(ON, store, a.s, src, NOW);
  assert.equal(await codeAsync(perpsFor(ON, store, a.s, src, NOW)), "RATE_LIMITED");
  assert.equal(calls.filter((c) => c.startsWith("owner")).length, 2);

  const g = mem();
  const g2 = sources();
  let ok = 0;
  let limited = 0;
  for (let i = 0; i < 8; i += 1) {
    const mint = fakeMint("Sgt", i);
    const p = await seedSession(g, HOLDER, mint, `g${i}`);
    await setPerpsConsent(ON, g, p.s, { granted: true }, NOW);
    const r = await codeAsync(perpsFor(ON, g, p.s, g2.src, NOW));
    if (r === "no-throw") ok += 1;
    else if (r === "RATE_LIMITED") limited += 1;
  }
  assert.deepEqual([ok, limited], [6, 2]);
  assert.equal(g2.calls.filter((c) => c.startsWith("owner")).length, 6);
});

test("perpsFor: an upstream failure is an error, never 'no positions'; a mark failure keeps positions with a null mark", async () => {
  const store = mem();
  const a = await seedSession(store);
  await setPerpsConsent(ON, store, a.s, { granted: true }, NOW);
  const down = sources({
    owner: () => {
      throw new Error("boom");
    },
  });
  assert.equal(await codeAsync(perpsFor(ON, store, a.s, down.src, NOW)), "FLASH_UNAVAILABLE");
  const bad = sources({ owner: () => ({ nope: true }) });
  assert.equal(await codeAsync(perpsFor(ON, store, a.s, bad.src, NOW + 60_000)), "FLASH_BAD_RESPONSE");
  const noMark = sources({
    price: () => {
      throw new SeekerError(503, "FLASH_UNAVAILABLE");
    },
  });
  const r = await perpsFor(ON, store, a.s, noMark.src, NOW + 120_000);
  assert.equal(r.state, "positions");
  assert.deepEqual(r.mark, { priceUsd: null, observedAt: null });
  // Not indexed and empty make no price call: the mark only serves a position.
  const ni = sources({ owner: () => ({ owner: HOLDER, basketPubkey: null, basketData: null }) });
  const r2 = await perpsFor(ON, store, a.s, ni.src, NOW + 180_000);
  assert.equal(r2.state, "not_indexed");
  assert.deepEqual(ni.calls, [`owner:${HOLDER}`]);
});

test("perpsFor race: consent withdrawn while the read runs drops the result", async () => {
  const store = mem();
  const a = await seedSession(store);
  await setPerpsConsent(ON, store, a.s, { granted: true }, NOW);
  const { src } = sources({
    owner: () => {
      store.m.delete(perpsConsentKey(SGT));
      return ownerBody();
    },
  });
  assert.equal(await codeAsync(perpsFor(ON, store, a.s, src, NOW)), "PERPS_CONSENT_REQUIRED");
});

test("perpsFor race: a sign-in that lands while the read runs drops the result", async () => {
  const store = mem();
  const a = await seedSession(store, HOLDER, SGT, "a");
  const b = await prepareSession(HOLDER, SGT, "b");
  await setPerpsConsent(ON, store, a.s, { granted: true }, NOW);
  const { src } = sources({
    price: () => {
      landSignIn(store, b);
      return priceBody();
    },
  });
  assert.equal(await codeAsync(perpsFor(ON, store, a.s, src, NOW)), "PERPS_CONSENT_REQUIRED");
});

// ---------------------------------------------------------------- HTTP
//
// The /v1/perp route no longer reaches Flash: since schema v2 it serves only
// the Phoenix service, through an explicitly injected source, with
// venue-bound consent. The four Flash-era route tests that stood here were
// adapted to that contract, keeping every privacy, auth, budget and race
// assertion:
//   off by default, no read/no write      -> perps-phoenix-route.test.ts
//                                            ("HTTP: /v1/perp is off by default ...")
//                                            and perps-phoenix-consent.test.ts
//                                            ("HTTP: consent is Seeker only ...")
//   Seeker only, testers refused          -> perps-phoenix-route.test.ts ("HTTP: Seeker only ...")
//   opt in -> session wallet only -> /v1/me -> opt out, no wallet/amount
//   in logs/store/report                  -> perps-phoenix-route.test.ts ("HTTP: opt in ...")
//                                            and perps-phoenix-consent.test.ts ("HTTP: /v1/me ...")
//   replayed bearer after sign-out        -> both files (sign-out tails)
// The Flash parser, reader and consent functions above stay as historical
// module tests; nothing routes to them.
