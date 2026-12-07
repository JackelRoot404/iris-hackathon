import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";

import { createSignInMessage } from "@solana/wallet-standard-util";
import { getBase58Decoder } from "@solana/kit";

import { issueSiws, payloadFromNonce, signIn, sessionFor, verifySiws, SeekerError, SIWS_TTL_MS, type SeekerStore, type SgtLookup, type SiwsPayload } from "../src/seeker.ts";
import worker from "../src/worker.ts";
import { assembleBoard } from "../src/board.ts";

const ORIGIN = "https://iris-desk-staging.twigzzz28.workers.dev";
const ENV = { SIWS_SECRET: "test-secret-0123456789abcdef0123456789abcdef", SEEKER_TRIAL_DAYS: "30" };
const NOW = Date.parse("2026-11-23T18:00:00Z");
const MINT_A = "5mXbkqKz883aufhAsx3p5Z1NcvD2ppZbdTTznM6oUKLj";

function mem(): SeekerStore & { m: Map<string, string> } {
  const m = new Map<string, string>();
  return {
    m,
    get: async (k) => m.get(k) ?? null,
    put: async (k, v) => void m.set(k, v),
    putIfAbsent: async (k, v) => {
      if (!m.has(k)) m.set(k, v);
      return m.get(k)!;
    },
    putIfEquals: async (guard, expected, k, v) => {
      if (m.get(guard) !== expected) return false;
      m.set(k, v);
      return true;
    },
    deleteIfEquals: async (guard, expected, keys) => {
      if (m.get(guard) !== expected) return false;
      keys.forEach((key) => m.delete(key));
      return true;
    },
    increment: async (k) => {
      const n = Number(m.get(k) ?? "0") + 1;
      m.set(k, String(n));
      return n;
    },
    list: async (prefix, limit) => [...m.keys()].filter((k) => k.startsWith(prefix)).sort().slice(0, limit).map((k) => ({ key: k, value: m.get(k)! })),
    delete: async (keys) => void keys.forEach((k) => m.delete(k)),
  };
}

async function wallet() {
  const kp = (await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as unknown as CryptoKeyPair;
  const pub = new Uint8Array(await webcrypto.subtle.exportKey("raw", kp.publicKey));
  const address = getBase58Decoder().decode(pub);
  return {
    address,
    async sign(issued: SiwsPayload, as = address) {
      const signedMessage = createSignInMessage({ ...issued, address: as });
      const signature = new Uint8Array(await webcrypto.subtle.sign("Ed25519", kp.privateKey, signedMessage as Uint8Array<ArrayBuffer>));
      return { address: as, nonce: issued.nonce, signature: [...signature], signedMessage: [...signedMessage] };
    },
  };
}

const lookupWith = (mints: Record<string, string[]>, skr: string | null = null): SgtLookup & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    async sgtMints(w) {
      calls.push(w);
      return (mints[w] ?? []).map((mint, i) => ({ mint, memberNumber: String(20 + i) }));
    },
    async primarySkr() {
      return skr;
    },
  };
};

async function rejects(p: Promise<unknown>, code: string, status?: number) {
  await assert.rejects(p, (e: unknown) => {
    assert.ok(e instanceof SeekerError, `expected SeekerError, got ${e}`);
    assert.equal(e.code, code);
    if (status) assert.equal(e.status, status);
    return true;
  });
}

test("issued payload is server-pinned: mainnet, our domain, 5-minute expiry", async () => {
  const p = await issueSiws(ENV, ORIGIN, NOW);
  assert.equal(p.chainId, "solana:mainnet");
  assert.equal(p.domain, "iris-desk-staging.twigzzz28.workers.dev");
  assert.equal(p.uri, ORIGIN);
  assert.equal(Date.parse(p.expirationTime) - Date.parse(p.issuedAt), SIWS_TTL_MS);
  assert.match(p.nonce, /^[0-9a-f]{72}$/);
  assert.deepEqual(await payloadFromNonce(ENV, ORIGIN, p.nonce, NOW + 1000), p);
});

test("nonce: forged, other-origin, expired and future nonces are refused", async () => {
  const p = await issueSiws(ENV, ORIGIN, NOW);
  const flip = p.nonce.slice(0, 71) + (p.nonce.endsWith("0") ? "1" : "0");
  assert.equal(await payloadFromNonce(ENV, ORIGIN, flip, NOW), null);
  assert.equal(await payloadFromNonce(ENV, "https://evil.example", p.nonce, NOW), null);
  assert.equal(await payloadFromNonce({ ...ENV, SIWS_SECRET: "x".repeat(40) }, ORIGIN, p.nonce, NOW), null);
  assert.equal(await payloadFromNonce(ENV, ORIGIN, p.nonce, NOW + SIWS_TTL_MS + 1000), null);
  const future = await issueSiws(ENV, ORIGIN, NOW + 120_000);
  assert.equal(await payloadFromNonce(ENV, ORIGIN, future.nonce, NOW), null);
  for (const bad of [undefined, 42, "", "zz", p.nonce + "0"]) assert.equal(await payloadFromNonce(ENV, ORIGIN, bad, NOW), null);
});

test("sign-in refuses to run without a real secret", async () => {
  await rejects(issueSiws({}, ORIGIN, NOW), "SIGN_IN_NOT_CONFIGURED", 503);
  await rejects(issueSiws({ SIWS_SECRET: "short" }, ORIGIN, NOW), "SIGN_IN_NOT_CONFIGURED", 503);
});

test("happy path: Seeker holder gets a session, trial and .skr name", async () => {
  const w = await wallet();
  const store = mem();
  const lookup = lookupWith({ [w.address]: [MINT_A] }, "root404.skr");
  const p = await issueSiws(ENV, ORIGIN, NOW);
  const r = await signIn(ENV, store, lookup, ORIGIN, await w.sign(p), NOW + 2000);
  assert.equal(r.wallet, w.address);
  assert.equal(r.skr, "root404.skr");
  assert.equal(r.trial.mint, MINT_A);
  assert.equal(r.trial.endsAt, "2026-12-23T18:00:02Z");
  assert.match(r.token, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(lookup.calls, [w.address], "SGT looked up for the signed address only");
  const s = await sessionFor(store, `Bearer ${r.token}`, NOW + 5000);
  assert.equal(s?.wallet, w.address);
  assert.equal(s?.mint, MINT_A);
  // Token is stored only as a hash.
  assert.ok(![...store.m.keys(), ...store.m.values()].some((x) => x.includes(r.token)));
});

test("replay: the same signed nonce works once", async () => {
  const w = await wallet();
  const store = mem();
  const lookup = lookupWith({ [w.address]: [MINT_A] });
  const body = await w.sign(await issueSiws(ENV, ORIGIN, NOW));
  await signIn(ENV, store, lookup, ORIGIN, body, NOW + 1000);
  await rejects(signIn(ENV, store, lookup, ORIGIN, body, NOW + 2000), "NONCE_ALREADY_USED", 401);
});

test("someone else's Seeker address with my signature is refused (key comes from the address)", async () => {
  const me = await wallet();
  const victim = await wallet();
  const store = mem();
  const lookup = lookupWith({ [victim.address]: [MINT_A] });
  const p = await issueSiws(ENV, ORIGIN, NOW);
  // I sign a message that names the victim's address with my own key.
  const forged = await me.sign(p, victim.address);
  await rejects(signIn(ENV, store, lookup, ORIGIN, forged, NOW + 1000), "BAD_SIGNATURE", 401);
  assert.deepEqual(lookup.calls, [], "no RPC spent on a bad signature");
  assert.equal(store.m.size, 0, "a bad signature writes nothing");
});

test("tampered payload fields are refused", async () => {
  const w = await wallet();
  const p = await issueSiws(ENV, ORIGIN, NOW);
  for (const tweak of [{ domain: "evil.example" }, { chainId: "solana:devnet" }, { statement: "Free money" }, { expirationTime: "2030-01-01T00:00:00Z" }]) {
    const body = await w.sign({ ...p, ...tweak } as SiwsPayload);
    assert.equal(verifySiws(p, w.address, body.signature, body.signedMessage), false, JSON.stringify(tweak));
  }
  const good = await w.sign(p);
  assert.equal(verifySiws(p, w.address, good.signature, good.signedMessage), true);
  assert.equal(verifySiws(p, w.address, good.signature.slice(1), good.signedMessage), false);
  assert.equal(verifySiws(p, w.address, "nope", good.signedMessage), false);
  assert.equal(verifySiws(p, w.address, good.signature, [999]), false);
});

test("expired sign-in message is refused", async () => {
  const w = await wallet();
  const body = await w.sign(await issueSiws(ENV, ORIGIN, NOW));
  await rejects(signIn(ENV, mem(), lookupWith({ [w.address]: [MINT_A] }), ORIGIN, body, NOW + SIWS_TTL_MS + 5000), "NONCE_INVALID_OR_EXPIRED", 401);
});

test("no Seeker Genesis Token → 403, and an RPC outage is a 503 not a 'no'", async () => {
  const w = await wallet();
  await rejects(signIn(ENV, mem(), lookupWith({}), ORIGIN, await w.sign(await issueSiws(ENV, ORIGIN, NOW)), NOW + 1000), "NO_SEEKER_GENESIS_TOKEN", 403);
  const down: SgtLookup = { sgtMints: async () => Promise.reject(new Error("429")), primarySkr: async () => null };
  await rejects(signIn(ENV, mem(), down, ORIGIN, await w.sign(await issueSiws(ENV, ORIGIN, NOW)), NOW + 1000), "SOLANA_RPC_UNAVAILABLE", 503);
});

test(".skr lookup failure never blocks sign-in", async () => {
  const w = await wallet();
  const lookup: SgtLookup = { sgtMints: async () => [{ mint: MINT_A, memberNumber: "20" }], primarySkr: async () => Promise.reject(new Error("rpc")) };
  const r = await signIn(ENV, mem(), lookup, ORIGIN, await w.sign(await issueSiws(ENV, ORIGIN, NOW)), NOW + 1000);
  assert.equal(r.skr, null);
});

test("one trial per device: a new wallet holding the same SGT does not restart it, and it ends", async () => {
  const first = await wallet();
  const second = await wallet();
  const store = mem();
  const lookup = lookupWith({ [first.address]: [MINT_A], [second.address]: [MINT_A] });
  const r1 = await signIn(ENV, store, lookup, ORIGIN, await first.sign(await issueSiws(ENV, ORIGIN, NOW)), NOW + 1000);
  const later = NOW + 10 * 86_400_000;
  const r2 = await signIn(ENV, store, lookup, ORIGIN, await second.sign(await issueSiws(ENV, ORIGIN, later)), later + 1000);
  assert.equal(r2.trial.startedAt, r1.trial.startedAt);
  assert.equal(r2.trial.endsAt, r1.trial.endsAt);
  const after = NOW + 31 * 86_400_000;
  await rejects(signIn(ENV, store, lookup, ORIGIN, await first.sign(await issueSiws(ENV, ORIGIN, after)), after + 1000), "TRIAL_ENDED", 403);
  // The earlier session dies with the trial.
  assert.equal(await sessionFor(store, `Bearer ${r1.token}`, after), null);
});

test("session lookup rejects junk and unknown tokens", async () => {
  const store = mem();
  for (const h of [null, "", "Bearer", "Basic abc", "Bearer short", `Bearer ${"a".repeat(43)}`]) assert.equal(await sessionFor(store, h, NOW), null);
});

// ---------------------------------------------------------------- HTTP

function env(extra: Record<string, unknown> = {}) {
  const store = mem();
  const board = JSON.stringify(assembleBoard({} as any, NOW, []));
  store.m.set("board:v2", board);
  return { store, env: { BOARD: store, ...ENV, ...extra } as any };
}

const call = (e: any, path: string, init: RequestInit = {}) => worker.fetch(new Request(`${ORIGIN}${path}`, init), e, {} as any);

test("HTTP: nonce → sign-in → board with the session token; session info endpoint", async () => {
  const w = await wallet();
  const { env: e, store } = env();
  e.SEEKER_LOOKUP = lookupWith({ [w.address]: [MINT_A] }, "root404.skr");

  const n = await call(e, "/v1/auth/nonce", { method: "POST" });
  assert.equal(n.status, 200);
  assert.equal(n.headers.get("cache-control"), "no-store");
  const issued = (await n.json()) as SiwsPayload;
  assert.equal(store.m.size, 1, "issuing a nonce writes nothing");

  const body = JSON.stringify(await w.sign(issued));
  const s = await call(e, "/v1/auth/seeker", { method: "POST", body, headers: { "content-type": "application/json" } });
  assert.equal(s.status, 200, await s.clone().text());
  const res = (await s.json()) as any;
  assert.equal(res.skr, "root404.skr");
  assert.equal(res.trial.mint, MINT_A);

  const b = await call(e, "/v1/board", { headers: { authorization: `Bearer ${res.token}` } });
  assert.equal(b.status, 200);
  const me = await call(e, "/v1/me", { headers: { authorization: `Bearer ${res.token}` } });
  assert.equal(me.status, 200);
  const meBody = (await me.json()) as any;
  assert.equal(meBody.wallet, w.address);
  assert.equal(meBody.access, "seeker_trial");

  // Replaying the same sign-in is refused.
  const again = await call(e, "/v1/auth/seeker", { method: "POST", body, headers: { "content-type": "application/json" } });
  assert.equal(again.status, 401);
  assert.equal(((await again.json()) as any).error, "NONCE_ALREADY_USED");
});

test("HTTP: sign-in errors are JSON with the right status; oversized and wrong-method requests refused", async () => {
  const { env: e } = env();
  e.SEEKER_LOOKUP = lookupWith({});
  const bad = await call(e, "/v1/auth/seeker", { method: "POST", body: "not json", headers: { "content-type": "application/json" } });
  assert.equal(bad.status, 400);
  const big = await call(e, "/v1/auth/seeker", { method: "POST", body: "x".repeat(20_000), headers: { "content-type": "application/json" } });
  assert.equal(big.status, 413);
  assert.equal((await call(e, "/v1/auth/nonce")).status, 405);
  assert.equal((await call(e, "/v1/me")).status, 401);
  const { env: off } = env({ SIWS_SECRET: undefined });
  assert.equal((await call(off, "/v1/auth/nonce", { method: "POST" })).status, 503);
});

test("HTTP: tester bearer tokens keep working alongside Seeker sessions", async () => {
  const { sha256Hex } = await import("../src/auth.ts");
  const tok = "iris_test_tok_abcdefghijklmnopqrstuvwxyz012345";
  const { env: e } = env({ TESTER_TOKEN_HASHES: await sha256Hex(tok) });
  assert.equal((await call(e, "/v1/board", { headers: { authorization: `Bearer ${tok}` } })).status, 200);
  const me = (await (await call(e, "/v1/me", { headers: { authorization: `Bearer ${tok}` } })).json()) as any;
  assert.equal(me.access, "tester");
});

test("HTTP: the 11th sign-in from one address in a minute is refused before any work", async () => {
  const w = await wallet();
  const { env: e } = env();
  const lookup = lookupWith({ [w.address]: [MINT_A] });
  e.SEEKER_LOOKUP = lookup;
  const ip = { "content-type": "application/json", "cf-connecting-ip": "198.51.100.7" };

  // Ten genuine sign-ins, each with its own fresh nonce from the worker.
  for (let i = 0; i < 10; i += 1) {
    const issued = (await (await call(e, "/v1/auth/nonce", { method: "POST" })).json()) as any;
    const body = JSON.stringify(await w.sign(issued));
    const r = await call(e, "/v1/auth/seeker", { method: "POST", body, headers: ip });
    assert.equal(r.status, 200, `sign-in ${i}: ${await r.clone().text()}`);
  }
  assert.equal(lookup.calls.length, 10, "each sign-in spent exactly one token lookup");

  // The eleventh, with the last body repeated, never reaches the signature check.
  const issued = (await (await call(e, "/v1/auth/nonce", { method: "POST" })).json()) as any;
  const blocked = await call(e, "/v1/auth/seeker", { method: "POST", body: JSON.stringify(await w.sign(issued)), headers: ip });
  assert.equal(blocked.status, 429);
  assert.equal(((await blocked.json()) as any).error, "RATE_LIMITED");
  assert.equal(lookup.calls.length, 10, "the blocked call cost no token lookup");

  // A different address has its own window.
  const { env: e2 } = env();
  const other = lookupWith({ [w.address]: [MINT_A] });
  e2.SEEKER_LOOKUP = other;
  const issued2 = (await (await call(e2, "/v1/auth/nonce", { method: "POST" })).json()) as any;
  const fresh = await call(e2, "/v1/auth/seeker", { method: "POST", body: JSON.stringify(await w.sign(issued2)), headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.8" } });
  assert.equal(fresh.status, 200, await fresh.clone().text());
});
