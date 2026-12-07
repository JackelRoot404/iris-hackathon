// SOL 7-day history from CoinGecko: config, fixed-origin reader, parser,
// shared cache and the global outbound budget. Fixtures and fakes only;
// nothing here calls CoinGecko.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  coingeckoConfig,
  coingeckoReader,
  HISTORY_CACHE_KEY,
  HISTORY_CACHE_MS,
  HISTORY_MIN_GAP_MS,
  historyFor,
  parseHistory,
  type HistoryReport,
  type HistorySource,
} from "../src/history.ts";
import { SeekerError } from "../src/seeker.ts";
import { sha256Hex } from "../src/auth.ts";
import worker from "../src/worker.ts";
import { assembleBoard } from "../src/board.ts";
import { mem, NOW, ORIGIN, seedSession, type MemStore } from "./support.ts";

const H = 3600_000;
const DAY = 24 * H;
const MID = Date.parse("2026-11-23T00:00:00Z");
/** Eight UTC midnights plus "now", the way a daily market_chart answers. */
function chart(nowMs = NOW, prices = [130, 132.5, 131, 128.25, 135, 140, 138.5, 141.2, 142.05]) {
  const mid = Math.floor(nowMs / DAY) * DAY;
  const pts: [number, number][] = [];
  for (let i = 7; i >= 0; i -= 1) pts.push([mid - i * DAY, prices[7 - i]]);
  pts.push([nowMs, prices[8]]);
  return { prices: pts, market_caps: pts.map(([t]) => [t, 7e10]), total_volumes: pts.map(([t]) => [t, 3e9]) };
}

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

// ---------------------------------------------------------------- config

test("coingeckoConfig: keyless by default, demo or pro key from server env, never both, never a custom URL", () => {
  const path = "/api/v3/coins/solana/market_chart?vs_currency=usd&days=7&interval=daily";
  assert.deepEqual(coingeckoConfig({}), { url: `https://api.coingecko.com${path}`, headers: {}, tier: "keyless" });
  assert.deepEqual(coingeckoConfig({ COINGECKO_DEMO_API_KEY: "CG-demoKey1234567890" }), {
    url: `https://api.coingecko.com${path}`,
    headers: { "x-cg-demo-api-key": "CG-demoKey1234567890" },
    tier: "demo",
  });
  assert.deepEqual(coingeckoConfig({ COINGECKO_PRO_API_KEY: "CG-proKey1234567890" }), {
    url: `https://pro-api.coingecko.com${path}`,
    headers: { "x-cg-pro-api-key": "CG-proKey1234567890" },
    tier: "pro",
  });
  assert.equal(code(() => coingeckoConfig({ COINGECKO_DEMO_API_KEY: "CG-demoKey1234567890", COINGECKO_PRO_API_KEY: "CG-proKey1234567890" })), "HISTORY_MISCONFIGURED");
  for (const bad of ["short", "has space 1234567890", "x".repeat(200), "key\nwith-newline-12345"]) {
    assert.equal(code(() => coingeckoConfig({ COINGECKO_DEMO_API_KEY: bad })), "HISTORY_MISCONFIGURED", bad);
  }
  // An empty value is "unset", not a key.
  assert.equal(coingeckoConfig({ COINGECKO_DEMO_API_KEY: "", COINGECKO_PRO_API_KEY: "" }).tier, "keyless");
  // Nothing else in env can move the host.
  assert.equal(coingeckoConfig({ COINGECKO_URL: "https://evil.example" } as any).url.startsWith("https://api.coingecko.com/"), true);
});

// ---------------------------------------------------------------- reader

function fakeFetch(respond: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push({ url: String(input), init });
    return respond(String(input), init);
  }) as typeof fetch;
  return { f, calls };
}

test("coingeckoReader: GET the fixed URL with the key header only, manual redirects, a timeout", async () => {
  const { f, calls } = fakeFetch(() => new Response(JSON.stringify(chart()), { status: 200 }));
  const cfg = coingeckoConfig({ COINGECKO_DEMO_API_KEY: "CG-demoKey1234567890" });
  await coingeckoReader(cfg, f).marketChart();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, cfg.url);
  assert.equal(calls[0].init.method ?? "GET", "GET");
  assert.equal(calls[0].init.redirect, "manual");
  assert.ok(calls[0].init.signal instanceof AbortSignal);
  assert.equal((calls[0].init.headers as Record<string, string>)["x-cg-demo-api-key"], "CG-demoKey1234567890");
  // CoinGecko's keyless API 403s a request without a descriptive User-Agent.
  assert.equal((calls[0].init.headers as Record<string, string>)["user-agent"], "IrisPrivatePrototype/0.6 (+https://irisdata.tech; contact iris.xyz.sol@gmail.com)");
});

test("coingeckoReader: redirects, HTTP errors and network failures are HISTORY_UNAVAILABLE; oversize and non-JSON are HISTORY_BAD_RESPONSE", async () => {
  const cases: [() => Response | Promise<Response>, string][] = [
    [() => new Response(null, { status: 301, headers: { location: "https://evil.example" } }), "HISTORY_UNAVAILABLE"],
    [() => new Response("{}", { status: 429 }), "HISTORY_UNAVAILABLE"],
    [() => new Response("{}", { status: 500 }), "HISTORY_UNAVAILABLE"],
    [() => Promise.reject(new TypeError("net")), "HISTORY_UNAVAILABLE"],
    [() => new Response("<html>", { status: 200 }), "HISTORY_BAD_RESPONSE"],
    [() => new Response("{}", { status: 200, headers: { "content-length": "99999999" } }), "HISTORY_BAD_RESPONSE"],
    [
      () =>
        new Response(
          new ReadableStream({
            start(c) {
              for (let i = 0; i < 200; i += 1) c.enqueue(new Uint8Array(1024).fill(32));
              c.close();
            },
          }),
          { status: 200 },
        ),
      "HISTORY_BAD_RESPONSE",
    ],
  ];
  for (const [respond, want] of cases) {
    const { f } = fakeFetch(respond);
    assert.equal(await codeAsync(coingeckoReader(coingeckoConfig({}), f).marketChart()), want);
  }
});

// ---------------------------------------------------------------- parser

test("parseHistory: completed daily rows only, decimal-string prices, percent change, chronological; asOf is the last endAt", () => {
  const r = parseHistory(chart(), NOW);
  assert.equal(r.days.length, 7, "the 22:00 current-time tick is not a completed day");
  assert.deepEqual(r.days[0], { startAt: "2026-11-16T00:00:00Z", endAt: "2026-11-17T00:00:00Z", startPriceUsd: "130", endPriceUsd: "132.5", changePct: 1.9231 });
  assert.deepEqual(r.days[6], { startAt: "2026-11-22T00:00:00Z", endAt: "2026-11-23T00:00:00Z", startPriceUsd: "138.5", endPriceUsd: "141.2", changePct: 1.9495 });
  assert.equal(r.asOf, r.days[6].endAt, "asOf is the end of the final interval, not the fetch time");
  for (let i = 1; i < r.days.length; i += 1) assert.equal(r.days[i].startAt, r.days[i - 1].endAt);
  for (const d of r.days) {
    const hrs = (Date.parse(d.endAt) - Date.parse(d.startAt)) / H;
    assert.ok(hrs >= 18 && hrs <= 30, `${hrs}h`);
  }
});

test("parseHistory: the terminal current-time tick is dropped however short or long its interval is", () => {
  // Includes a tick 30s after midnight: close enough to look like a daily
  // point, but it closes no day and must not fail the 18h minimum.
  for (const at of [MID + 30_000, MID + 3 * H, MID + 17 * H, MID + 23 * H + 30 * 60_000]) {
    const r = parseHistory(chart(at), at);
    assert.equal(r.days.length, 7);
    assert.equal(r.days[6].endAt, "2026-11-23T00:00:00Z");
    assert.equal(r.asOf, "2026-11-23T00:00:00Z");
  }
  // Without a tick (only midnights) every interval is kept.
  const c = chart();
  const r = parseHistory({ ...c, prices: c.prices.slice(0, 8) }, NOW);
  assert.equal(r.days.length, 7);
  // Nine midnights, no tick: eight completed days, still within the bound.
  const nine = { prices: [[MID - 8 * DAY, 129], ...c.prices.slice(0, 8)] };
  assert.equal(parseHistory(nine, NOW).days.length, 8);
});

test("parseHistory: malformed, out-of-order, gapped, future, non-positive or oversized input is refused", () => {
  const base = chart();
  const withPts = (pts: unknown) => ({ ...base, prices: pts });
  const bad: [string, unknown][] = [
    ["not an object", null],
    ["no prices", { market_caps: [] }],
    ["prices not a list", withPts({})],
    ["one point", withPts([base.prices[0]])],
    ["ten points", withPts([[base.prices[0][0] - DAY, 129], ...base.prices])],
    ["out of order", withPts([base.prices[1], base.prices[0], ...base.prices.slice(2)])],
    ["duplicate time", withPts([base.prices[0], base.prices[0], ...base.prices.slice(2)])],
    ["a 40h gap inside", withPts([[base.prices[0][0] - 16 * H, 129], ...base.prices.slice(1)])],
    ["a 6h gap inside", withPts([base.prices[0], [base.prices[0][0] + 6 * H, 130], ...base.prices.slice(2)])],
    ["zero price", withPts(base.prices.map(([t, p], i) => [t, i === 3 ? 0 : p]))],
    ["negative price", withPts(base.prices.map(([t, p], i) => [t, i === 3 ? -1 : p]))],
    ["NaN price", withPts(base.prices.map(([t, p], i) => [t, i === 3 ? "NaN" : p]))],
    ["string price", withPts(base.prices.map(([t, p], i) => [t, i === 3 ? "131" : p]))],
    ["absurd price", withPts(base.prices.map(([t, p], i) => [t, i === 3 ? 1e12 : p]))],
    ["fractional time", withPts(base.prices.map(([t, p], i) => [i === 3 ? t + 0.5 : t, p]))],
    ["row not a pair", withPts(base.prices.map((x, i) => (i === 3 ? [x[0]] : x)))],
  ];
  for (const [name, body] of bad) assert.equal(code(() => parseHistory(body, NOW)), "HISTORY_BAD_RESPONSE", name);
  // A point more than 60s in the future is refused; 60s of clock skew is not.
  assert.equal(code(() => parseHistory(chart(NOW + 61_000), NOW)), "HISTORY_BAD_RESPONSE");
  assert.equal(parseHistory(chart(NOW + 59_000), NOW).days.length, 7);
  // Data more than 48h old is stale, not live.
  assert.equal(code(() => parseHistory(chart(NOW - 3 * DAY), NOW)), "HISTORY_STALE");
});

// ---------------------------------------------------------------- historyFor

function source(respond: () => unknown | Promise<unknown> = () => chart()) {
  let n = 0;
  const src: HistorySource = {
    async marketChart() {
      n += 1;
      return respond();
    },
  };
  return { src, count: () => n };
}

test("historyFor: one fetch serves everyone for an hour; then it is fetched again", async () => {
  const store = mem();
  const { src, count } = source();
  const r = await historyFor(store, src, NOW);
  assert.equal(r.kind, "iris_history");
  assert.equal(r.schemaVersion, 1);
  assert.equal(r.asset, "SOL");
  assert.equal(r.provider, "coingecko");
  assert.equal(r.mode, "live");
  assert.equal(r.attribution, "Data provided by CoinGecko");
  assert.equal(r.sourceUrl, "https://www.coingecko.com/en/api");
  assert.equal(r.observedAt, "2026-11-23T22:00:00Z");
  assert.equal(r.cacheExpiresAt, "2026-11-23T23:00:00Z");
  assert.deepEqual(Object.keys(r).sort(), ["asOf", "asset", "attribution", "cacheExpiresAt", "days", "kind", "mode", "observedAt", "provider", "schemaVersion", "sourceUrl"].sort());
  assert.deepEqual(await historyFor(store, src, NOW + 10 * 60_000), r, "cached");
  assert.deepEqual(await historyFor(store, src, NOW + HISTORY_CACHE_MS - 1), r, "still cached");
  assert.equal(count(), 1);
  const later = await historyFor(store, source(() => chart(NOW + HISTORY_CACHE_MS)).src, NOW + HISTORY_CACHE_MS);
  assert.equal(later.observedAt, "2026-11-23T23:00:00Z");
  assert.equal(HISTORY_CACHE_MS, H);
});

test("historyFor: the raw provider body is never stored, only the derived rows", async () => {
  const store = mem();
  await historyFor(store, source().src, NOW);
  const rows = [...store.m.entries()];
  assert.ok(store.m.has(HISTORY_CACHE_KEY));
  for (const [, v] of rows) {
    assert.equal(v.includes("market_caps"), false);
    assert.equal(v.includes("total_volumes"), false);
    assert.equal(v.includes("70000000000"), false);
  }
});

test("historyFor: at most one outbound call a minute desk-wide, failures included; no stale data served as live", async () => {
  const store = mem();
  const down = source(() => {
    throw new Error("down");
  });
  assert.equal(await codeAsync(historyFor(store, down.src, NOW)), "HISTORY_UNAVAILABLE");
  assert.equal(await codeAsync(historyFor(store, down.src, NOW + 1000)), "RATE_LIMITED");
  assert.equal(await codeAsync(historyFor(store, source().src, NOW + HISTORY_MIN_GAP_MS - 1)), "RATE_LIMITED", "a healthy source still waits out the gap");
  assert.equal(down.count(), 1, "no retry storm");
  const ok = source(() => chart(NOW + HISTORY_MIN_GAP_MS));
  await historyFor(store, ok.src, NOW + HISTORY_MIN_GAP_MS);
  assert.equal(ok.count(), 1);
  // A malformed answer also counts against the budget.
  const s2 = mem();
  const junk = source(() => ({ prices: "nope" }));
  assert.equal(await codeAsync(historyFor(s2, junk.src, NOW)), "HISTORY_BAD_RESPONSE");
  assert.equal(await codeAsync(historyFor(s2, junk.src, NOW + 5000)), "RATE_LIMITED");
  assert.equal(junk.count(), 1);
  // Expired cache + spent budget is an error, not the old rows relabelled.
  const s3 = mem();
  await historyFor(s3, source().src, NOW);
  s3.m.set("history:sol:outbound", `${NOW + HISTORY_CACHE_MS - 1000}:x`);
  assert.equal(await codeAsync(historyFor(s3, source().src, NOW + HISTORY_CACHE_MS)), "RATE_LIMITED");
});

test("historyFor: concurrent misses reserve once; only one goes out", async () => {
  const store = mem();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const { src, count } = source(async () => {
    await gate;
    return chart();
  });
  const a = historyFor(store, src, NOW);
  const b = historyFor(store, src, NOW);
  const bCode = await codeAsync(b);
  release();
  await a;
  assert.equal(bCode, "RATE_LIMITED");
  assert.equal(count(), 1);
});

test("historyFor: a corrupt cache row is ignored, never served", async () => {
  const store = mem();
  store.m.set(HISTORY_CACHE_KEY, "{not json");
  const { src, count } = source();
  const r = await historyFor(store, src, NOW);
  assert.equal(r.days.length, 7);
  assert.equal(count(), 1);
  store.m.set(HISTORY_CACHE_KEY, JSON.stringify({ ...r, kind: "something_else" }));
  assert.equal(await codeAsync(historyFor(store, src, NOW + 1000)), "RATE_LIMITED", "not served; and the budget still holds");
});

// ---------------------------------------------------------------- HTTP

function env(store: MemStore, src: HistorySource | undefined, extra: Record<string, unknown> = {}) {
  store.m.set("board:v2", JSON.stringify(assembleBoard({} as any, NOW, [])));
  return { BOARD: store, HISTORY_SOURCE: src, SIWS_SECRET: "test-secret-0123456789abcdef0123456789abcdef", ...extra } as any;
}
const call = (e: any, path: string, init: RequestInit = {}) => worker.fetch(new Request(`${ORIGIN}${path}`, init), e, {} as any);

test("HTTP: /v1/history needs a tester or Seeker bearer, is GET-only, and reads no wallet", async () => {
  const store = mem();
  const { src, count } = source(() => chart(Date.now()));
  const tok = "iris_test_tok_abcdefghijklmnopqrstuvwxyz012345";
  const walletReads: string[] = [];
  const spy = { chain: { balances: async () => void walletReads.push("b"), mints: async () => void walletReads.push("m") }, prices: { pools: async () => void walletReads.push("p") } };
  const e = env(store, src, { TESTER_TOKEN_HASHES: await sha256Hex(tok), HOLDINGS_SOURCES: spy, PERPS_ENABLED: "true", PERPS_PHOENIX: { fetchImpl: (async () => (walletReads.push("phoenix"), new Response("{}"))) as typeof fetch, solSymbol: "SOL-PERP", wireProfile: "openapi-v1" } });
  assert.equal((await call(e, "/v1/history")).status, 401);
  assert.equal(count(), 0);
  const t = await call(e, "/v1/history", { headers: { authorization: `Bearer ${tok}` } });
  assert.equal(t.status, 200, await t.clone().text());
  const body = (await t.json()) as HistoryReport;
  assert.equal(body.kind, "iris_history");
  assert.equal(t.headers.get("cache-control"), "no-store");
  const a = await seedSession(store);
  const s = await call(e, "/v1/history", { headers: a.auth });
  assert.equal(s.status, 200);
  assert.equal(count(), 1, "the Seeker read came from the shared cache");
  assert.equal((await call(e, "/v1/history", { method: "POST", headers: a.auth })).status, 405);
  assert.deepEqual(walletReads, []);
});

test("HTTP: both CoinGecko keys set is refused before any fetch", async () => {
  const store = mem();
  const tok = "iris_test_tok_abcdefghijklmnopqrstuvwxyz012345";
  const e = env(store, undefined, { TESTER_TOKEN_HASHES: await sha256Hex(tok), COINGECKO_DEMO_API_KEY: "CG-demoKey1234567890", COINGECKO_PRO_API_KEY: "CG-proKey1234567890" });
  const orig = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = (async () => {
    fetched += 1;
    return new Response("{}");
  }) as typeof fetch;
  try {
    const r = await call(e, "/v1/history", { headers: { authorization: `Bearer ${tok}` } });
    assert.equal(r.status, 503);
    assert.equal(((await r.json()) as any).error, "HISTORY_MISCONFIGURED");
  } finally {
    globalThis.fetch = orig;
  }
  assert.equal(fetched, 0);
});
