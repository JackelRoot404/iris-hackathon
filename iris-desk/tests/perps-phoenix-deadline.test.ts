// Phoenix v2 caller deadline. The accepted reader keeps its 8 s PER GET
// timeout (not an aggregate); the service adds one aggregate deadline per
// read, runs the account GET first and then market + mark in parallel, and
// propagates the deadline as an abort through an injected fetch wrapper,
// without editing the accepted reader. Fake HTTP only, with real (small)
// timers; nothing calls Phoenix.

import { test } from "node:test";
import assert from "node:assert/strict";

import { phoenixPerpsFor, PHOENIX_SERVICE_DEADLINE_MS, setPhoenixConsent } from "../src/perps-phoenix-service.ts";
import { PHOENIX_TIMEOUT_MS } from "../src/perps-phoenix.ts";
import { SeekerError } from "../src/seeker.ts";
import { HOLDER, mem, NOW, seedSession } from "./support.ts";
import { fakeHttp, mark, market, SOL, state, type Answer, type J } from "./phoenix-synthetic.ts";

const ON = { PERPS_ENABLED: "true" };
const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e instanceof SeekerError ? `${e.status}:${e.code}` : `other:${String(e)}`;
  }
  return "no-throw";
};
async function read(answers: { trader?: Answer; market?: Answer; mark?: Answer }, over: J = {}) {
  const store = mem();
  const a = await seedSession(store);
  await setPhoenixConsent(ON, store, a.s, { granted: true, venue: "phoenix" }, NOW);
  const h = fakeHttp({ trader: answers.trader ?? { body: state(HOLDER) }, market: answers.market ?? { body: market() }, mark: answers.mark ?? { body: mark() } });
  const started = Date.now();
  const p = phoenixPerpsFor({ ...ON, PERPS_PHOENIX: { fetchImpl: h.fetchImpl, solSymbol: SOL, wireProfile: "openapi-v1", ...over } }, store, a.s, NOW);
  return { h, p, started };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const unhandled: unknown[] = [];
process.on("unhandledRejection", (e) => void unhandled.push(e));

test("policy: an explicit aggregate deadline below the app's 20 s timeout, never claimed as 8 s; the reader's 8 s stays per GET", () => {
  assert.equal(PHOENIX_TIMEOUT_MS, 8_000, "accepted reader: per GET");
  assert.equal(PHOENIX_SERVICE_DEADLINE_MS, 15_000);
  assert.ok(PHOENIX_SERVICE_DEADLINE_MS >= PHOENIX_TIMEOUT_MS, "one full account GET fits inside the aggregate");
  assert.ok(PHOENIX_SERVICE_DEADLINE_MS < 20_000, "below the mobile request timeout (also asserted against the app constant in iris-mobile)");
  assert.ok(PHOENIX_SERVICE_DEADLINE_MS < 3 * PHOENIX_TIMEOUT_MS, "three sequential 8 s GETs would not fit; the policy is account, then market + mark in parallel");
});

test("account first, then market and mark in parallel: delayed fake GETs finish in about two phases, not three", { timeout: 5_000 }, async () => {
  const { h, p, started } = await read({ trader: { body: state(HOLDER), delayMs: 60 }, market: { body: market(), delayMs: 250 }, mark: { body: mark(), delayMs: 250 } });
  const r = await p;
  const elapsed = Date.now() - started;
  assert.equal(r.market.status, "ok");
  assert.equal(r.mark.status, "ok");
  assert.deepEqual(h.calls.map((c) => c.route), ["trader", "market", "mark"]);
  assert.ok(h.calls[1].at >= 50, "market waits for the account");
  assert.ok(Math.abs(h.calls[2].at - h.calls[1].at) < 40, `market and mark start together (${h.calls[1].at} / ${h.calls[2].at})`);
  assert.ok(elapsed < 60 + 250 + 200, `two phases, not three sequential GETs: ${elapsed} ms`);
});

test("the aggregate deadline bounds the return when the market GET never settles; the mark that arrived is kept", { timeout: 5_000 }, async () => {
  const { h, p, started } = await read({ market: { hang: true }, mark: { body: mark(), delayMs: 30 } }, { deadlineMs: 300 });
  const r = await p;
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 290 && elapsed < 300 + 250, `bounded by the aggregate deadline: ${elapsed} ms`);
  assert.equal(r.state, "positions", "account data preserved");
  assert.deepEqual([r.market.status, r.market.errorCode], ["error", "PHOENIX_DEADLINE"]);
  assert.deepEqual([r.mark.status, r.mark.priceUsd], ["ok", "143.21"]);
  assert.equal(r.positions[0].sizeSol, null, "no market, no size: unknown, never assumed");
  assert.equal(r.positions[0].unsupportedReason, "market_unknown");
  assert.equal(h.calls[1].init.signal?.aborted, true, "the deadline is propagated to the transport as an abort");
});

test("an unresponsive body is cancelled at the deadline (best effort, never awaited forever) and reported as a deadline error", { timeout: 5_000 }, async () => {
  const { h, p, started } = await read({ mark: { stallBody: true } }, { deadlineMs: 250 });
  const r = await p;
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 250 + 250, `bounded: ${elapsed} ms`);
  assert.deepEqual([r.mark.status, r.mark.errorCode, r.mark.priceUsd], ["error", "PHOENIX_DEADLINE", null]);
  assert.equal(r.market.status, "ok");
  await sleep(20);
  assert.deepEqual(h.stalls.map((s) => [s.route, s.cancelled]), [["mark", true]], "the stalled stream was cancelled");
});

test("an account GET that outlives the deadline is a 503 deadline error, never an empty account, with no downstream spend", { timeout: 5_000 }, async () => {
  for (const trader of [{ hang: true }, { stallBody: true }, { body: state(HOLDER), delayMs: 600 }] as Answer[]) {
    const { h, p, started } = await read({ trader }, { deadlineMs: 200 });
    assert.equal(await code(p), "503:PHOENIX_DEADLINE", JSON.stringify(trader));
    assert.ok(Date.now() - started < 200 + 250);
    assert.deepEqual(h.calls.map((c) => c.route), ["trader"]);
    assert.equal(h.calls[0].init.signal?.aborted, true);
  }
});

test("partial failure inside the deadline: a fast market error and a slow mark keep distinct, truthful source states", { timeout: 5_000 }, async () => {
  const { p } = await read({ market: { status: 500, text: "{}" }, mark: { body: mark(), delayMs: 600 } }, { deadlineMs: 300 });
  const r = await p;
  assert.deepEqual([r.market.status, r.market.errorCode], ["error", "PHOENIX_UNAVAILABLE"]);
  assert.deepEqual([r.mark.status, r.mark.errorCode], ["error", "PHOENIX_DEADLINE"]);
  assert.equal(r.positions.length, 1);
  assert.equal(r.liveScenarioEnabled, false);
});

test("a late GET completing after the deadline changes nothing and raises no unhandled rejection", { timeout: 5_000 }, async () => {
  const { p } = await read({ market: { body: market(), delayMs: 500 }, mark: { reject: true, delayMs: 450 } }, { deadlineMs: 200 });
  const r = await p;
  const snapshot = JSON.stringify(r);
  await sleep(600);
  assert.equal(JSON.stringify(r), snapshot);
  assert.deepEqual(unhandled, []);
});
