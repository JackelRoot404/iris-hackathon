import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";

import { createSignInMessage } from "@solana/wallet-standard-util";
import { getBase58Decoder } from "@solana/kit";

import {
  addDecimal,
  assembleHoldings,
  checkName,
  consentKey,
  dexPriceReader,
  fallbackMints,
  hasConsent,
  holdingsFor,
  HOLDINGS_PER_MIN,
  KNOWN_TOKENS,
  MAX_ANALYZED,
  parseMintAccounts,
  parseTokenAccounts,
  pickPools,
  readHoldings,
  rpcChainReader,
  selectMints,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  units,
  WSOL_MINT,
  type HoldingsReport,
  type HoldingsSources,
  type Pool,
  type TokenAccountRow,
} from "../src/holdings.ts";
import { signIn, SeekerError, type SeekerStore, type Session, type SgtLookup, type SiwsPayload } from "../src/seeker.ts";
import { ext, mintAccount } from "./support.ts";
import { sha256Hex } from "../src/auth.ts";
import worker from "../src/worker.ts";
import { assembleBoard } from "../src/board.ts";
import { MIN_LIQUIDITY_USD } from "../src/sources/dexscreener.ts";

const fx = (name: string) => JSON.parse(readFileSync(`${import.meta.dirname}/fixtures/${name}`, "utf8"));
const ORIGIN = "https://iris-desk-staging.twigzzz28.workers.dev";
const NOW = Date.parse("2026-11-23T22:00:00Z");
const SGT = "5mXbkqKz883aufhAsx3p5Z1NcvD2ppZbdTTznM6oUKLj";
const SGT_B = "7nYcRrLz994bvgiBtx4q6A2PdwE3qqAceUUaoN7pVLMk";
const HOLDER = "Ho1derWa11etAddress1111111111111111111111111";
const THIEF = "ThiefWa11etAddress11111111111111111111111111";

const M = {
  SOL: WSOL_MINT,
  USDC: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  JTO: "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL",
  SKR: "SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3",
  PYUSD: "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo",
  BONK: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
  LURE: "Lure1111111111111111111111111111111111111111",
  TWIN: "Twin1111111111111111111111111111111111111111",
  FEE: "Fee11111111111111111111111111111111111111111",
  NFT: "Nft11111111111111111111111111111111111111111",
  DUST: "Dust1111111111111111111111111111111111111111",
};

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
      keys.forEach((k) => m.delete(k));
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

// ---------------------------------------------------------------- chain fixtures

function tokenAccount(owner: string, mint: string, amount: string, decimals: number, program: "spl-token" | "spl-token-2022" = "spl-token", state = "initialized") {
  return {
    pubkey: "Acct111111111111111111111111111111111111111",
    account: {
      data: {
        program,
        parsed: { type: "account", info: { isNative: false, mint, owner, state, tokenAmount: { amount, decimals, uiAmount: Number(units(BigInt(amount), decimals)), uiAmountString: units(BigInt(amount), decimals) } } },
        space: 165,
      },
      executable: false,
      lamports: 2039280,
      owner: program === "spl-token" ? TOKEN_PROGRAM : TOKEN_2022_PROGRAM,
      space: 165,
    },
  };
}

const realB64 = fx("holdings-mints-b64.json").mints as Record<string, { base64: string; owner: string }>;
const realAccount = (sym: string) => ({ data: [realB64[sym].base64, "base64"], executable: false, lamports: 1461600, owner: realB64[sym].owner, space: Math.floor((realB64[sym].base64.length * 3) / 4) });

const MINT_ACCOUNTS: Record<string, unknown> = {
  [M.PYUSD]: realAccount("PYUSD"),
  [M.USDC]: realAccount("USDC"),
  [M.SKR]: realAccount("SKR"),
  [M.BONK]: realAccount("BONK"),
  [M.LURE]: mintAccount({ mintAuthority: true }),
  [M.TWIN]: mintAccount({ mintAuthority: true, freezeAuthority: true }),
  [M.FEE]: mintAccount({ program: "spl-token-2022", tlv: [ext.transferFee(0, 250), ext.permanentDelegate(), ext.transferHook(true), ext.metadata("Fee Token", "FEE")] }),
  [M.NFT]: mintAccount({}),
};

/** What the RPC does with a dataSlice: the account's bytes, cut. */
function sliced(acc: unknown, slice?: { offset: number; length: number }) {
  if (!slice || !acc || typeof acc !== "object") return acc;
  const a = acc as { data?: unknown; owner?: string };
  if (!Array.isArray(a.data) || typeof a.data[0] !== "string") return acc;
  const bytes = Buffer.from(a.data[0], "base64").subarray(slice.offset, slice.offset + slice.length);
  return { ...a, data: [bytes.toString("base64"), "base64"] };
}

/** The test wallet: SOL, a split USDC position, knowns with thin and deep
 *  pools, a frozen BONK account, a Token-2022 stablecoin, two airdrop-spam
 *  tokens, a fee-and-delegate Token-2022 token, an NFT and an emptied account. */
function walletAccounts(owner: string) {
  return {
    classic: [
      tokenAccount(owner, M.USDC, "100000000", 6),
      tokenAccount(owner, M.USDC, "25500000", 6),
      tokenAccount(owner, M.JTO, "40000000000", 9),
      tokenAccount(owner, M.SKR, "1500000000", 6),
      tokenAccount(owner, M.BONK, "100000000000", 5, "spl-token", "frozen"),
      tokenAccount(owner, M.LURE, "777000000", 6),
      tokenAccount(owner, M.TWIN, "5000000", 6),
      tokenAccount(owner, M.NFT, "1", 0),
      tokenAccount(owner, M.DUST, "0", 6),
      // An account the RPC claims under this program but owned by someone else.
      tokenAccount(THIEF, M.USDC, "999000000000", 6),
    ],
    t22: [tokenAccount(owner, M.PYUSD, "42000000", 6, "spl-token-2022"), tokenAccount(owner, M.FEE, "3000000", 6, "spl-token-2022")],
  };
}

function fakeRpc(lamports = 2_500_000_000) {
  const calls: { method: string; params: any[] }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    assert.equal(url, "https://rpc.example.test/?api-key=SECRET");
    const body = JSON.parse(String(init.body));
    calls.push({ method: body.method, params: body.params });
    const ok = (result: unknown) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200, headers: { "content-type": "application/json" } });
    if (body.method === "getBalance") return ok({ context: { slot: 400_000_000 }, value: lamports });
    if (body.method === "getTokenAccountsByOwner") {
      const accounts = walletAccounts(body.params[0]);
      return ok({ context: { slot: 400_000_000 }, value: body.params[1].programId === TOKEN_PROGRAM ? accounts.classic : accounts.t22 });
    }
    if (body.method === "getMultipleAccounts") {
      const slice = body.params[1]?.dataSlice;
      return ok({ context: { slot: 400_000_000 }, value: (body.params[0] as string[]).map((m) => (MINT_ACCOUNTS[m] ? sliced(MINT_ACCOUNTS[m], slice) : null)) });
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32601, message: "no" } }), { status: 200 });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

const batchFixture = fx("holdings-dex-batch.json") as any[];
const jtoPairs = fx("holdings-dex-jto-pairs.json") as any[];
const pair = (mint: string, symbol: string, name: string, priceUsd: string, liquidityUsd: number) => ({
  chainId: "solana",
  dexId: "raydium",
  url: `https://dexscreener.com/solana/${mint.slice(0, 8).toLowerCase()}`,
  baseToken: { address: mint, symbol, name },
  quoteToken: { address: WSOL_MINT, symbol: "SOL", name: "Wrapped SOL" },
  priceUsd,
  priceChange: { h24: 1.5 },
  liquidity: { usd: liquidityUsd },
});

function fakeDex(opts: { failBatch?: boolean } = {}) {
  const urls: string[] = [];
  const fetchImpl = (async (url: string) => {
    urls.push(url);
    const u = new URL(url);
    assert.equal(u.origin, "https://api.dexscreener.com");
    if (u.pathname.startsWith("/tokens/v1/solana/")) {
      if (opts.failBatch) return new Response("busy", { status: 429 });
      const wanted = new Set(u.pathname.slice("/tokens/v1/solana/".length).split(","));
      const extra = [
        pair(M.LURE, "CLAIM", "Claim 500 USDC at usdc-gift.com", "0.00001", 1200),
        pair(M.TWIN, "ＵＳＤＣ", "USD Coin", "0.98", 900),
        // A pool where a wallet token is only the quote side: not its price.
        { ...pair(M.SKR, "SKR", "Seeker", "123", 9_000_000), baseToken: { address: "Base1111111111111111111111111111111111111111", symbol: "BASE", name: "Base" }, quoteToken: { address: M.SKR } },
      ];
      return Response.json([...batchFixture, ...extra].filter((p) => wanted.has(p.baseToken.address) || wanted.has(p.quoteToken?.address)));
    }
    if (u.pathname.startsWith("/token-pairs/v1/solana/")) {
      const mint = u.pathname.slice("/token-pairs/v1/solana/".length);
      return Response.json(mint === M.JTO ? jtoPairs : mint === M.TWIN ? [pair(M.TWIN, "ＵＳＤＣ", "USD Coin", "0.97", 4000)] : []);
    }
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  return { urls, fetchImpl };
}

const priceOf = (mint: string) => {
  const p = batchFixture.filter((x) => x.baseToken.address === mint).sort((a, b) => b.liquidity.usd - a.liquidity.usd)[0];
  return Number(p.priceUsd);
};

function sources() {
  const rpc = fakeRpc();
  const dex = fakeDex();
  return { rpc, dex, src: { chain: rpcChainReader("https://rpc.example.test/?api-key=SECRET", rpc.fetchImpl), prices: dexPriceReader(dex.fetchImpl) } satisfies HoldingsSources };
}

const by = (r: HoldingsReport, id: string) => r.holdings.find((h) => h.id === id);

// ---------------------------------------------------------------- unit

test("names: lures are withheld, compatibility forms and invisible characters can't disguise a well-known name", () => {
  assert.deepEqual(checkName("CLAIM", "Claim 500 USDC at usdc-gift.com"), { symbol: null, name: null, flags: ["unsafe_name"] });
  assert.deepEqual(checkName("GIFT", "Visit t.me/freebies"), { symbol: null, name: null, flags: ["unsafe_name"] });
  assert.deepEqual(checkName("$WIN", "www.example"), { symbol: null, name: null, flags: ["unsafe_name"] });
  assert.equal(checkName("AIRDROP", "Nice").flags[0], "unsafe_name", "a lure in the symbol alone is enough");
  assert.equal(checkName("BAD SYM", "Fine").flags[0], "unsafe_name", "a symbol with spaces is not a symbol");

  // Fullwidth, zero-width and bidi tricks all fold to the plain name.
  assert.deepEqual(checkName("ＵＳＤＣ", "USD Coin").flags, ["impersonates_known"]);
  assert.deepEqual(checkName("U\u200bSDC", "Totally new").flags, ["impersonates_known"]);
  assert.deepEqual(checkName("SKR", "Seeker").flags, ["impersonates_known"]);
  assert.deepEqual(checkName("xyz", "Solana").flags, ["impersonates_known"]);
  const rtl = checkName("ABC", "\u202eniocdsu");
  assert.equal(rtl.name, "niocdsu", "the right-to-left override is removed, not rendered");

  // An ordinary unknown token passes through, cleaned and capped.
  assert.deepEqual(checkName(" MOODENG ", "Moo  Deng"), { symbol: "MOODENG", name: "Moo Deng", flags: [] });
  assert.equal(checkName("A", "x".repeat(200)).name!.length, 32);
  assert.deepEqual(checkName(null, undefined), { symbol: null, name: null, flags: [] });
});

test("amounts are exact decimal strings: no float rounding, ever", () => {
  assert.equal(units(1_234_567_890n, 9), "1.23456789");
  assert.equal(units(5n, 6), "0.000005");
  assert.equal(units(100n, 0), "100");
  assert.equal(units(123_456_789_012_345_678_901_234_567_890n, 6), "123456789012345678901234.56789");
  assert.equal(addDecimal("100", "25.5"), "125.5");
  assert.equal(addDecimal("0.1", "0.2"), "0.3");
  assert.equal(addDecimal("9007199254740993", "0.000000001"), "9007199254740993.000000001");
});

test("token accounts: rows that are not this wallet's, or not under the asked program, are dropped", () => {
  const { classic } = walletAccounts(HOLDER);
  const rows = parseTokenAccounts({ context: { slot: 1 }, value: classic }, HOLDER, TOKEN_PROGRAM);
  assert.equal(rows.length, 9, "the THIEF-owned account is gone");
  assert.ok(rows.every((r) => r.mint !== undefined && r.program === "spl-token"));
  assert.equal(rows.find((r) => r.mint === M.BONK)!.frozen, true);
  // The same rows asked for as Token-2022 are all refused: wrong program owner.
  assert.equal(parseTokenAccounts({ value: classic }, HOLDER, TOKEN_2022_PROGRAM).length, 0);
  const junk = [{}, { account: null }, { account: { owner: TOKEN_PROGRAM, data: { program: "spl-token", parsed: { type: "account", info: { owner: HOLDER, mint: "not base58!", tokenAmount: { amount: "1", decimals: 0 } } } } } }];
  assert.equal(parseTokenAccounts({ value: junk }, HOLDER, TOKEN_PROGRAM).length, 0);
  assert.throws(() => parseTokenAccounts({ nope: 1 }, HOLDER, TOKEN_PROGRAM), (e) => e instanceof SeekerError && e.status === 503);
});

test("mint accounts: base64 bytes → Token-2022 extensions and issuer controls (real mainnet data)", () => {
  const mints = [M.PYUSD, M.USDC, M.SKR, M.BONK];
  const info = parseMintAccounts({ value: mints.map((m) => MINT_ACCOUNTS[m]) }, mints);
  const pyusd = info.get(M.PYUSD)!;
  assert.equal(pyusd.permanentDelegate, true);
  assert.equal(pyusd.transferFeeBps, 0, "PYUSD's fee config is set to 0 bps");
  assert.equal(pyusd.transferHook, false, "PYUSD's hook extension has no program");
  assert.equal(pyusd.metaSymbol, "PYUSD");
  assert.equal(pyusd.scaled, false);
  assert.deepEqual([info.get(M.USDC)!.mintAuthority, info.get(M.USDC)!.freezeAuthority], [true, true]);
  assert.deepEqual([info.get(M.SKR)!.mintAuthority, info.get(M.SKR)!.freezeAuthority], [true, false]);
  assert.deepEqual([info.get(M.BONK)!.mintAuthority, info.get(M.BONK)!.freezeAuthority], [false, false]);
  const fee = parseMintAccounts({ value: [MINT_ACCOUNTS[M.FEE]] }, [M.FEE]).get(M.FEE)!;
  assert.deepEqual([fee.transferFeeBps, fee.permanentDelegate, fee.transferHook], [250, true, true], "the higher of the scheduled fees counts");
  assert.equal(fee.metaSymbol, "FEE");
  assert.equal(parseMintAccounts({ value: [null] }, [M.DUST]).get(M.DUST), null);
  assert.equal(parseMintAccounts({ value: [{ data: ["!!!", "base64"], owner: TOKEN_PROGRAM }] }, [M.DUST]).get(M.DUST), null, "undecodable bytes are not a mint");
  assert.throws(() => parseMintAccounts({ value: [] }, [M.DUST]), (e) => e instanceof SeekerError && e.status === 503);
});

test("pools: the deepest pool where the token is the base; a quote-side pool is never its price", () => {
  const wanted = new Set([M.SOL, M.JTO, M.SKR]);
  const extra = { ...batchFixture[0], baseToken: { address: "Base1111111111111111111111111111111111111111" }, quoteToken: { address: M.SKR }, priceUsd: "999", liquidity: { usd: 9e9 } };
  const pools = pickPools([...batchFixture, extra, { chainId: "ethereum", baseToken: { address: M.SOL }, priceUsd: "1", liquidity: { usd: 9e12 } }], wanted);
  assert.equal(pools.get(M.SOL)!.priceUsd, priceOf(M.SOL));
  assert.equal(pools.get(M.SKR)!.priceUsd, priceOf(M.SKR), "the 9e9 quote-side pool did not win");
  assert.ok(pools.get(M.JTO)!.liquidityUsd < MIN_LIQUIDITY_USD, "the batch endpoint's JTO pool is thin");
  const merged = pickPools(jtoPairs, wanted, pools);
  assert.ok(merged.get(M.JTO)!.liquidityUsd > 600_000, "the per-token listing finds the deep JTO pool");
  const bad = pickPools([{ ...batchFixture[0], url: "javascript:alert(1)" }], new Set([batchFixture[0].baseToken.address]));
  assert.equal([...bad.values()][0].url, null, "only https dexscreener.com links pass");
});

test("fallbacks: thin known tokens first, then thin unknown ones; a token with no market isn't asked about twice", () => {
  const pool = (liq: number): Pool => ({ priceUsd: 1, liquidityUsd: liq, change24hPct: null, url: null, symbol: null, name: null });
  const pools = new Map([[M.JTO, pool(17_000)], [M.SKR, pool(500_000)], [M.TWIN, pool(900)]]);
  assert.deepEqual(fallbackMints([M.LURE, M.TWIN, M.SKR, M.JTO, M.USDC], pools), [M.JTO, M.USDC, M.TWIN]);
  const many = Array.from({ length: 10 }, (_, i) => `Thin${i}111111111111111111111111111111111111111`);
  for (const m of many) pools.set(m, pool(10));
  assert.equal(fallbackMints(many, pools).length, 4, "capped");
});

test("selection: one row per mint with exact sums, empties dropped, collectibles counted, spam capped with knowns kept", () => {
  const rows = parseTokenAccounts({ value: walletAccounts(HOLDER).classic }, HOLDER, TOKEN_PROGRAM);
  const s = selectMints(rows);
  assert.equal(s.collectibles, 1);
  assert.equal(s.analyzed.find((p) => p.mint === M.USDC)!.ui, "125.5");
  assert.ok(!s.analyzed.some((p) => p.mint === M.DUST || p.mint === M.NFT));
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const spam: TokenAccountRow[] = Array.from({ length: 80 }, (_, i) => ({ mint: `Spam${A[Math.floor(i / 58)]}${A[i % 58]}${"1".repeat(38)}`, program: "spl-token", raw: 5n, decimals: 6, ui: "0.000005", frozen: false }));
  assert.equal(new Set(spam.map((s) => s.mint)).size, 80);
  const capped = selectMints([...spam, ...rows]);
  assert.equal(capped.analyzed.length, MAX_ANALYZED);
  // 80 spam + 6 distinct fungible tokens in the wallet.
  assert.equal(capped.notAnalyzed, 80 + 6 - MAX_ANALYZED);
  for (const m of [M.USDC, M.JTO, M.SKR, M.BONK]) assert.ok(capped.analyzed.some((p) => p.mint === m), `${m} survives the cap`);
});

// ---------------------------------------------------------------- the whole read

test("a full read: balances priced by the board's rule, a missing price is null (never 0), every flag deterministic", async () => {
  const { rpc, dex, src } = sources();
  const r = await readHoldings(HOLDER, src, NOW);
  assert.equal(r.kind, "iris_holdings");
  assert.equal(r.schemaVersion, 1);
  assert.equal(r.observedAt, "2026-11-23T22:00:00Z");
  assert.equal(r.slot, 400_000_000);

  // Only the session wallet was read, and only these four reads.
  assert.deepEqual(rpc.calls.map((c) => c.method).sort(), ["getBalance", "getMultipleAccounts", "getTokenAccountsByOwner", "getTokenAccountsByOwner"]);
  for (const c of rpc.calls.filter((c) => c.method !== "getMultipleAccounts")) assert.equal(c.params[0], HOLDER);
  assert.deepEqual(rpc.calls.find((c) => c.method === "getTokenAccountsByOwner" && c.params[1].programId === TOKEN_2022_PROGRAM)?.params[2], { encoding: "jsonParsed", commitment: "confirmed" });

  const sol = by(r, "native")!;
  assert.deepEqual([sol.symbol, sol.amount, sol.native], ["SOL", "2.5", true]);
  assert.equal(sol.priceUsd, priceOf(M.SOL));
  assert.equal(sol.valueUsd, 2.5 * priceOf(M.SOL));

  const usdc = by(r, M.USDC)!;
  assert.deepEqual([usdc.symbol, usdc.amount, usdc.known, usdc.flags], ["USDC", "125.5", true, []], "a known token's issuer controls are not flagged");
  assert.equal(by(r, M.SKR)!.name, "Seeker");

  const jto = by(r, M.JTO)!;
  assert.ok(jto.liquidityUsd! > 600_000 && jto.priceUsd !== null, "JTO priced from its deep pool after the fallback");
  assert.deepEqual(jto.flags, []);

  const bonk = by(r, M.BONK)!;
  assert.deepEqual(bonk.flags, ["frozen"]);
  const pyusd = by(r, M.PYUSD)!;
  assert.deepEqual(pyusd.flags, [], "PYUSD's permanent delegate is known and expected");

  const lure = by(r, M.LURE)!;
  assert.deepEqual([lure.symbol, lure.name, lure.priceUsd, lure.valueUsd], [null, null, null, null]);
  assert.deepEqual(lure.flags, ["thin_liquidity", "unsafe_name", "mint_authority"]);

  const twin = by(r, M.TWIN)!;
  assert.equal(twin.symbol, "USDC", "shown in plain letters, so the impersonation is visible");
  assert.deepEqual(twin.flags, ["thin_liquidity", "impersonates_known", "mint_authority", "freeze_authority"]);
  assert.equal(twin.priceUsd, null, "a $4K pool is below the floor: no price");

  const fee = by(r, M.FEE)!;
  assert.deepEqual([fee.symbol, fee.transferFeeBps], ["FEE", 250], "Token-2022 metadata names an unknown token with no pool");
  assert.deepEqual(fee.flags, ["no_price", "permanent_delegate", "transfer_fee", "transfer_hook"]);

  assert.deepEqual(r.counts, { listed: 9, priced: 6, collectibles: 1, notAnalyzed: 0 });
  const expected = r.holdings.filter((h) => h.valueUsd !== null).reduce((s, h) => s + h.valueUsd!, 0);
  assert.equal(r.totalValueUsd, expected);
  for (let i = 1; i < r.holdings.length; i += 1) assert.ok((r.holdings[i - 1].valueUsd ?? -1) >= (r.holdings[i].valueUsd ?? -1), "largest value first, unpriced last");
  assert.ok(!r.holdings.some((h) => h.priceUsd === 0 || h.valueUsd === 0));

  // One batch, then per-token lookups: JTO first (known, thin), then the two
  // unknown tokens that have a thin market. FEE, with no market at all, is
  // not asked about again.
  assert.equal(dex.urls.filter((u) => u.includes("/tokens/v1/")).length, 1);
  // Which thin token is asked about first is a salted sample, not a fixed
  // order; the set is what the rule promises.
  assert.deepEqual(
    dex.urls.filter((u) => u.includes("/token-pairs/")).map((u) => u.split("/").pop()).sort(),
    [M.JTO, M.LURE, M.TWIN].sort(),
  );
  assert.deepEqual(r.sources.map((s) => [s.source, s.ok]), [["solana", true], ["dexscreener", true]]);
  assert.equal(JSON.stringify(r).includes("SECRET"), false);
});

test("a price outage still shows balances: prices null, no false 'no price' flags, the source marked down", async () => {
  const rpc = fakeRpc();
  const r = await readHoldings(HOLDER, { chain: rpcChainReader("https://rpc.example.test/?api-key=SECRET", rpc.fetchImpl), prices: dexPriceReader(fakeDex({ failBatch: true }).fetchImpl) }, NOW);
  assert.equal(r.totalValueUsd, null);
  assert.ok(r.holdings.every((h) => h.priceUsd === null && h.valueUsd === null));
  assert.ok(r.holdings.every((h) => !h.flags.includes("no_price") && !h.flags.includes("thin_liquidity")), "an outage is not evidence a token is unpriced");
  assert.deepEqual(r.sources[1], { source: "dexscreener", ok: false, observedAt: null, error: "UPSTREAM_UNAVAILABLE" });
  assert.equal(by(r, M.USDC)!.amount, "125.5");
});

test("a Solana failure is a 503, never an empty wallet; oversized and error responses too", async () => {
  const dex = fakeDex();
  const failing = (status: number, body: string) => rpcChainReader("https://rpc.example.test/", (async () => new Response(body, { status })) as unknown as typeof fetch);
  for (const chain of [failing(429, "slow down"), failing(302, ""), failing(200, "not json"), failing(200, JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32005 } }))]) {
    await assert.rejects(readHoldings(HOLDER, { chain, prices: dexPriceReader(dex.fetchImpl) }, NOW), (e) => e instanceof SeekerError && e.status === 503 && e.code === "SOLANA_RPC_UNAVAILABLE");
  }
  const throwing = { balances: async () => Promise.reject(new TypeError("network")), mints: async () => new Map() };
  await assert.rejects(readHoldings(HOLDER, { chain: throwing, prices: dexPriceReader(dex.fetchImpl) }, NOW), (e) => e instanceof SeekerError && e.status === 503);
  const huge = rpcChainReader("https://rpc.example.test/", (async () => new Response("x".repeat(1_000_001), { status: 200 })) as unknown as typeof fetch);
  await assert.rejects(readHoldings(HOLDER, { chain: huge, prices: dexPriceReader(dex.fetchImpl) }, NOW), (e) => e instanceof SeekerError && e.status === 422 && e.code === "WALLET_TOO_LARGE");
});

test("assembly with nothing priceable: total is null, not $0", () => {
  const r = assembleHoldings(
    { lamports: 0n, slot: null },
    { analyzed: [{ mint: M.LURE, raw: 1n, decimals: 6, ui: "0.000001", frozen: false }], notAnalyzed: 3, collectibles: 0 },
    new Map(),
    { pools: new Map(), checked: new Set([M.LURE]), complete: true, ok: true },
    NOW,
  );
  assert.equal(r.totalValueUsd, null);
  assert.deepEqual(r.counts, { listed: 1, priced: 0, collectibles: 0, notAnalyzed: 3 });
  assert.equal(r.holdings.some((h) => h.native), false, "no SOL row for an empty SOL balance");
});

// ---------------------------------------------------------------- consent + HTTP

async function session(store: ReturnType<typeof mem>, wallet = HOLDER, mint = SGT) {
  const token = `tok_${wallet.slice(0, 6)}_${mint.slice(0, 6)}_abcdefghijklmnopqrstuvwxyz`;
  const hash = await sha256Hex(token);
  const row: Session = { wallet, mint, expiresAt: new Date(NOW + 86_400_000 * 20).toISOString(), trialEndsAt: new Date(NOW + 86_400_000 * 20).toISOString() };
  const s = { ...row, id: hash };
  store.m.set(`session:${hash}`, JSON.stringify(row));
  store.m.set(`current:${mint}`, hash);
  return { token, row, s, auth: { authorization: `Bearer ${token}` } };
}

function env(store: ReturnType<typeof mem>, src: HoldingsSources, extra: Record<string, unknown> = {}) {
  store.m.set("board:v2", JSON.stringify(assembleBoard({} as any, NOW, [])));
  return { BOARD: store, HOLDINGS_SOURCES: src, SIWS_SECRET: "test-secret-0123456789abcdef0123456789abcdef", ...extra } as any;
}

const call = (e: any, path: string, init: RequestInit = {}) => worker.fetch(new Request(`${ORIGIN}${path}`, init), e, {} as any);
const consent = (e: any, auth: Record<string, string>, granted: unknown) =>
  call(e, "/v1/holdings/consent", { method: "POST", body: JSON.stringify({ granted }), headers: { ...auth, "content-type": "application/json" } });

test("HTTP: no consent, no read — refused before any Solana or price call, and nothing is written", async () => {
  const store = mem();
  const { rpc, dex, src } = sources();
  const e = env(store, src);
  const { auth } = await session(store);
  const before = [...store.m.entries()];
  const r = await call(e, "/v1/holdings", { headers: auth });
  assert.equal(r.status, 403);
  assert.equal(((await r.json()) as any).error, "HOLDINGS_CONSENT_REQUIRED");
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal(rpc.calls.length + dex.urls.length, 0, "no lookup was spent");
  assert.deepEqual([...store.m.entries()], before, "a refused read writes nothing");
  assert.equal(((await (await call(e, "/v1/me", { headers: auth })).json()) as any).holdingsConsent, false);
});

test("HTTP: opt in → read the session wallet only (a query-string address is ignored) → opt out → refused again", async () => {
  const store = mem();
  const { rpc, src } = sources();
  const e = env(store, src);
  const { auth } = await session(store);

  const granted = await consent(e, auth, true);
  assert.equal(granted.status, 200);
  assert.deepEqual(await granted.json(), { holdingsConsent: true });
  assert.equal(((await (await call(e, "/v1/me", { headers: auth })).json()) as any).holdingsConsent, true);

  const r = await call(e, `/v1/holdings?wallet=${THIEF}&address=${THIEF}&owner=${THIEF}`, { headers: { ...auth, "x-wallet": THIEF } });
  assert.equal(r.status, 200, await r.clone().text());
  const report = (await r.json()) as HoldingsReport;
  assert.equal(report.counts.listed, 9);
  assert.ok(rpc.calls.length > 0);
  for (const c of rpc.calls.filter((c) => c.method !== "getMultipleAccounts")) assert.equal(c.params[0], HOLDER, "only the signed-in wallet is ever read");
  assert.equal(JSON.stringify(report).includes(THIEF), false);

  const revoked = await consent(e, auth, false);
  assert.deepEqual(await revoked.json(), { holdingsConsent: false });
  assert.equal(store.m.has(consentKey(SGT)), false);
  const spent = rpc.calls.length;
  assert.equal((await call(e, "/v1/holdings", { headers: auth })).status, 403);
  assert.equal(rpc.calls.length, spent, "after opting out, nothing more is read");

  assert.equal((await consent(e, auth, "yes")).status, 400, "granted must be a boolean");
  assert.equal((await call(e, "/v1/holdings/consent", { method: "POST", body: "{", headers: auth })).status, 400);
  assert.equal((await call(e, "/v1/holdings", { method: "POST", headers: auth })).status, 405);
});

test("HTTP: holdings are Seeker-only; testers and strangers are refused before any work", async () => {
  const store = mem();
  const { rpc, src } = sources();
  const tok = "iris_test_tok_abcdefghijklmnopqrstuvwxyz012345";
  const e = env(store, src, { TESTER_TOKEN_HASHES: await sha256Hex(tok) });
  assert.equal((await call(e, "/v1/holdings")).status, 401);
  assert.equal((await call(e, "/v1/holdings", { headers: { authorization: "Bearer not-a-real-token-but-long-enough" } })).status, 401);
  const tester = await call(e, "/v1/holdings", { headers: { authorization: `Bearer ${tok}` } });
  assert.equal(tester.status, 403);
  assert.equal(((await tester.json()) as any).error, "SEEKER_ONLY");
  assert.equal((await consent(e, { authorization: `Bearer ${tok}` }, true)).status, 403);
  assert.equal(rpc.calls.length, 0);
});

test("consent is bound to the wallet that gave it", async () => {
  const store = mem();
  const { s } = await session(store);
  store.m.set(consentKey(SGT), JSON.stringify({ wallet: THIEF, session: s.id, grantedAt: "2026-11-23T00:00:00Z" }));
  assert.equal(await hasConsent(store, s), false);
  store.m.set(consentKey(SGT), "not json");
  assert.equal(await hasConsent(store, s), false);
  store.m.set(consentKey(SGT), JSON.stringify({ wallet: HOLDER, session: s.id }));
  assert.equal(await hasConsent(store, s), true);
  store.m.set(consentKey(SGT), JSON.stringify({ wallet: HOLDER, session: "another-session" }));
  assert.equal(await hasConsent(store, s), false, "another session's grant is not this one's");
  store.m.set(consentKey(SGT), JSON.stringify({ wallet: HOLDER, session: s.id }));
  assert.equal(await hasConsent(store, { ...s, mint: SGT_B }), false, "and to its own Genesis Token");
});

test("HTTP: the 7th read a minute is refused before any lookup, and the desk-wide budget caps everyone", async () => {
  const store = mem();
  const { rpc, src } = sources();
  const e = env(store, src);
  const { auth } = await session(store);
  await consent(e, auth, true);
  for (let i = 0; i < HOLDINGS_PER_MIN; i += 1) assert.equal((await call(e, "/v1/holdings", { headers: auth })).status, 200, `read ${i}`);
  const balanceReads = rpc.calls.filter((c) => c.method === "getBalance").length;
  const blocked = await call(e, "/v1/holdings", { headers: auth });
  assert.equal(blocked.status, 429);
  assert.equal(((await blocked.json()) as any).error, "RATE_LIMITED");
  assert.equal(rpc.calls.filter((c) => c.method === "getBalance").length, balanceReads, "the blocked read cost nothing");

  // Desk-wide: two Seekers, a budget of 3 a minute.
  const store2 = mem();
  const two = sources();
  const e2 = env(store2, two.src, { HOLDINGS_LOOKUPS_PER_MIN: "3" });
  const a = await session(store2, HOLDER, SGT);
  const b = await session(store2, THIEF, SGT_B);
  await consent(e2, a.auth, true);
  await consent(e2, b.auth, true);
  assert.equal((await call(e2, "/v1/holdings", { headers: a.auth })).status, 200);
  assert.equal((await call(e2, "/v1/holdings", { headers: a.auth })).status, 200);
  assert.equal((await call(e2, "/v1/holdings", { headers: b.auth })).status, 200);
  assert.equal((await call(e2, "/v1/holdings", { headers: b.auth })).status, 429);
});

test("HTTP: holdings logs carry no wallet, mint, amount or key", async () => {
  const store = mem();
  const { src } = sources();
  const e = env(store, src);
  const { auth } = await session(store);
  await consent(e, auth, true);
  const lines: string[] = [];
  const orig = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  try {
    assert.equal((await call(e, "/v1/holdings", { headers: auth })).status, 200);
  } finally {
    Object.assign(console, orig);
  }
  assert.ok(lines.length > 0, "the read is logged");
  const all = lines.join("\n");
  for (const secret of [HOLDER, SGT, ...Object.values(M), "125.5", "SECRET"]) assert.equal(all.includes(secret), false, `log mentions ${secret}`);
});

// ---------------------------------------------------------------- sign-out + re-sign-in

test("HTTP: signing out ends the session and withdraws holdings consent; the trial is untouched", async () => {
  const store = mem();
  const { rpc, src } = sources();
  const e = env(store, src);
  const { auth } = await session(store);
  store.m.set(`trial:${SGT}`, JSON.stringify({ mint: SGT, memberNumber: "7", startedAt: "2026-11-23T00:00:00Z", endsAt: "2026-12-23T00:00:00Z" }));
  await consent(e, auth, true);

  const out = await call(e, "/v1/auth/signout", { method: "POST", headers: auth });
  assert.deepEqual(await out.json(), { signedOut: true });
  assert.equal((await call(e, "/v1/me", { headers: auth })).status, 401);
  assert.equal((await call(e, "/v1/holdings", { headers: auth })).status, 401);
  assert.equal(store.m.has(consentKey(SGT)), false);
  assert.equal(store.m.has(`current:${SGT}`), false);
  assert.ok(store.m.has(`trial:${SGT}`), "signing out never restarts or ends the free period");
  assert.deepEqual(await (await call(e, "/v1/auth/signout", { method: "POST", headers: auth })).json(), { signedOut: false }, "idempotent");
  assert.deepEqual(await (await call(e, "/v1/auth/signout", { method: "POST" })).json(), { signedOut: false });
  assert.equal(rpc.calls.length, 0);
});

test("HTTP: an orphaned older session signing out cannot touch the current session's consent", async () => {
  const store = mem();
  const { src } = sources();
  const e = env(store, src);
  const old = await session(store);
  // A newer sign-in on the same device replaced it.
  const fresh = { token: "newer_token_abcdefghijklmnopqrstuvwxyz012", s: { ...old.s } };
  const freshHash = await sha256Hex(fresh.token);
  store.m.set(`session:${freshHash}`, JSON.stringify(fresh.s));
  store.m.set(`current:${SGT}`, freshHash);
  store.m.set(consentKey(SGT), JSON.stringify({ wallet: HOLDER }));
  assert.deepEqual(await (await call(e, "/v1/auth/signout", { method: "POST", headers: old.auth })).json(), { signedOut: true });
  assert.ok(store.m.has(consentKey(SGT)), "the current session keeps its consent");
  assert.equal(store.m.get(`current:${SGT}`), freshHash);
});

async function wallet() {
  const kp = (await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as unknown as CryptoKeyPair;
  const address = getBase58Decoder().decode(new Uint8Array(await webcrypto.subtle.exportKey("raw", kp.publicKey)));
  return {
    address,
    async sign(issued: SiwsPayload) {
      const signedMessage = createSignInMessage({ ...issued, address });
      const signature = new Uint8Array(await webcrypto.subtle.sign("Ed25519", kp.privateKey, signedMessage as Uint8Array<ArrayBuffer>));
      return { address, nonce: issued.nonce, signature: [...signature], signedMessage: [...signedMessage] };
    },
  };
}

test("a fresh sign-in starts without holdings consent: a reinstall or new phone asks again", async () => {
  const store = mem();
  const w = await wallet();
  const lookup: SgtLookup = { sgtMints: async () => [{ mint: SGT, memberNumber: "7" }], primarySkr: async () => null };
  const ENV = { SIWS_SECRET: "test-secret-0123456789abcdef0123456789abcdef" };
  const { issueSiws } = await import("../src/seeker.ts");
  const first = await signIn(ENV, store, lookup, ORIGIN, await w.sign(await issueSiws(ENV, ORIGIN, NOW)), NOW);
  store.m.set(consentKey(SGT), JSON.stringify({ wallet: w.address }));
  const second = await signIn(ENV, store, lookup, ORIGIN, await w.sign(await issueSiws(ENV, ORIGIN, NOW + 1000)), NOW + 1000);
  assert.notEqual(first.token, second.token);
  assert.equal(store.m.has(consentKey(SGT)), false);
});

test("known-token table: every entry is a valid mint with a symbol, and SKR is the issuer's official mint", () => {
  for (const [mint, t] of Object.entries(KNOWN_TOKENS)) {
    assert.match(mint, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
    assert.ok(t.symbol.length > 0 && t.name.length > 0);
  }
  // solanamobile.com/skr: "The SKR Contract Address is SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3"
  assert.equal(KNOWN_TOKENS.SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3.symbol, "SKR");
});

test("holdingsFor checks consent before the rate limiter, so a refused call leaves no counter", async () => {
  const store = mem();
  const { s } = await session(store);
  const calls: string[] = [];
  const src: HoldingsSources = {
    chain: { balances: async () => (calls.push("balances"), { lamports: 0n, accounts: [], slot: null }), mints: async () => new Map() },
    prices: { pools: async () => (calls.push("prices"), { pools: new Map(), checked: new Set(), complete: true }) },
  };
  await assert.rejects(holdingsFor({}, store, s, src, NOW), (e) => e instanceof SeekerError && e.code === "HOLDINGS_CONSENT_REQUIRED");
  assert.equal([...store.m.keys()].some((k) => k.startsWith("rate:")), false);
  assert.deepEqual(calls, []);
});
