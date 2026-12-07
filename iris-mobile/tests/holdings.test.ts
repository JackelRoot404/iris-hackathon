import { test } from "node:test";
import assert from "node:assert/strict";

import {
  amountLabel,
  displayName,
  flagLabel,
  HOLDING_FLAGS,
  HOLDINGS_FAILURE_TEXT,
  holdingsFailure,
  offerKey,
  parseHoldings,
  shouldOfferHoldings,
  usdLabel,
  type Holding,
} from "../src/core/holdings";

const NOW = Date.parse("2026-11-23T22:00:00Z");
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SOL = "So11111111111111111111111111111111111111112";
const ODD = "Lure1111111111111111111111111111111111111111";

const row = (over: Record<string, unknown> = {}) => ({
  id: USDC,
  mint: USDC,
  symbol: "USDC",
  name: "USD Coin",
  known: true,
  native: false,
  amount: "125.5",
  priceUsd: 1,
  valueUsd: 125.5,
  change24hPct: 0.01,
  liquidityUsd: 2_261_485,
  transferFeeBps: null,
  sourceUrl: "https://dexscreener.com/solana/abc",
  flags: [],
  ...over,
});

const report = (holdings: unknown[], over: Record<string, unknown> = {}) => ({
  kind: "iris_holdings",
  schemaVersion: 1,
  environment: "staging",
  observedAt: "2026-11-23T21:59:00Z",
  slot: 1,
  totalValueUsd: 999_999,
  priceFloorUsd: 50_000,
  counts: { listed: 99, priced: 99, collectibles: 2, notAnalyzed: 5 },
  holdings,
  sources: [
    { source: "solana", ok: true, observedAt: "2026-11-23T21:59:00Z" },
    { source: "dexscreener", ok: true, observedAt: "2026-11-23T21:59:00Z" },
  ],
  ...over,
});

test("a report parses, and the total and counts are recomputed from the rows the app will show", () => {
  const native = row({ id: "native", mint: SOL, symbol: "SOL", name: "Solana", native: true, amount: "2.5", priceUsd: 140, valueUsd: 350 });
  const r = parseHoldings(report([row(), native, row({ id: ODD, mint: ODD, known: false, priceUsd: null, valueUsd: null, flags: ["no_price"] })]), NOW)!;
  assert.ok(r);
  assert.equal(r.totalValueUsd, 475.5, "the desk's claimed 999,999 is ignored");
  assert.deepEqual(r.counts, { listed: 3, priced: 2, collectibles: 2, notAnalyzed: 5 });
  assert.equal(r.pricesOk, true);
  assert.equal(r.observedAtMs, Date.parse("2026-11-23T21:59:00Z"));
  assert.equal(parseHoldings(report([]), NOW)!.totalValueUsd, null, "nothing priced: no total, not $0");
});

test("anything that isn't this exact contract is refused whole", () => {
  assert.equal(parseHoldings(null, NOW), null);
  assert.equal(parseHoldings(report([row()], { kind: "iris_board" }), NOW), null);
  assert.equal(parseHoldings(report([row()], { schemaVersion: 2 }), NOW), null);
  assert.equal(parseHoldings(report([row()], { environment: "production" }), NOW), null);
  assert.equal(parseHoldings(report([row()], { observedAt: "2026-11-23T22:05:00Z" }), NOW), null, "from the future");
  assert.equal(parseHoldings(report([row()], { observedAt: "yesterday" }), NOW), null);
  assert.equal(parseHoldings(report("nope" as any), NOW), null);
});

test("bad rows are dropped one by one; the rest of the report survives", () => {
  const r = parseHoldings(
    report([
      row(),
      row({ id: "x", mint: "not a mint" }),
      row({ id: ODD, mint: USDC }),
      row({ amount: "1e9" }),
      row({ amount: "-5" }),
      row({ id: "native", mint: SOL, native: false }),
      row(), // duplicate id
      "junk",
    ]),
    NOW,
  )!;
  assert.deepEqual(r.holdings.map((h) => h.id), [USDC]);
});

test("a zero or negative price is a placeholder, never a price; a value needs a price", () => {
  const r = parseHoldings(report([row({ priceUsd: 0, valueUsd: 0 }), row({ id: SOL, mint: SOL, priceUsd: null, valueUsd: 12 }), row({ id: ODD, mint: ODD, priceUsd: -1, valueUsd: 5 })]), NOW)!;
  for (const h of r.holdings) {
    assert.equal(h.priceUsd, null);
    assert.equal(h.valueUsd, null);
  }
  assert.equal(r.totalValueUsd, null);
});

test("names: a lure-flagged row never shows its name; hidden characters are stripped; unknown flags dropped", () => {
  const r = parseHoldings(
    report([
      row({ id: ODD, mint: ODD, known: false, symbol: "CLAIM", name: "visit evil.example", flags: ["unsafe_name", "rocket_emoji"] }),
      row({ symbol: "U\u200bSD\u202eC", name: "  USD\n Coin  " }),
    ]),
    NOW,
  )!;
  const lure = r.holdings.find((h) => h.id === ODD)!;
  assert.deepEqual([lure.symbol, lure.name, lure.flags], [null, null, ["unsafe_name"]]);
  const usdc = r.holdings.find((h) => h.id === USDC)!;
  assert.deepEqual([usdc.symbol, usdc.name], ["USDC", "USD Coin"]);
  const long = parseHoldings(report([row({ name: "x".repeat(500) })]), NOW)!;
  assert.equal(long.holdings[0].name!.length, 32);
});

test("source links: only https dexscreener.com", () => {
  for (const [url, ok] of [
    ["https://dexscreener.com/solana/abc", true],
    ["http://dexscreener.com/solana/abc", false],
    ["https://dexscreener.com.evil.example/x", false],
    ["https://evil.example/https://dexscreener.com/", false],
    ["javascript:alert(1)", false],
  ] as const) {
    assert.equal(parseHoldings(report([row({ sourceUrl: url })]), NOW)!.holdings[0].sourceUrl, ok ? url : null, url);
  }
});

test("prices down: the report still parses, flagged as such", () => {
  const r = parseHoldings(report([row({ priceUsd: null, valueUsd: null })], { sources: [{ source: "solana", ok: true }, { source: "dexscreener", ok: false, error: "UPSTREAM_UNAVAILABLE" }] }), NOW)!;
  assert.equal(r.pricesOk, false);
  assert.equal(r.holdings[0].amount, "125.5");
});

test("every flag has wording; the scam tells read as warnings in plain words", () => {
  for (const f of HOLDING_FLAGS) {
    const l = flagLabel(f, { transferFeeBps: 250 });
    assert.ok(l.short.length > 0 && l.short.length <= 18, `${f}: short label fits a chip`);
    assert.ok(l.long.length > 10, `${f}: has an explanation`);
  }
  assert.equal(flagLabel("transfer_fee", { transferFeeBps: 250 }).short, "Fee 2.5%");
  assert.equal(flagLabel("transfer_fee", { transferFeeBps: null }).short, "Transfer fee");
  assert.equal(flagLabel("unsafe_name", { transferFeeBps: null }).tone, "bad");
  assert.equal(flagLabel("permanent_delegate", { transferFeeBps: null }).tone, "bad");
  assert.equal(flagLabel("thin_liquidity", { transferFeeBps: null }).tone, "warn");
});

test("server errors map to plain messages; nothing unknown leaks through", () => {
  assert.equal(holdingsFailure(403, { error: "HOLDINGS_CONSENT_REQUIRED" }), "consent_required");
  assert.equal(holdingsFailure(429, { error: "RATE_LIMITED" }), "rate_limited");
  assert.equal(holdingsFailure(503, { error: "SOLANA_RPC_UNAVAILABLE" }), "chain_unavailable");
  assert.equal(holdingsFailure(422, { error: "WALLET_TOO_LARGE" }), "wallet_too_large");
  assert.equal(holdingsFailure(401, null), "unauthorized");
  assert.equal(holdingsFailure(500, { error: "INTERNAL" }), "chain_unavailable");
  assert.equal(holdingsFailure(418, { error: "<script>" }), "bad_response");
  for (const text of Object.values(HOLDINGS_FAILURE_TEXT)) assert.ok(text.length > 0);
});

test("amounts and values read cleanly at every size", () => {
  assert.equal(amountLabel("125.5"), "125.5");
  assert.equal(amountLabel("1234.5678"), "1,234.57");
  assert.equal(amountLabel("100000000"), "100.00M");
  assert.equal(amountLabel("2500000000000"), "2.50T");
  assert.equal(amountLabel("0.000005"), "0.000005");
  assert.equal(amountLabel("0.00000001"), "<0.000001");
  assert.equal(amountLabel("0.123456789"), "0.1235");
  assert.equal(usdLabel(null), "\u2014");
  assert.equal(usdLabel(1234.5), "$1,234.50");
  assert.equal(usdLabel(0.5), "$0.50");
  assert.equal(usdLabel(0.001), "<$0.01");
});

test("display names: a hidden name shows the mint's short form, never the lure", () => {
  const base: Holding = { ...(row() as any), flags: [] };
  assert.deepEqual(displayName({ ...base, flags: ["unsafe_name"], symbol: null, name: null, mint: ODD, known: false }), { title: "Hidden name", subtitle: "Unknown token \u00b7 Lure\u20261111" });
  assert.deepEqual(displayName({ ...base, id: "native", native: true, symbol: "SOL", name: "Solana" }), { title: "SOL", subtitle: "Solana (native balance)" });
  assert.deepEqual(displayName(base), { title: "USDC", subtitle: "USD Coin" });
  assert.deepEqual(displayName({ ...base, known: false, symbol: "MOODENG", name: "Moo Deng" }), { title: "MOODENG", subtitle: "Unknown token \u00b7 Moo Deng" });
  assert.deepEqual(displayName({ ...base, known: false, symbol: null, name: null, mint: ODD }), { title: "Lure\u20261111", subtitle: "Unknown token" });
});

test("first-connect offer: asked once per sign-in, never when already on or unknown, again after a fresh sign-in", () => {
  const s = { wallet: "9yA3xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx1jq2", sessionExpiresAt: "2026-12-23T19:48:00Z" };
  assert.equal(shouldOfferHoldings(s, false, null), true, "signed in, off, never asked");
  assert.equal(shouldOfferHoldings(s, false, offerKey(s)), false, "\u201cNot now\u201d is remembered for this sign-in");
  assert.equal(shouldOfferHoldings(s, true, null), false, "already on");
  assert.equal(shouldOfferHoldings(s, null, null), false, "consent unknown (offline): don't nag");
  assert.equal(shouldOfferHoldings(undefined, false, null), false, "tester or signed out");
  const again = { ...s, sessionExpiresAt: "2026-12-24T08:00:00Z" };
  assert.equal(shouldOfferHoldings(again, false, offerKey(s)), true, "a new sign-in asks again");
  // The default 30-day trial makes sessionExpiresAt identical across sign-ins,
  // so the sign-in time is what tells them apart.
  const second = { ...s, signedInAt: "2026-11-23T19:49:00Z" };
  assert.notEqual(offerKey(second), offerKey(s), "two sign-ins of one wallet are different offers");
  assert.equal(shouldOfferHoldings(second, false, offerKey(s)), true, "the newer sign-in is asked again");
  assert.equal(shouldOfferHoldings(second, false, offerKey(second)), false, "and only once");
});

test("defence in depth: every hidden character range the desk strips is stripped here too", () => {
  // One range per entry. The app used to write the four astral ranges outside
  // the character class, where "\u{E0000}-\u{E007F}" is not a range at all;
  // names carrying them were then refused rather than cleaned, so the app and
  // the desk disagreed about the same name.
  const marks = [
    ["\u0000", "C0 control"],
    ["\u00ad", "soft hyphen"],
    ["\u0301", "combining acute"],
    ["\u0332", "combining underline"],
    ["\u0483", "Cyrillic combining"],
    ["\u061c", "Arabic letter mark"],
    ["\u17b4", "Khmer vowel inherent"],
    ["\u180b", "Mongolian free variation selector"],
    ["\u200b", "zero-width space"],
    ["\u202e", "right-to-left override"],
    ["\u2060", "word joiner"],
    ["\u20d0", "combining left harpoon"],
    ["\ufe0f", "variation selector 16"],
    ["\u{e0041}", "TAG latin capital A"],
    ["\u{e0100}", "variation selector supplement"],
    ["\u{1bca0}", "shorthand format letter"],
    ["\u{1d173}", "musical symbol begin beam"],
    ["\ufff0", "unassigned special"],
  ] as const;
  for (const [ch, label] of marks) {
    const h = parseHoldings(report([row({ known: false, symbol: "MOO" + ch + "DENG", name: "Moo" + ch + " Deng" })]), NOW)!.holdings[0];
    assert.deepEqual([h.symbol, h.name], ["MOODENG", "Moo Deng"], label);
    // The same characters cannot hide a plain-ASCII lure from the allowlist.
    const lure = parseHoldings(report([row({ known: false, symbol: "JUP", name: "Cl" + ch + "aim 500 USDC" })]), NOW)!.holdings[0];
    assert.equal(lure.name, null, label);
  }
});

test("defence in depth: a lure or link the desk should never have sent is withheld, not rendered", () => {
  const bad = [
    { symbol: "USDC", name: "Claim 500 USDC at jupdrop.com" },
    { symbol: "JUP", name: "You were airdropped 500 JUP" },
    { symbol: "DROP.SBS", name: "Reward voucher" },
    { symbol: "SOL", name: "\u0421laim 500 USDC" }, // look-alike script
    { symbol: "JUP", name: "jupdrop\u3002sbs" },
  ];
  for (const b of bad) {
    const h = parseHoldings(report([row({ known: false, ...b })]), NOW)!.holdings[0];
    assert.equal(h.symbol, null, JSON.stringify(b));
    assert.equal(h.name, null, JSON.stringify(b));
    assert.ok(h.flags.includes("unsafe_name"), JSON.stringify(b));
  }
  // An ordinary unknown token still shows, and a long name is cut, not refused.
  const ok = parseHoldings(report([row({ known: false, symbol: "MOODENG", name: "Moo Deng" })]), NOW)!.holdings[0];
  assert.deepEqual([ok.symbol, ok.name], ["MOODENG", "Moo Deng"]);
});
