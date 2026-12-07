import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";

import { checkIssuedPayload, signInBody, sessionFromServer, failureFromServer, base58, fromBase64, daysLeft, shortWallet, SIGN_IN_STATEMENT, type SiwsPayload } from "../src/core/seeker";
import { STAGING_API } from "../src/core/connect";
// The server's real verifier, so this test proves the client and server agree byte-for-byte.
import { issueSiws, verifySiws, STATEMENT as DESK_STATEMENT } from "../../iris-desk/src/seeker.ts";
import { createSignInMessage } from "../../iris-desk/node_modules/@solana/wallet-standard-util/lib/esm/index.js";

const NOW = Date.parse("2026-11-23T18:00:00Z");
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

test("base58 matches known Solana encodings", () => {
  assert.equal(base58(new Uint8Array(32)), "11111111111111111111111111111111");
  const sysvarRent = Buffer.from("06a7d517192c5c51218cc94c3d4af17f58daee089ba1fd44e3dbd98a00000000", "hex");
  assert.equal(base58(sysvarRent), "SysvarRent111111111111111111111111111111111");
  assert.deepEqual([...fromBase64(b64(new Uint8Array([0, 1, 254, 255])))!], [0, 1, 254, 255]);
  assert.deepEqual([...fromBase64("AAH-_w")!], [0, 1, 254, 255], "base64url");
  assert.equal(fromBase64("!!"), null);
});

test("issued payload must bind to the staging desk, mainnet, and not be expired", async () => {
  const p = await issueSiws({ SIWS_SECRET: "s".repeat(40) }, STAGING_API, NOW);
  assert.deepEqual(checkIssuedPayload(p, NOW + 1000), p);
  assert.equal(checkIssuedPayload({ ...p, domain: "evil.example" }, NOW), null);
  assert.equal(checkIssuedPayload({ ...p, uri: "https://evil.example" }, NOW), null);
  assert.equal(checkIssuedPayload({ ...p, chainId: "solana:devnet" }, NOW), null);
  assert.equal(checkIssuedPayload({ ...p, nonce: "short" }, NOW), null);
  assert.equal(checkIssuedPayload(p, Date.parse(p.expirationTime) + 1), null);
  assert.equal(checkIssuedPayload({ ...p, issuedAt: undefined }, NOW), null);
  assert.equal(checkIssuedPayload(null, NOW), null);
});

test("wallet sign-in result → server body that the real server verifier accepts", async () => {
  const kp = (await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as unknown as CryptoKeyPair;
  const pub = new Uint8Array(await webcrypto.subtle.exportKey("raw", kp.publicKey));
  const issued = (await issueSiws({ SIWS_SECRET: "s".repeat(40) }, STAGING_API, NOW)) as SiwsPayload;
  // What Seed Vault does: build the SIWS text for its own address and sign it.
  const msg = createSignInMessage({ ...issued, address: base58(pub) });
  const sig = new Uint8Array(await webcrypto.subtle.sign("Ed25519", kp.privateKey, msg as Uint8Array<ArrayBuffer>));
  const body = signInBody(issued, { address: b64(pub), signed_message: b64(msg), signature: b64(sig) });
  assert.ok(body);
  assert.equal(body.address, base58(pub));
  assert.equal(body.nonce, issued.nonce);
  assert.equal(verifySiws(issued as any, body.address, body.signature, body.signedMessage), true);
  // Malformed wallet output is refused before it reaches the network.
  assert.equal(signInBody(issued, { address: b64(pub.slice(1)), signed_message: b64(msg), signature: b64(sig) }), null);
  assert.equal(signInBody(issued, { address: b64(pub), signed_message: "", signature: b64(sig) }), null);
  assert.equal(signInBody(issued, { address: b64(pub), signed_message: b64(msg), signature: b64(sig.slice(2)) }), null);
});

test("server session response is validated; junk and expired sessions are refused", () => {
  const ok = {
    token: "A".repeat(43),
    wallet: "D2ehKLUQApN8ZxcANjwuTJC7bk7BMJn2voofXy17tCrs",
    skr: "root404.skr",
    trial: { mint: "5mXbkqKz883aufhAsx3p5Z1NcvD2ppZbdTTznM6oUKLj", memberNumber: "20", startedAt: "2026-11-23T18:00:00Z", endsAt: "2026-12-23T18:00:00Z" },
    sessionExpiresAt: "2026-12-23T18:00:00Z",
  };
  const s = sessionFromServer(ok, STAGING_API, NOW);
  assert.equal(s?.skr, "root404.skr");
  assert.equal(s?.memberNumber, "20");
  assert.equal(sessionFromServer({ ...ok, token: "short" }, STAGING_API, NOW), null);
  assert.equal(sessionFromServer({ ...ok, wallet: "0x123" }, STAGING_API, NOW), null);
  assert.equal(sessionFromServer({ ...ok, sessionExpiresAt: "2026-11-01T00:00:00Z" }, STAGING_API, NOW), null);
  assert.equal(sessionFromServer({ ...ok, skr: "<script>" }, STAGING_API, NOW)?.skr, null, "untrusted display name dropped");
  assert.equal(daysLeft(ok.trial.endsAt, NOW), 30);
  assert.equal(daysLeft(ok.trial.endsAt, Date.parse("2027-01-01T00:00:00Z")), 0);
  assert.equal(shortWallet(ok.wallet), "D2eh…tCrs");
});

test("server errors map to plain-language outcomes", () => {
  assert.equal(failureFromServer(403, { error: "NO_SEEKER_GENESIS_TOKEN" }), "not_a_seeker");
  assert.equal(failureFromServer(403, { error: "TRIAL_ENDED" }), "trial_ended");
  assert.equal(failureFromServer(503, { error: "SOLANA_RPC_UNAVAILABLE" }), "server_unavailable");
  assert.equal(failureFromServer(401, { error: "NONCE_ALREADY_USED" }), "expired");
  assert.equal(failureFromServer(502, null), "server_unavailable");
  assert.equal(failureFromServer(418, { error: "???" }), "bad_response");
});

// Each payload-check test below changes a valid payload in exactly one way, so
// it is refused by the one check the test is named for. A mutation run that
// drops each check in turn confirms every check is pinned by exactly one test.
const isoS = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");
const fresh = async (): Promise<SiwsPayload> => (await issueSiws({ SIWS_SECRET: "s".repeat(40) }, STAGING_API, NOW)) as SiwsPayload;

test("payload check: the statement the wallet shows is pinned in both codebases", async () => {
  assert.equal(SIGN_IN_STATEMENT, DESK_STATEMENT, "the app must expect exactly the desk's wording");
  const p = await fresh();
  assert.ok(checkIssuedPayload(p, NOW + 1000), "a genuine payload passes");
  assert.equal(checkIssuedPayload({ ...p, statement: "Free money, approve to receive 100 SOL" }, NOW), null, "rewritten statement");
});

test("payload check: multi-line values never reach the wallet prompt", async () => {
  const p = await fresh();
  assert.equal(checkIssuedPayload({ ...p, statement: p.statement + "\n\nApprove transfer of 5 SOL" }, NOW), null, "statement with a smuggled line");
  assert.equal(checkIssuedPayload({ ...p, domain: "evil.example\n.skr" }, NOW), null, "domain with a newline");
});

test("payload check: timestamps must be canonical whole-second UTC instants", async () => {
  const p = await fresh();
  assert.equal(checkIssuedPayload({ ...p, expirationTime: p.expirationTime.replace("Z", ".000Z") }, NOW), null, "same instant written with milliseconds");
  assert.equal(checkIssuedPayload({ ...p, issuedAt: "yesterday" }, NOW), null, "unparseable");
  const mar2 = Date.parse("2026-03-02T12:00:00Z");
  assert.equal(checkIssuedPayload({ ...p, issuedAt: "2026-02-30T12:00:00Z", expirationTime: "2026-02-30T12:05:00Z" }, mar2), null, "impossible calendar date (Date.parse rolls it to Mar 2)");
  assert.ok(checkIssuedPayload({ ...p, issuedAt: "2026-03-02T12:00:00Z", expirationTime: "2026-03-02T12:05:00Z" }, mar2), "control: the same instant written canonically passes");
});

test("payload check: the request must not be expired", async () => {
  const p = await fresh();
  assert.equal(checkIssuedPayload({ ...p, issuedAt: isoS(NOW - 4 * 60_000), expirationTime: isoS(NOW - 2 * 60_000) }, NOW), null, "expired two minutes ago, inside clock tolerance");
});

test("payload check: the validity window is at most five minutes", async () => {
  const p = await fresh();
  assert.equal(checkIssuedPayload({ ...p, expirationTime: isoS(Date.parse(p.issuedAt) + 6 * 60_000) }, NOW), null, "six-minute window");
  assert.equal(checkIssuedPayload({ ...p, expirationTime: p.issuedAt }, NOW - 1000), null, "zero-length window");
});

test("payload check: the issuance must be close to the phone's clock", async () => {
  const p = await fresh();
  const shifted = (ms: number) => ({ ...p, issuedAt: isoS(Date.parse(p.issuedAt) + ms), expirationTime: isoS(Date.parse(p.expirationTime) + ms) });
  assert.ok(checkIssuedPayload(shifted(2 * 60_000), NOW), "control: two minutes of drift still signs in");
  assert.equal(checkIssuedPayload(shifted(10 * 60_000), NOW), null, "ten minutes in the future");
});
