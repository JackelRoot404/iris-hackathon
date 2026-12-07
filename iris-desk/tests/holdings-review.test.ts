// Regression tests for the independent review of the holdings commits
// (deleg_3aee1602). Each test names the finding it pins; each was seen to
// fail against the reviewed code before the fix landed.

import { test } from "node:test";
import assert from "node:assert/strict";

import { checkName, consentKey, hasConsent, holdingsFor, setConsent, type HoldingsSources } from "../src/holdings.ts";
import { issueSiws, sessionFor, signIn, signOut, sweep, SeekerError } from "../src/seeker.ts";
import worker from "../src/worker.ts";
import { assembleBoard } from "../src/board.ts";
import { HOLDER, landSignIn, mem, NOW, ORIGIN, prepareSession, seedSession, SGT, SGT_B, wallet, type MemStore } from "./support.ts";

const hidden = (h: ReturnType<typeof checkName>) => h.symbol === null && h.name === null && h.flags.includes("unsafe_name");

// ---------------------------------------------------------------- names (findings 1 and 2)

test("review #1: invisible and combining characters can't smuggle a lure past the name check", () => {
  const lures = [
    "Cl\u{E0041}aim 500 USDC at jupdrop.c\u{E0041}om", // TAG characters
    "Cl\u{E0100}aim 500 USDC at jupdrop.com", // variation selector supplement
    "Cl\uFFF0aim 500 USDC", // unassigned specials
    "Cl\u{1BCA0}aim 500 USDC", // shorthand format controls
    "Cl\u{1D173}aim 500 USDC", // musical format controls
    "c\u0332l\u0332a\u0332i\u0332m\u0332 500 USDC", // a combining underline under each letter
  ];
  for (const name of lures) assert.ok(hidden(checkName("JUP", name)), JSON.stringify(name));
  // The same characters can't hide a well-known symbol either.
  for (const sym of ["U\u{E0041}SDC", "U\u{E0100}SDC", "U\uFFF0SDC", "U\u{1BCA0}SDC", "U\u0332SDC"]) {
    const r = checkName(sym, "Totally new");
    assert.ok(hidden(r) || r.flags.includes("impersonates_known"), JSON.stringify(sym));
  }
});

test("review #2: plain ASCII, glued words, any TLD and look-alike scripts can't get a lure shown", () => {
  const names = [
    "500 USDC claimable",
    "You were airdropped 500 JUP",
    "jup-drop.sbs",
    "Сlаim 500 USDC: jupdrop.соm", // Cyrillic letters
    "ᴄʟᴀɪᴍ 500 USDC", // small capitals
    "jupdrop\u3002sbs", // ideographic full stop as the dot
    "Rewards4u",
  ];
  for (const n of names) assert.ok(hidden(checkName("X", n)), JSON.stringify(n));
  for (const s of ["DROP.SBS", "CLAIM_JUP", "AIRDROP2"]) assert.ok(hidden(checkName(s, "Nice")), s);
});

test("review #2: a copycat is flagged wherever the well-known name or symbol appears", () => {
  const copy = (sym: string | null, name: string | null) => checkName(sym, name).flags.includes("impersonates_known");
  for (const s of ["S0L", "USDC2", "wUSDC", "USDCOIN", "JUPITERX"]) assert.ok(copy(s, null), s);
  assert.ok(copy(null, "SOL"), "a name of SOL with no symbol");
  assert.ok(copy(null, "USDC"), "a name of USDC with no symbol");
  assert.ok(copy("ABC", "Jupiter Rewards Vault") || hidden(checkName("ABC", "Jupiter Rewards Vault")));
  // A non-Latin look-alike of a known name is hidden or flagged, never shown plain.
  for (const n of ["USD Сoin", "Jуpiter"]) {
    const r = checkName("", n);
    assert.ok(hidden(r) || r.flags.includes("impersonates_known"), n);
  }
});

test("review #2: ordinary unknown names still show", () => {
  assert.deepEqual(checkName("MOODENG", "Moo Deng"), { symbol: "MOODENG", name: "Moo Deng", flags: [] });
  assert.deepEqual(checkName("POPCAT", "Popcat (SOL)"), { symbol: "POPCAT", name: "Popcat (SOL)", flags: [] });
  assert.deepEqual(checkName("GIGA", "Gigachad"), { symbol: "GIGA", name: "Gigachad", flags: [] });
  assert.deepEqual(checkName("FWOG", "Fwog & Friends"), { symbol: "FWOG", name: "Fwog & Friends", flags: [] });
});

test("review #5: a huge metadata name is cut before normalisation, so it can't burn the CPU budget", () => {
  const big = "A".repeat(900_000);
  const t0 = performance.now();
  for (let i = 0; i < 5; i += 1) checkName(big, big);
  const ms = (performance.now() - t0) / 5;
  assert.ok(ms < 2, `checkName on a 900 KB name took ${ms.toFixed(2)} ms`);
  assert.equal(checkName("ABC", big).name!.length, 32);
});

// ---------------------------------------------------------------- consent and sessions (findings 4, 6, 7, 8, 9, 14)

const noSources: HoldingsSources = {
  chain: { balances: async () => ({ lamports: 1_000_000_000n, accounts: [], slot: 1 }), mints: async () => new Map() },
  prices: { pools: async () => ({ pools: new Map(), checked: new Set(), complete: true }) },
};

test("review #4: a grant from a session that was retired mid-request can't turn holdings on for the new sign-in", async () => {
  const store = mem();
  const a = await seedSession(store, HOLDER, SGT, "a");
  const b = await prepareSession(HOLDER, SGT, "b");
  // Sign-in B completes after A's request was authorised, before A's write.
  store.hook = (op) => {
    if (op === "put" || op === "putIfEquals") {
      store.hook = undefined;
      landSignIn(store, b);
    }
  };
  await setConsent(store, a.s, { granted: true }, NOW).catch(() => {});
  store.hook = undefined;
  assert.equal(await hasConsent(store, b.s), false, "the new sign-in was never asked");
});

test("review #6: signing out an old session can't sign out a fresh one that starts in between", async () => {
  const store = mem();
  const a = await seedSession(store, HOLDER, SGT, "a");
  const b = await prepareSession(HOLDER, SGT, "b");
  let fired = false;
  // The race is the delete step: B signs in after sign-out has decided to
  // remove its own session but before the removal lands. A check-then-delete
  // pair loses that race (it removes whatever is current by then, which is B);
  // the compare-and-delete cannot.
  store.hook = (op, key) => {
    if (!fired && key === `current:${SGT}` && (op === "delete" || op === "deleteIfEquals")) {
      fired = true;
      landSignIn(store, b);
    }
  };
  await signOut(store, a.auth.authorization);
  store.hook = undefined;
  assert.equal(store.m.get(`current:${SGT}`), b.id, "B is still the current session");
  assert.ok(store.m.has(`session:${b.id}`));
});

test("review #7: a read already in flight is not returned after consent is withdrawn", async () => {
  const store = mem();
  const a = await seedSession(store);
  await setConsent(store, a.s, { granted: true }, NOW);
  const src: HoldingsSources = {
    ...noSources,
    chain: {
      balances: async () => {
        await setConsent(store, a.s, { granted: false }, NOW);
        return { lamports: 1_000_000_000n, accounts: [], slot: 1 };
      },
      mints: async () => new Map(),
    },
  };
  await assert.rejects(holdingsFor({}, store, a.s, src, NOW), (e) => e instanceof SeekerError && e.code === "HOLDINGS_CONSENT_REQUIRED");
});

test("review #7: a read already in flight is not returned after the session signs out", async () => {
  const store = mem();
  const a = await seedSession(store);
  await setConsent(store, a.s, { granted: true }, NOW);
  const src: HoldingsSources = {
    ...noSources,
    chain: {
      balances: async () => {
        await signOut(store, a.auth.authorization);
        return { lamports: 1_000_000_000n, accounts: [], slot: 1 };
      },
      mints: async () => new Map(),
    },
  };
  await assert.rejects(holdingsFor({}, store, a.s, src, NOW), (e) => e instanceof SeekerError && e.status === 403);
});

test("review #8: signing in with a second Genesis Token ends the first token's session and grant", async () => {
  const store = mem();
  const w = await wallet();
  const env = { SIWS_SECRET: "test-secret-0123456789abcdef0123456789abcdef" };
  const lookup = (mints: string[]) => ({
    sgtMints: async (address: string) => (address === w.address ? mints.map((mint) => ({ mint, memberNumber: "1" })) : []),
    primarySkr: async () => null,
  });
  const first = await signIn(env, store, lookup([SGT]), ORIGIN, await w.sign(await issueSiws(env, ORIGIN, NOW)), NOW + 1000);
  const s1 = await sessionFor(store, `Bearer ${first.token}`, NOW + 1000);
  assert.ok(s1, "the first sign-in is live");
  await setConsent(store, s1!, { granted: true }, NOW + 1000);
  assert.equal(await hasConsent(store, s1!), true);
  // The same wallet signs in again, this time seen to hold a second SGT.
  const second = await signIn(env, store, lookup([SGT, SGT_B]), ORIGIN, await w.sign(await issueSiws(env, ORIGIN, NOW + 2000)), NOW + 2000);
  assert.equal(await sessionFor(store, `Bearer ${first.token}`, NOW + 3000), null, "the wallet's other token's session is gone");
  assert.equal(await hasConsent(store, s1!), false, "and so is the grant it made");
  assert.equal(store.m.has(consentKey(SGT)), false);
  assert.ok(await sessionFor(store, `Bearer ${second.token}`, NOW + 3000), "the new sign-in is the live one");
});

test("review #9: the sweep removes consent rows whose session is gone or expired", async () => {
  const store = mem();
  const a = await seedSession(store);
  await setConsent(store, a.s, { granted: true }, NOW);
  // The session expires and is swept; the app drops it without signing out.
  store.m.set(`session:${a.id}`, JSON.stringify({ ...a.row, expiresAt: new Date(NOW - 1000).toISOString() }));
  await sweep(store, NOW);
  await sweep(store, NOW + 61_000);
  assert.equal(store.m.has(consentKey(SGT)), false, "no wallet-linked consent row outlives its session");
});

test("review #14: turning holdings off is never rate-limited", async () => {
  const store = mem();
  const a = await seedSession(store);
  for (let i = 0; i < 12; i += 1) await setConsent(store, a.s, { granted: i % 2 === 0 }, NOW).catch(() => {});
  await setConsent(store, a.s, { granted: true }, NOW + 61_000);
  for (let i = 0; i < 10; i += 1) await setConsent(store, a.s, { granted: true }, NOW + 61_000).catch(() => {});
  assert.deepEqual(await setConsent(store, a.s, { granted: false }, NOW + 61_000), { holdingsConsent: false });
  assert.equal(await hasConsent(store, a.s), false);
});

// ---------------------------------------------------------------- operator switch (finding 13)

function env(store: MemStore, extra: Record<string, unknown> = {}) {
  store.m.set("board:v2", JSON.stringify(assembleBoard({} as any, NOW, [])));
  return { BOARD: store, HOLDINGS_SOURCES: noSources, SIWS_SECRET: "test-secret-0123456789abcdef0123456789abcdef", ...extra } as any;
}
const call = (e: any, path: string, init: RequestInit = {}) => worker.fetch(new Request(`${ORIGIN}${path}`, init), e, {} as any);

test('review #13: HOLDINGS_LOOKUPS_PER_MIN="0" turns holdings reads off; junk keeps the default', async () => {
  for (const [value, status] of [["0", 429], ["off", 200], ["-1", 200], ["2", 200]] as const) {
    const store = mem();
    const a = await seedSession(store);
    const e = env(store, { HOLDINGS_LOOKUPS_PER_MIN: value });
    await call(e, "/v1/holdings/consent", { method: "POST", body: JSON.stringify({ granted: true }), headers: { ...a.auth, "content-type": "application/json" } });
    const r = await call(e, "/v1/holdings", { headers: a.auth });
    assert.equal(r.status, status, `HOLDINGS_LOOKUPS_PER_MIN=${value}`);
  }
});
