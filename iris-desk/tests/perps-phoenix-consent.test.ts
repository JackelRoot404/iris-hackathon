// Phoenix v2 perps consent: venue-bound, session-bound, compare-and-set grant,
// compare-and-delete revocation. Old Flash rows and untagged rows are inert:
// they never authorize a Phoenix read. Fakes only; nothing calls Phoenix.

import { test } from "node:test";
import assert from "node:assert/strict";

import { hasPhoenixConsent, PHOENIX_VENUE, setPhoenixConsent } from "../src/perps-phoenix-service.ts";
import { consentKey, issueSiws, perpsConsentKey, phoenixPerpsConsentKey, sessionFor, signIn, signOut, sweep, SeekerError, type SgtLookup } from "../src/seeker.ts";
import { setConsent } from "../src/holdings.ts";
import { sha256Hex } from "../src/auth.ts";
import worker from "../src/worker.ts";
import { assembleBoard } from "../src/board.ts";
import { HOLDER, landSignIn, mem, NOW, ORIGIN, prepareSession, seedSession, SGT, wallet, type MemStore } from "./support.ts";

const THIEF = "ThiefWa11etAddress11111111111111111111111111";
const ON = { PERPS_ENABLED: "true" };
const GRANT = { granted: true, venue: "phoenix" };
const REVOKE = { granted: false, venue: "phoenix" };

const codeAsync = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e instanceof SeekerError ? `${e.status}:${e.code}` : `other:${String(e)}`;
  }
  return "no-throw";
};

test("phoenix consent key is its own namespace: not the Flash row, not holdings, and not a list-prefix of either", () => {
  assert.equal(PHOENIX_VENUE, "phoenix");
  assert.equal(phoenixPerpsConsentKey(SGT), `consent:perps-phoenix:${SGT}`);
  assert.notEqual(phoenixPerpsConsentKey(SGT), perpsConsentKey(SGT));
  assert.notEqual(phoenixPerpsConsentKey(SGT), consentKey(SGT));
  // The sweep lists by prefix: neither prefix may swallow the other.
  assert.equal(phoenixPerpsConsentKey(SGT).startsWith("consent:perps:"), false);
  assert.equal(perpsConsentKey(SGT).startsWith("consent:perps-phoenix:"), false);
});

test("grant must name Phoenix explicitly; the stored row names venue, wallet and session", async () => {
  const store = mem();
  const a = await seedSession(store);
  for (const body of [{ granted: true }, { granted: true, venue: "flash" }, { granted: true, venue: "Phoenix" }, { granted: true, venue: null }, { granted: true, venue: ["phoenix"] }]) {
    assert.equal(await codeAsync(setPhoenixConsent(ON, store, a.s, body, NOW)), "400:PERPS_VENUE_REQUIRED", JSON.stringify(body));
  }
  for (const body of [{}, { granted: "yes", venue: "phoenix" }, null, [true], "granted"]) {
    assert.equal(await codeAsync(setPhoenixConsent(ON, store, a.s, body, NOW)), "400:BAD_REQUEST", JSON.stringify(body));
  }
  assert.equal(store.m.has(phoenixPerpsConsentKey(SGT)), false, "no refused grant writes a row");
  assert.deepEqual(await setPhoenixConsent(ON, store, a.s, GRANT, NOW), { perpsConsent: true, venue: "phoenix" });
  const row = JSON.parse(store.m.get(phoenixPerpsConsentKey(SGT))!);
  assert.deepEqual(Object.keys(row).sort(), ["grantedAt", "session", "venue", "wallet"]);
  assert.equal(row.venue, "phoenix");
  assert.equal(row.wallet, HOLDER);
  assert.equal(row.session, a.id);
  assert.equal(await hasPhoenixConsent(store, a.s), true);
  assert.equal(store.m.has(perpsConsentKey(SGT)), false, "a Phoenix grant writes no Flash row");
});

test("old Flash rows and untagged or mis-tagged rows never authorize Phoenix", async () => {
  const store = mem();
  const a = await seedSession(store);
  // A historical Flash grant for this very wallet and session.
  store.m.set(perpsConsentKey(SGT), JSON.stringify({ wallet: HOLDER, session: a.id, grantedAt: "2026-11-23T22:00:00Z" }));
  assert.equal(await hasPhoenixConsent(store, a.s), false, "Flash consent is not Phoenix consent");
  for (const row of [
    { wallet: HOLDER, session: a.id },
    { venue: "flash", wallet: HOLDER, session: a.id },
    { venue: "PHOENIX", wallet: HOLDER, session: a.id },
    { venue: "phoenix", wallet: THIEF, session: a.id },
    { venue: "phoenix", wallet: HOLDER, session: "other-session" },
    { venue: "phoenix", wallet: HOLDER },
  ]) {
    store.m.set(phoenixPerpsConsentKey(SGT), JSON.stringify(row));
    assert.equal(await hasPhoenixConsent(store, a.s), false, JSON.stringify(row));
  }
  store.m.set(phoenixPerpsConsentKey(SGT), "{not json");
  assert.equal(await hasPhoenixConsent(store, a.s), false);
  store.m.set(phoenixPerpsConsentKey(SGT), JSON.stringify({ venue: "phoenix", wallet: HOLDER, session: a.id }));
  assert.equal(await hasPhoenixConsent(store, a.s), true);
  assert.equal(await hasPhoenixConsent(store, { ...a.s, wallet: THIEF }), false, "another wallet on the same row is refused");
  // A session that is no longer the device's current one is refused.
  const b = await prepareSession(HOLDER, SGT, "b");
  landSignIn(store, b);
  assert.equal(await hasPhoenixConsent(store, a.s), false);
});

test("grants are refused while disabled; revocation is free, works while off, is never limited and clears Phoenix and legacy rows", async () => {
  const store = mem();
  const a = await seedSession(store);
  assert.equal(await codeAsync(setPhoenixConsent({}, store, a.s, GRANT, NOW)), "503:PERPS_DISABLED");
  assert.equal(await codeAsync(setPhoenixConsent({ PERPS_ENABLED: "TRUE" }, store, a.s, GRANT, NOW)), "503:PERPS_DISABLED");
  assert.equal(store.m.has(phoenixPerpsConsentKey(SGT)), false);
  await setPhoenixConsent(ON, store, a.s, GRANT, NOW);
  store.m.set(perpsConsentKey(SGT), JSON.stringify({ wallet: HOLDER, session: a.id }));
  const rateRowsBefore = [...store.m.keys()].filter((k) => k.startsWith("rate:")).length;
  // Off, and an old-style body with no venue: still withdraws everything.
  assert.deepEqual(await setPhoenixConsent({}, store, a.s, { granted: false }, NOW), { perpsConsent: false, venue: "phoenix" });
  assert.equal(store.m.has(phoenixPerpsConsentKey(SGT)), false);
  assert.equal(store.m.has(perpsConsentKey(SGT)), false, "the legacy Flash row goes with it");
  assert.equal([...store.m.keys()].filter((k) => k.startsWith("rate:")).length, rateRowsBefore, "revocation spends no budget");
  assert.equal(await codeAsync(setPhoenixConsent({}, store, a.s, { granted: false, venue: "flash" }, NOW)), "400:PERPS_VENUE_REQUIRED");
  for (let i = 0; i < 30; i += 1) await setPhoenixConsent(ON, store, a.s, i % 2 ? GRANT : REVOKE, NOW).catch(() => {});
  assert.deepEqual(await setPhoenixConsent(ON, store, a.s, REVOKE, NOW), { perpsConsent: false, venue: "phoenix" });
  assert.equal(await hasPhoenixConsent(store, a.s), false);
});

test("grant race: a grant from a session retired while it was in flight writes nothing (compare-and-set)", async () => {
  const store = mem();
  const a = await seedSession(store, HOLDER, SGT, "a");
  const b = await prepareSession(HOLDER, SGT, "b");
  store.hook = (op) => {
    if (op === "putIfEquals") {
      store.hook = undefined;
      landSignIn(store, b);
    }
  };
  assert.equal(await codeAsync(setPhoenixConsent(ON, store, a.s, GRANT, NOW)), "401:UNAUTHORIZED");
  assert.equal(store.m.has(phoenixPerpsConsentKey(SGT)), false);
  assert.equal(await hasPhoenixConsent(store, b.s), false, "the newer sign-in is not switched on");
});

test("revocation race: an old session's late revoke cannot delete the new session's grant (compare-and-delete)", async () => {
  const store = mem();
  const a = await seedSession(store, HOLDER, SGT, "a");
  const b = await prepareSession(HOLDER, SGT, "b");
  await setPhoenixConsent(ON, store, a.s, GRANT, NOW);
  store.hook = (op) => {
    if (op === "deleteIfEquals") {
      store.hook = undefined;
      landSignIn(store, b);
      store.m.set(phoenixPerpsConsentKey(SGT), JSON.stringify({ venue: "phoenix", wallet: HOLDER, session: b.id, grantedAt: "2026-11-23T22:00:01Z" }));
    }
  };
  assert.deepEqual(await setPhoenixConsent(ON, store, a.s, REVOKE, NOW), { perpsConsent: false, venue: "phoenix" });
  assert.equal(await hasPhoenixConsent(store, b.s), true, "the current session's grant survives a stale revoke");
});

test("sign-out and a fresh sign-in clear Phoenix and legacy rows; a stale bearer cannot sign the current grant out; the sweep removes dead rows", async () => {
  const env = { SIWS_SECRET: "test-secret-0123456789abcdef0123456789abcdef", PERPS_ENABLED: "true" };
  const store = mem();
  const w = await wallet();
  const lookup: SgtLookup = { sgtMints: async () => [{ mint: SGT, memberNumber: "7" }], primarySkr: async () => null };
  const now = Date.now();
  const first = await signIn(env, store, lookup, ORIGIN, await w.sign(await issueSiws(env, ORIGIN, now)), now);
  const s1 = (await sessionFor(store, `Bearer ${first.token}`))!;
  await setPhoenixConsent(env, store, s1, GRANT);
  store.m.set(perpsConsentKey(SGT), JSON.stringify({ wallet: w.address, session: s1.id }));
  assert.equal(await hasPhoenixConsent(store, s1), true);
  const second = await signIn(env, store, lookup, ORIGIN, await w.sign(await issueSiws(env, ORIGIN, now + 1000)), now + 1000);
  assert.equal(store.m.has(phoenixPerpsConsentKey(SGT)), false, "a fresh sign-in asks again");
  assert.equal(store.m.has(perpsConsentKey(SGT)), false, "and drops the historical Flash row");
  const s2 = (await sessionFor(store, `Bearer ${second.token}`))!;
  await setPhoenixConsent(env, store, s2, GRANT);
  store.m.set(perpsConsentKey(SGT), JSON.stringify({ wallet: w.address, session: s2.id }));
  assert.equal(await signOut(store, `Bearer ${first.token}`), false);
  assert.equal(await hasPhoenixConsent(store, s2), true, "a stale bearer cannot withdraw the current grant");
  assert.equal(await signOut(store, `Bearer ${second.token}`), true);
  assert.equal(store.m.has(phoenixPerpsConsentKey(SGT)), false, "signing out withdraws Phoenix consent");
  assert.equal(store.m.has(perpsConsentKey(SGT)), false, "and the legacy row");

  const s = mem();
  const a = await seedSession(s);
  await setPhoenixConsent(env, s, a.s, GRANT, NOW);
  s.m.set(`session:${a.id}`, JSON.stringify({ ...a.row, expiresAt: new Date(NOW - 1000).toISOString() }));
  await sweep(s, NOW);
  await sweep(s, NOW + 61_000);
  assert.equal(s.m.has(phoenixPerpsConsentKey(SGT)), false, "no wallet-linked Phoenix row outlives its session");
});

// ---------------------------------------------------------------- HTTP

function env(store: MemStore, extra: Record<string, unknown> = {}) {
  store.m.set("board:v2", JSON.stringify(assembleBoard({} as any, NOW, [])));
  return { BOARD: store, SIWS_SECRET: "test-secret-0123456789abcdef0123456789abcdef", ...extra } as any;
}
const call = (e: any, path: string, init: RequestInit = {}) => worker.fetch(new Request(`${ORIGIN}${path}`, init), e, {} as any);
const consent = (e: any, auth: Record<string, string>, body: unknown) =>
  call(e, "/v1/perp/consent", { method: "POST", body: JSON.stringify(body), headers: { ...auth, "content-type": "application/json" } });

test("HTTP: /v1/me confirms the venue with the boolean; a Flash-only row reads as no consent", async () => {
  const store = mem();
  const e = env(store, ON);
  const a = await seedSession(store);
  store.m.set(perpsConsentKey(SGT), JSON.stringify({ wallet: HOLDER, session: a.id, grantedAt: "2026-11-23T22:00:00Z" }));
  const before = (await (await call(e, "/v1/me", { headers: a.auth })).json()) as any;
  assert.equal(before.perpsConsent, false);
  assert.equal(before.perpsConsentVenue, "phoenix");
  const g = await consent(e, a.auth, GRANT);
  assert.equal(g.status, 200);
  assert.deepEqual(await g.json(), { perpsConsent: true, venue: "phoenix" });
  const me = (await (await call(e, "/v1/me", { headers: a.auth })).json()) as any;
  assert.equal(me.perpsConsent, true);
  assert.equal(me.perpsConsentVenue, "phoenix");
  assert.equal(me.holdingsConsent, false, "perps consent is not holdings consent");
  const nv = await consent(e, a.auth, { granted: true });
  assert.equal(nv.status, 400);
  assert.equal(((await nv.json()) as any).error, "PERPS_VENUE_REQUIRED");
  assert.deepEqual(await (await consent(e, a.auth, REVOKE)).json(), { perpsConsent: false, venue: "phoenix" });
  assert.equal(((await (await call(e, "/v1/me", { headers: a.auth })).json()) as any).perpsConsent, false);
  assert.equal((await call(e, "/v1/perp/consent", { method: "POST", body: "{", headers: a.auth })).status, 400);
});

test("HTTP: holdings consent and Phoenix consent stay independent", async () => {
  const store = mem();
  const e = env(store, ON);
  const a = await seedSession(store);
  await setConsent(store, a.s, { granted: true }, NOW);
  assert.equal(((await (await call(e, "/v1/me", { headers: a.auth })).json()) as any).perpsConsent, false, "holdings consent is not Phoenix consent");
  await consent(e, a.auth, GRANT);
  await setConsent(store, a.s, { granted: false }, NOW);
  assert.equal(((await (await call(e, "/v1/me", { headers: a.auth })).json()) as any).perpsConsent, true, "withdrawing holdings leaves Phoenix alone");
});

test("HTTP: consent is Seeker only, off by default for grants, and a replayed bearer after sign-out cannot grant", async () => {
  const store = mem();
  const tok = "iris_test_tok_abcdefghijklmnopqrstuvwxyz012345";
  const off = env(store, { TESTER_TOKEN_HASHES: await sha256Hex(tok) });
  const a = await seedSession(store);
  const before = [...store.m.entries()];
  const g = await consent(off, a.auth, GRANT);
  assert.equal(g.status, 503);
  assert.equal(((await g.json()) as any).error, "PERPS_DISABLED");
  assert.deepEqual([...store.m.entries()], before, "a refused grant writes nothing");
  assert.equal((await consent(off, { authorization: `Bearer ${tok}` }, GRANT)).status, 403);
  assert.equal((await call(off, "/v1/perp/consent", { headers: a.auth })).status, 405);
  const on = env(store, ON);
  assert.equal((await consent(on, a.auth, GRANT)).status, 200);
  assert.equal((await call(on, "/v1/auth/signout", { method: "POST", headers: a.auth })).status, 200);
  assert.equal(store.m.has(phoenixPerpsConsentKey(SGT)), false);
  assert.equal((await consent(on, a.auth, GRANT)).status, 401);
  assert.equal(store.m.has(phoenixPerpsConsentKey(SGT)), false);
});
