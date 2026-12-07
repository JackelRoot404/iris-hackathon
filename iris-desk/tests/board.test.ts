import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { assembleBoard, type RawFeeds } from "../src/board.ts";
import { authorize, sha256Hex } from "../src/auth.ts";
import worker, { collect } from "../src/worker.ts";

const fx = (name: string): string => readFileSync(`${import.meta.dirname}/fixtures/${name}`, "utf8");
const NOW = "2026-11-23T00:10:00Z";
const NOW_MS = Date.parse(NOW);

function fullFeeds(): RawFeeds {
  return {
    dexscreener: { ok: true, body: fx("dexscreener.json"), at: NOW },
    polymarket: { ok: true, body: JSON.stringify([JSON.parse(fx("polymarket_fed.json")), JSON.parse(fx("polymarket_crypto.json"))]), at: NOW },
    treasury: { ok: true, body: fx("treasury.csv"), at: NOW },
    nyfed: { ok: true, body: JSON.stringify({ EFFR: JSON.parse(fx("nyfed_effr.json")), SOFR: JSON.parse(fx("nyfed_sofr.json")) }), at: NOW },
    ecb: { ok: true, body: fx("ecb.csv"), at: NOW },
    bls: { ok: true, body: fx("bls_api.json"), at: NOW },
    blsCalendar: { ok: true, body: fx("bls.ics"), at: NOW },
    fomc: { ok: true, body: fx("fomc.html"), at: NOW },
    sec: {
      ok: true,
      body: JSON.stringify({ COIN: fx("sec_coin.atom"), MSTR: fx("sec_mstr.atom"), HOOD: fx("sec_hood.atom"), CRCL: fx("sec_crcl.atom") }),
      at: NOW,
    },
  };
}

test("full board covers every desk group with attribution", () => {
  const b = assembleBoard(fullFeeds(), NOW_MS, []);
  assert.equal(b.schemaVersion, 2);
  assert.equal(b.kind, "iris_board");
  assert.equal(b.environment, "staging");
  const groups = new Set(b.instruments.map((i) => i.group));
  for (const g of ["crypto", "rates", "fx", "macro", "odds"]) assert.ok(groups.has(g as any), `group ${g}`);
  assert.ok(b.instruments.length >= 30, `got ${b.instruments.length}`);
  assert.ok(b.calendar.some((e) => e.kind === "fomc") && b.calendar.some((e) => e.kind === "macro"));
  assert.ok(b.filings.length >= 4);
  assert.ok(b.sources.every((s) => s.ok));
  assert.ok(b.attribution.some((a) => /New York Fed/.test(a)));
  assert.ok(b.attribution.some((a) => /ECB statistics/.test(a)));
  assert.equal(new Set(b.instruments.map((i) => i.id)).size, b.instruments.length);
});

test("a failed source is reported and its data omitted, never zero-filled", () => {
  const feeds = fullFeeds();
  feeds.treasury = { ok: false, error: "UPSTREAM_HTTP 503", at: NOW };
  feeds.dexscreener = { ok: true, body: "<html>rate limited</html>", at: NOW };
  const b = assembleBoard(feeds, NOW_MS, []);
  assert.ok(!b.instruments.some((i) => i.source === "treasury"));
  assert.ok(!b.instruments.some((i) => i.group === "crypto"));
  const t = b.sources.find((s) => s.source === "treasury")!;
  assert.equal(t.ok, false);
  assert.match(t.error ?? "", /503/);
  const d = b.sources.find((s) => s.source === "dexscreener")!;
  assert.equal(d.ok, false);
  assert.ok(b.instruments.some((i) => i.group === "fx"), "other groups survive");
});

test("events that already happened carry forward as move context", () => {
  const cpi = { id: "bls:CPI:x", kind: "macro" as const, title: "CPI", at: "2026-11-22T23:40:00Z", source: "bls" as const, sourceUrl: "https://www.bls.gov/cpi/" };
  const feeds = fullFeeds();
  const dex = JSON.parse(fx("dexscreener.json"));
  for (const p of dex) if (p.baseToken.symbol === "PUMP") p.priceChange.h1 = 9;
  feeds.dexscreener = { ok: true, body: JSON.stringify(dex), at: NOW };
  const b = assembleBoard(feeds, NOW_MS, [cpi]);
  const card = b.moves.find((m) => m.symbol === "PUMP")!;
  assert.ok(card, "PUMP move card");
  assert.ok(card.context.some((c) => /CPI was released 30 min before/.test(c.text)));
});

test("auth: only listed token hashes pass, compared in constant shape", async () => {
  const token = "iris_test_tok_abcdefghijklmnopqrstuvwxyz012345";
  const hash = await sha256Hex(token);
  assert.equal(await authorize(`Bearer ${token}`, hash + ",deadbeef"), true);
  assert.equal(await authorize(`Bearer ${token}x`, hash), false);
  assert.equal(await authorize(null, hash), false);
  assert.equal(await authorize(`Bearer ${token}`, ""), false);
  assert.equal(await authorize(`Basic ${token}`, hash), false);
});

function kv(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return {
    get: async (k: string) => m.get(k) ?? null,
    put: async (k: string, v: string) => void m.set(k, v),
    putIfAbsent: async (k: string, v: string) => {
      if (!m.has(k)) m.set(k, v);
      return m.get(k)!;
    },
    increment: async (k: string) => {
      const n = Number(m.get(k) ?? "0") + 1;
      m.set(k, String(n));
      return n;
    },
    list: async (prefix: string, limit: number) => [...m.keys()].filter((k) => k.startsWith(prefix)).sort().slice(0, limit).map((k) => ({ key: k, value: m.get(k)! })),
    delete: async (keys: string[]) => void keys.forEach((k) => m.delete(k)),
    _m: m,
  } as any;
}

test("worker: /v1/board needs a tester token; health leaks no data", async () => {
  const token = "iris_test_tok_abcdefghijklmnopqrstuvwxyz012345";
  const env = { BOARD: kv({ "board:v2": JSON.stringify(assembleBoard(fullFeeds(), NOW_MS, [])) }), TESTER_TOKEN_HASHES: await sha256Hex(token) };
  const call = (path: string, auth?: string) =>
    worker.fetch(new Request(`https://desk.example${path}`, { headers: auth ? { authorization: auth } : {} }), env as any, {} as any);
  assert.equal((await call("/v1/board")).status, 401);
  assert.equal((await call("/v1/board", "Bearer nope")).status, 401);
  const ok = await call("/v1/board", `Bearer ${token}`);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("cache-control"), "no-store");
  const board = await ok.json();
  assert.equal((board as any).kind, "iris_board");
  const health = await call("/v1/health");
  assert.equal(health.status, 200);
  const h = (await health.json()) as any;
  assert.ok(Array.isArray(h.sources));
  assert.equal(h.instruments, undefined);
  assert.equal((await call("/")).status, 404);
  assert.equal((await worker.fetch(new Request("https://desk.example/v1/board", { method: "POST" }), env as any, {} as any)).status, 405);
});

test("worker: no board yet is a 503, not an empty board", async () => {
  const token = "iris_test_tok_abcdefghijklmnopqrstuvwxyz012345";
  const env = { BOARD: kv(), TESTER_TOKEN_HASHES: await sha256Hex(token) };
  const r = await worker.fetch(new Request("https://desk.example/v1/board", { headers: { authorization: `Bearer ${token}` } }), env as any, {} as any);
  assert.equal(r.status, 503);
});

test("collect uses fetch options the Workers runtime accepts and refuses redirects", async () => {
  const seen: RequestInit[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    seen.push(init);
    // Workers throws on redirect:"error"; emulate that so Node tests catch it.
    if (init.redirect !== "follow" && init.redirect !== "manual") throw new TypeError("Invalid redirect value");
    return new Response(null, { status: 302, headers: { location: "https://elsewhere.example/" } });
  }) as typeof fetch;
  try {
    const env = { BOARD: kv() };
    const board = await collect(env as any, NOW_MS);
    assert.ok(seen.length >= 2);
    assert.ok(seen.every((i) => i.redirect === "manual"));
    assert.equal(board.instruments.length, 0, "a redirect is a failure, never followed");
    assert.ok(board.sources.every((s) => !s.ok && /UPSTREAM_REDIRECT 302/.test(s.error ?? "")));
  } finally {
    globalThis.fetch = real;
  }
});

test("a failed refresh keeps the last good data but reports the source as down", async () => {
  const env = { BOARD: kv() };
  const real = globalThis.fetch;
  const body = fx("dexscreener.json");
  let fail = false;
  globalThis.fetch = (async (url: string) => {
    if (fail) return new Response("busy", { status: 503 });
    if (String(url).includes("dexscreener")) return new Response(body, { status: 200 });
    return new Response("nope", { status: 404 });
  }) as typeof fetch;
  try {
    const first = await collect(env as any, NOW_MS);
    assert.ok(first.instruments.some((i) => i.id === "crypto:SOL"));
    fail = true;
    const second = await collect(env as any, NOW_MS + 120_000);
    const sol = second.instruments.find((i) => i.id === "crypto:SOL")!;
    assert.ok(sol, "last good price kept");
    assert.equal(sol.observedAt, first.instruments.find((i) => i.id === "crypto:SOL")!.observedAt, "keeps its original observation time");
    const d = second.sources.find((s) => s.source === "dexscreener")!;
    assert.equal(d.ok, false);
    assert.match(d.error ?? "", /503/);
  } finally {
    globalThis.fetch = real;
  }
});

test("BLS uses the v2 endpoint with a registration key when one is configured", async () => {
  const { FEEDS } = await import("../src/board.ts");
  const [keyless] = FEEDS.bls.requests(NOW_MS, {});
  const [keyed] = FEEDS.bls.requests(NOW_MS, { blsKey: "k123" });
  assert.match(keyless.url, /\/publicAPI\/v1\//);
  assert.match(keyed.url, /\/publicAPI\/v2\//);
  assert.equal(JSON.parse(String(keyed.init?.body)).registrationkey, "k123");
  assert.equal(JSON.parse(String(keyless.init?.body)).registrationkey, undefined);
});
