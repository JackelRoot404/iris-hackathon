import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";

import { createSignInMessage } from "@solana/wallet-standard-util";
import { getBase58Decoder } from "@solana/kit";

import { issueSiws, signIn, SeekerError, type SeekerStore, type SgtLookup, type SiwsPayload } from "../src/seeker.ts";
import { mismatchField, networkPrefix, rateKey, rateLimit, sessionFor, sweep, SWEEP_KEY, usedNonceKey } from "../src/seeker.ts";
import worker from "../src/worker.ts";
import { assembleBoard } from "../src/board.ts";

function env(extra: Record<string, unknown> = {}) {
  const store = mem();
  store.m.set("board:v2", JSON.stringify(assembleBoard({} as any, NOW, [])));
  return { store, env: { BOARD: store, ...ENV, ...extra } as any };
}
const call = (e: any, path: string, init: RequestInit = {}) => worker.fetch(new Request(`${ORIGIN}${path}`, init), e, {} as any);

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
    list: async (prefix: string, limit: number) =>
      [...m.keys()]
        .filter((k) => k.startsWith(prefix))
        .sort()
        .slice(0, limit)
        .map((k) => ({ key: k, value: m.get(k)! })),
    delete: async (keys: string[]) => keys.forEach((k) => m.delete(k)),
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

const lookupWith = (mints: Record<string, string[]>): SgtLookup & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    async sgtMints(w) {
      calls.push(w);
      return (mints[w] ?? []).map((mint, i) => ({ mint, memberNumber: String(20 + i) }));
    },
    async primarySkr() {
      return null;
    },
  };
};

// One signed nonce, one lookup: replaying it (later, or from another Worker
// isolate with no shared memory) must hit the stored marker, and a throwaway
// key's marker must expire and be swept.
test("a wallet without an SGT leaves only a self-expiring nonce marker, and its replay costs nothing", async () => {
  const w = await wallet();
  const store = mem();
  const lookup = lookupWith({});
  const signed = await w.sign(await issueSiws(ENV, ORIGIN, NOW));
  await assert.rejects(signIn(ENV, store, lookup, ORIGIN, signed, NOW + 1000), (e: unknown) => (e as SeekerError).code === "NO_SEEKER_GENESIS_TOKEN");
  assert.deepEqual([...store.m.keys()], [usedNonceKey(signed.nonce)]);
  // Replay four minutes later (a different clock, as a fresh isolate would see it).
  await assert.rejects(signIn(ENV, store, lookup, ORIGIN, signed, NOW + 240_000), (e: unknown) => (e as SeekerError).code === "NONCE_ALREADY_USED");
  assert.equal(lookup.calls.length, 1, "the replay never reached the RPC");
  // After two nonce lifetimes the marker is swept.
  assert.equal(await sweep(store, NOW + 2 * 300_000 + 1000), 1);
  assert.deepEqual([...store.m.keys()], [SWEEP_KEY]);
});

test("replay of a successful sign-in is refused at any later time", async () => {
  const w = await wallet();
  const store = mem();
  const lookup = lookupWith({ [w.address]: [MINT_A] });
  const signed = await w.sign(await issueSiws(ENV, ORIGIN, NOW));
  const first = await signIn(ENV, store, lookup, ORIGIN, signed, NOW + 1000);
  assert.ok(first.token);
  for (const later of [NOW + 2000, NOW + 61_000, NOW + 299_000]) {
    await assert.rejects(signIn(ENV, store, lookup, ORIGIN, signed, later), (e: unknown) => (e as SeekerError).code === "NONCE_ALREADY_USED", `replay at +${later - NOW}ms`);
  }
  assert.equal(lookup.calls.length, 1);
  const { sha256Hex } = await import("../src/auth.ts");
  assert.deepEqual([...store.m.keys()].sort(), [`current:${MINT_A}`, `session:${await sha256Hex(first.token)}`, usedNonceKey(signed.nonce), `trial:${MINT_A}`].sort());
});

test("the used-nonce key is a pure function of the nonce", async () => {
  const p = await issueSiws(ENV, ORIGIN, NOW);
  assert.equal(usedNonceKey(p.nonce), usedNonceKey(p.nonce));
  const expiresSec = parseInt(usedNonceKey(p.nonce).slice("siws:used:".length, "siws:used:".length + 8), 16);
  assert.equal(expiresSec * 1000, Math.floor(NOW / 1000) * 1000 + 600_000);
});

test("rate limit: per-IP fixed minute window, and the failure itself is counted", async () => {
  const store = mem();
  const ip = "203.0.113.9";
  for (let i = 0; i < 10; i += 1) assert.equal(await rateLimit(store, "signin", ip, NOW + i), true, `call ${i}`);
  assert.equal(await rateLimit(store, "signin", ip, NOW + 10), false);
  assert.equal(await rateLimit(store, "signin", "203.0.113.10", NOW + 10), true, "a different IP has its own window");
  assert.equal(await rateLimit(store, "signin", ip, NOW + 61_000), true, "the next minute opens a fresh window");
  assert.equal(await rateLimit(store, "nonce", ip, NOW + 61_000), true, "buckets are independent");
});

test("sweep deletes expired markers and sessions, keeps live ones, and is bounded", async () => {
  const store = mem();
  const { sha256Hex } = await import("../src/auth.ts");
  const markerKey = (expiresMs: number, nonce: string) => `siws:used:${Math.floor(expiresMs / 1000).toString(16).padStart(8, "0")}${nonce}`;
  const staleMarker = markerKey(NOW - 60_000, "a".repeat(72));
  const liveMarker = markerKey(NOW + 600_000, "b".repeat(72));
  const deadSession = `session:${await sha256Hex("a".repeat(43))}`;
  const liveSession = `session:${await sha256Hex("b".repeat(43))}`;
  store.m.set(staleMarker, "{}");
  store.m.set(liveMarker, "{}");
  store.m.set(deadSession, JSON.stringify({ expiresAt: new Date(NOW - 1000).toISOString() }));
  store.m.set(liveSession, JSON.stringify({ expiresAt: new Date(NOW + 86_400_000).toISOString() }));
  store.m.set("board:v2", "{}");
  const deleted = await sweep(store, NOW);
  assert.equal(deleted, 2);
  assert.deepEqual([...store.m.keys()].sort(), [SWEEP_KEY, liveMarker, liveSession, "board:v2"].sort());
  // Bounded: a huge backlog is worked off a slice at a time.
  for (let i = 0; i < 250; i += 1) store.m.set(`session:${(await sha256Hex(`dead${i}${"x".repeat(40)}`))}`, JSON.stringify({ expiresAt: new Date(NOW - 1000).toISOString() }));
  assert.equal(await sweep(store, NOW + 61_000), 100);
  assert.equal(store.m.size, 250 - 100 + 4, "one bounded slice per call: 250 dead, 100 gone, 4 live rows");
  assert.equal(await sweep(store, NOW + 122_000), 100);
  assert.equal(await sweep(store, NOW + 183_000), 50);
  assert.equal(await sweep(store, NOW + 244_000), 0, "only the live rows remain");
  assert.ok(store.m.has(SWEEP_KEY), "sweep writes its own marker of last run");
  assert.deepEqual([...store.m.keys()].sort(), [SWEEP_KEY, liveMarker, liveSession, "board:v2"].sort());
});

test("sweep runs at most once a minute, however busy the desk is", async () => {
  const store = mem();
  store.m.set("session:dead", JSON.stringify({ expiresAt: new Date(NOW - 1000).toISOString() }));
  assert.equal(await sweep(store, NOW), 1);
  store.m.set("session:dead2", JSON.stringify({ expiresAt: new Date(NOW - 1000).toISOString() }));
  assert.equal(await sweep(store, NOW + 30_000), 0, "too soon");
  assert.equal(await sweep(store, NOW + 61_000), 1);
});

test("mismatch diagnostics name the field that disagreed, using the verifier's own parser", async () => {
  const w = await wallet();
  const p = await issueSiws(ENV, ORIGIN, NOW);
  const cases: [Record<string, string>, string][] = [
    [{ domain: "evil.example" }, "domain"],
    [{ uri: "https://evil.example" }, "uri"],
    [{ chainId: "solana:devnet" }, "chainId"],
    [{ statement: "Free money" }, "statement"],
    [{ expirationTime: "2030-01-01T00:00:00Z" }, "expirationTime"],
  ];
  for (const [tweak, field] of cases) {
    const body = await w.sign({ ...p, ...tweak } as SiwsPayload);
    assert.equal(mismatchField(p, body.signedMessage), field, JSON.stringify(tweak));
  }
  const good = await w.sign(p);
  assert.equal(mismatchField(p, good.signedMessage), "signature", "fields agree, so only the signature can be wrong");
  assert.equal(mismatchField(p, [...new TextEncoder().encode("hello")]), "unparseable");
  assert.equal(mismatchField(p, "nope"), "unreadable");
});

test("concurrent redemptions of one signed nonce in the same millisecond: exactly one wins", async () => {
  const w = await wallet();
  const store = mem();
  const lookup = lookupWith({ [w.address]: [MINT_A] });
  const signed = await w.sign(await issueSiws(ENV, ORIGIN, NOW));
  // Same body, same clock, fired together: the Workers runtime only advances
  // Date.now() on I/O, so a burst really can share one millisecond.
  const results = await Promise.allSettled([1, 2, 3, 4].map(() => signIn(ENV, store, lookup, ORIGIN, signed, NOW + 1000)));
  const won = results.filter((r) => r.status === "fulfilled");
  assert.equal(won.length, 1, `exactly one redemption should win, got ${won.length}`);
  for (const r of results) if (r.status === "rejected") assert.equal((r.reason as SeekerError).code, "NONCE_ALREADY_USED");
  assert.equal(lookup.calls.length, 1, "one lookup, however many callers");
  const sessions = [...store.m.keys()].filter((k) => k.startsWith("session:"));
  assert.equal(sessions.length, 1, "one session row, and it is the current one");
  assert.equal(store.m.get(`current:${MINT_A}`), sessions[0].slice("session:".length));
});

test("a session is live only while it is the current session for its device", async () => {
  const w = await wallet();
  const store = mem();
  const lookup = lookupWith({ [w.address]: [MINT_A] });
  const first = await signIn(ENV, store, lookup, ORIGIN, await w.sign(await issueSiws(ENV, ORIGIN, NOW)), NOW + 1000);
  assert.ok(await sessionFor(store, `Bearer ${first.token}`, NOW + 2000));
  // An orphan (a session row that is no longer current) is refused even before it expires.
  store.m.set(`current:${MINT_A}`, "0".repeat(64));
  assert.equal(await sessionFor(store, `Bearer ${first.token}`, NOW + 2000), null);
  // The genuinely current one still works.
  const { sha256Hex } = await import("../src/auth.ts");
  store.m.set(`current:${MINT_A}`, await sha256Hex(first.token));
  assert.ok(await sessionFor(store, `Bearer ${first.token}`, NOW + 2000));
});

test("limits are counted per IPv6 /64, not per address", () => {
  assert.equal(networkPrefix("203.0.113.7"), "203.0.113.7");
  const a = networkPrefix("2001:db8::1");
  const b = networkPrefix("2001:db8:0:0:abcd:1234:5678:9abc");
  assert.equal(a, "2001:0db8:0000:0000::/64");
  assert.equal(a, b, "compressed and full forms of one /64 must agree");
  assert.notEqual(a, networkPrefix("2001:db8:0:1::1"));
  assert.equal(networkPrefix("fe80::1%eth0"), "fe80:0000:0000:0000::/64");
  assert.match(rateKey("signin", "x", NOW), /^rate:\d{9}:signin:x$/);
  assert.ok(rateKey("signin", "x", Date.parse("2026-11-23T18:01:00Z")) > rateKey("signin", "x", Date.parse("2026-11-23T18:00:00Z")), "later minutes sort later, whatever the bucket");
});

test("an oversized signed message is refused before anything parses it", async () => {
  const w = await wallet();
  const issued = await issueSiws(ENV, ORIGIN, NOW);
  const good = await w.sign(issued);
  const padded = { ...good, signedMessage: [...good.signedMessage, ...new Array(2000 - good.signedMessage.length).fill(10)] };
  await assert.rejects(signIn(ENV, mem(), lookupWith({ [w.address]: [MINT_A] }), ORIGIN, padded, NOW + 1000), (e: unknown) => (e as SeekerError).code === "BAD_SIGNATURE");
  assert.equal(mismatchField(issued, padded.signedMessage), "unreadable", "the diagnostic does not parse it either");
});

test("HTTP: a global lookup budget caps Solana spend however many callers appear", async () => {
  const w = await wallet();
  const { env: e } = env({ SEEKER_LOOKUPS_PER_MIN: "2" });
  const lookup = lookupWith({});
  e.SEEKER_LOOKUP = lookup;
  const one = async (n: number) => {
    const issued = (await (await call(e, "/v1/auth/nonce", { method: "POST" })).json()) as any;
    return call(e, "/v1/auth/seeker", { method: "POST", body: JSON.stringify(await w.sign(issued)), headers: { "content-type": "application/json", "cf-connecting-ip": `198.51.100.${n}` } });
  };
  assert.equal((await one(1)).status, 403, "first caller gets a real answer");
  assert.equal((await one(2)).status, 403);
  const third = await one(3);
  assert.equal(third.status, 429, "the third distinct caller is capped");
  assert.equal(((await third.json()) as any).error, "RATE_LIMITED");
  assert.equal(lookup.calls.length, 2, "the capped caller cost no Solana lookup");
});

test("HTTP: a chunked body with no content-length is refused while being read", async () => {
  const { env: e } = env();
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(new Uint8Array(10_000).fill(120));
      c.enqueue(new Uint8Array(10_000).fill(120));
      c.close();
    },
  });
  const req = new Request(`${ORIGIN}/v1/auth/seeker`, { method: "POST", body: stream, duplex: "half" } as RequestInit & { duplex: string });
  assert.equal(req.headers.get("content-length"), null, "the request really has no content-length");
  const r = await worker.fetch(req, e, {} as any);
  assert.equal(r.status, 413);
});
