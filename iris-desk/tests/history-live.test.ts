// The judge command `npm run history:live`: one bounded read, the shared
// history pipeline, honest failure states. Fakes only; nothing here calls
// CoinGecko.

import { test } from "node:test";
import assert from "node:assert/strict";

import { runHistoryLive } from "../src/history-live.ts";

const H = 3600_000;
const DAY = 24 * H;
const NOW = Date.parse("2026-12-06T18:30:00Z");

function chart(nowMs = NOW) {
  const mid = Math.floor(nowMs / DAY) * DAY;
  const prices = [130, 132.5, 131, 128.25, 135, 140, 138.5, 141.2, 142.05];
  const pts: [number, number][] = [];
  for (let i = 7; i >= 0; i -= 1) pts.push([mid - i * DAY, prices[7 - i]]);
  pts.push([nowMs, prices[8]]);
  return { prices: pts, market_caps: [], total_volumes: [] };
}

function fakeFetch(respond: () => Response | Promise<Response>) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const impl: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), headers: { ...(init?.headers as Record<string, string>) } });
    return respond();
  };
  return { impl, calls };
}

const ok = () => new Response(JSON.stringify(chart()), { status: 200, headers: { "content-type": "application/json" } });

test("a live read makes exactly one keyless call to the fixed CoinGecko URL", async () => {
  const f = fakeFetch(ok);
  const run = await runHistoryLive({ fetchImpl: f.impl, nowMs: NOW });
  assert.equal(run.exitCode, 0);
  assert.equal(f.calls.length, 1);
  assert.equal(
    f.calls[0].url,
    "https://api.coingecko.com/api/v3/coins/solana/market_chart?vs_currency=usd&days=7&interval=daily",
  );
  const headerNames = Object.keys(f.calls[0].headers).map((h) => h.toLowerCase());
  assert.ok(!headerNames.some((h) => h.includes("api-key")), "no key header is sent");
  assert.deepEqual(
    { calls: run.receipt.outboundCalls, status: run.receipt.httpStatus, outcome: run.receipt.outcome, tier: run.receipt.tier },
    { calls: 1, status: 200, outcome: "ok", tier: "keyless" },
  );
});

test("the printed rows are the shared report: completed days only, with attribution", async () => {
  const run = await runHistoryLive({ fetchImpl: fakeFetch(ok).impl, nowMs: NOW });
  assert.ok(run.report);
  assert.equal(run.report.kind, "iris_history");
  assert.equal(run.report.provider, "coingecko");
  assert.equal(run.report.mode, "live");
  assert.equal(run.report.days.length, 7, "the current-time tick closes no day and is dropped");
  assert.equal(run.report.asOf, "2026-12-06T00:00:00Z");
  const text = run.lines.join("\n");
  assert.match(text, /Data provided by CoinGecko — https:\/\/www\.coingecko\.com\/en\/api/);
  assert.match(text, /Not a forecast/);
  assert.match(text, /2026-11-29 +130\.00 +132\.50 +\+1\.9231%/);
  assert.match(text, /exact values the app receives/);
  assert.equal(run.report.days[0].startPriceUsd, "130", "the report itself keeps exact provider strings");
  assert.equal(run.lines.filter((l) => /^ {2}\d{4}-\d{2}-\d{2} /.test(l)).length, 7);
});

test("a rate limit is reported as such, never retried, and shows no data", async () => {
  const f = fakeFetch(() => new Response("slow down", { status: 429 }));
  const run = await runHistoryLive({ fetchImpl: f.impl, nowMs: NOW });
  assert.equal(run.exitCode, 2);
  assert.equal(f.calls.length, 1, "no automatic retry");
  assert.equal(run.receipt.outcome, "rate_limited");
  assert.equal(run.report, undefined);
  assert.match(run.lines.join("\n"), /rate-limited.*HTTP 429.*Nothing was retried/);
});

test("other HTTP failures and network errors are unavailable, not empty history", async () => {
  const http = await runHistoryLive({ fetchImpl: fakeFetch(() => new Response("", { status: 500 })).impl, nowMs: NOW });
  assert.equal(http.exitCode, 2);
  assert.equal(http.receipt.outcome, "unavailable");
  assert.match(http.lines[0], /HTTP 500, not data/);

  const net = await runHistoryLive({
    fetchImpl: fakeFetch(() => Promise.reject(new TypeError("fetch failed"))).impl,
    nowMs: NOW,
  });
  assert.equal(net.exitCode, 2);
  assert.equal(net.receipt.outcome, "unavailable");
  assert.equal(net.receipt.httpStatus, null);
  assert.match(net.lines[0], /could not be reached/);
});

test("a body that fails validation is refused, not displayed", async () => {
  const run = await runHistoryLive({
    fetchImpl: fakeFetch(() => new Response(JSON.stringify({ prices: [[1, -5]] }), { status: 200 })).impl,
    nowMs: NOW,
  });
  assert.equal(run.exitCode, 2);
  assert.equal(run.receipt.outcome, "invalid_response");
  assert.equal(run.report, undefined);
});

test("history older than 48 hours is refused as stale", async () => {
  const old = NOW - 5 * DAY;
  const run = await runHistoryLive({
    fetchImpl: fakeFetch(() => new Response(JSON.stringify(chart(old)), { status: 200 })).impl,
    nowMs: NOW,
  });
  assert.equal(run.exitCode, 2);
  assert.equal(run.receipt.outcome, "stale");
});
