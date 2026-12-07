// Regression tests for the review's pricing, selection and mint-reading
// findings (deleg_3aee1602 #3, #5, #10, #11, #12).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { assembleHoldings, dexPriceReader, KNOWN_TOKENS, MAX_ANALYZED, parseMintData, readHoldings, rpcChainReader, selectMints, WSOL_MINT, type Pool, type TokenAccountRow } from "../src/holdings.ts";
import { MIN_LIQUIDITY_USD } from "../src/sources/dexscreener.ts";
import { ext, fakeMint, HOLDER, mintAccount, NOW, tokenAccount, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "./support.ts";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const JTO = "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL";
const SKR = "SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3";
const MSOL = "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So";
const JITOSOL = "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";
const BSOL = "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1";
const JUPSOL = "jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v";
const INF = "5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm";

const fx = (name: string) => JSON.parse(readFileSync(`${import.meta.dirname}/fixtures/${name}`, "utf8"));

const pair = (mint: string, priceUsd: number, liquidityUsd: number) => ({
  chainId: "solana",
  url: `https://dexscreener.com/solana/${mint.slice(0, 8).toLowerCase()}`,
  baseToken: { address: mint, symbol: "T", name: "T" },
  quoteToken: { address: WSOL_MINT },
  priceUsd: String(priceUsd),
  priceChange: { h24: 0 },
  liquidity: { usd: liquidityUsd },
});

/** A DEX Screener stand-in: `batch` answers the tokens/v1 endpoint, `pairs` the per-token one. */
function dex(batch: (mints: string[]) => Response, pairs: (mint: string) => Response) {
  const urls: string[] = [];
  const fetchImpl = (async (url: string) => {
    urls.push(url);
    const u = new URL(url);
    if (u.pathname.startsWith("/tokens/v1/solana/")) return batch(u.pathname.slice("/tokens/v1/solana/".length).split(","));
    if (u.pathname.startsWith("/token-pairs/v1/solana/")) return pairs(u.pathname.slice("/token-pairs/v1/solana/".length));
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  return { urls, prices: dexPriceReader(fetchImpl) };
}

const position = (mint: string, ui = "1", decimals = 6) => ({ mint, raw: BigInt(Math.round(Number(ui) * 10 ** decimals)), decimals, ui, frozen: false });
const flagsOf = (r: ReturnType<typeof assembleHoldings>, mint: string) => r.holdings.find((h) => h.mint === mint)?.flags ?? null;

// ---------------------------------------------------------------- finding 3: partial DEX failures

test("review #3a: a 200 that isn't a list is a failed batch, not 'no market'", async () => {
  const d = dex(() => Response.json({ error: "Too Many Requests" }), () => Response.json([]));
  const r = await d.prices.pools([WSOL_MINT, USDC]);
  assert.equal(r.checked.has(USDC), false, "nothing was learned about USDC");
  assert.equal(r.complete, false);
  const report = assembleHoldings({ lamports: 1_000_000_000n, slot: 1 }, { analyzed: [position(USDC)], notAnalyzed: 0, collectibles: 0 }, new Map(), { ...r, ok: r.complete }, NOW);
  assert.deepEqual(flagsOf(report, USDC), [], "an outage is not evidence");
  assert.equal(report.sources[1].ok, false, "and the price source is marked down");
});

test("review #3b: a failed fallback leaves the token unflagged and the price source incomplete", async () => {
  const d = dex(
    (mints) => Response.json([pair(WSOL_MINT, 140, 17_000_000), pair(JTO, 2, 17_000)].filter((p) => mints.includes(p.baseToken.address))),
    () => new Response("slow down", { status: 429 }),
  );
  const r = await d.prices.pools([WSOL_MINT, USDT, JTO]);
  assert.equal(r.complete, false, "a fallback failed");
  const report = assembleHoldings({ lamports: 0n, slot: 1 }, { analyzed: [position(USDT), position(JTO)], notAnalyzed: 0, collectibles: 0 }, new Map(), { ...r, ok: r.complete }, NOW);
  assert.deepEqual(flagsOf(report, USDT), [], "USDT's own lookup failed: unknown, not 'no market'");
  assert.deepEqual(flagsOf(report, JTO), [], "JTO's deep pool may exist: unknown, not 'thin'");
  assert.equal(report.holdings.find((h) => h.mint === JTO)!.priceUsd, null, "and still no price from a thin pool");
});

test("review #3c: known tokens past the fallback cap are not called thin from the batch's pool alone", async () => {
  const thin = [JTO, SKR, MSOL, JITOSOL, BSOL, JUPSOL, INF];
  const d = dex(
    (mints) => Response.json(thin.filter((m) => mints.includes(m)).map((m) => pair(m, 10, 10_000))),
    (mint) => Response.json([pair(mint, 10, 5_000_000)]),
  );
  const r = await d.prices.pools(thin);
  const report = assembleHoldings({ lamports: 0n, slot: 1 }, { analyzed: thin.map((m) => position(m)), notAnalyzed: 0, collectibles: 0 }, new Map(), { ...r, ok: r.complete }, NOW);
  for (const m of thin) {
    const h = report.holdings.find((x) => x.mint === m)!;
    assert.ok(!h.flags.includes("thin_liquidity") || h.liquidityUsd! >= MIN_LIQUIDITY_USD === false, `${KNOWN_TOKENS[m].symbol} flagged thin only if its own lookup said so`);
    if (h.flags.includes("thin_liquidity")) assert.ok(d.urls.some((u) => u.endsWith(m)), `${KNOWN_TOKENS[m].symbol} was checked one by one before being called thin`);
  }
});

// ---------------------------------------------------------------- finding 10: value capped by the pool

test("review #10: an unknown token's value can't exceed what its pool could pay", () => {
  const SPAM = fakeMint("Spam", 1);
  const pool: Pool = { priceUsd: 0.05, liquidityUsd: 50_000, change24hPct: null, url: null, symbol: "AIR", name: "Air" };
  const report = assembleHoldings(
    { lamports: 1_000_000_000n, slot: 1 },
    { analyzed: [{ mint: SPAM, raw: 10n ** 17n, decimals: 6, ui: "100000000000", frozen: false }], notAnalyzed: 0, collectibles: 0 },
    new Map(),
    { pools: new Map([[WSOL_MINT, { priceUsd: 140, liquidityUsd: 17_000_000, change24hPct: null, url: null, symbol: "SOL", name: "SOL" }], [SPAM, pool]]), checked: new Set([WSOL_MINT, SPAM]), complete: true, ok: true },
    NOW,
  );
  const h = report.holdings.find((x) => x.mint === SPAM)!;
  assert.ok(h.valueUsd === null || h.valueUsd <= pool.liquidityUsd, `shown as $${h.valueUsd}`);
  assert.ok(report.totalValueUsd! < 1_000, "the total is not inflated by the airdrop");
});

// ---------------------------------------------------------------- finding 11: spam can't crowd out real tokens

test("review #11: mints ground to a low prefix don't always take every analysed slot", () => {
  const real: TokenAccountRow = { mint: "Zzzz9ReaLTokenMint9999999999999999999999999", program: "spl-token", raw: 5_000_000n, decimals: 6, ui: "5", frozen: false };
  const spam: TokenAccountRow[] = Array.from({ length: MAX_ANALYZED + 20 }, (_, i) => ({ mint: fakeMint("1111", i), program: "spl-token", raw: 1n, decimals: 6, ui: "0.000001", frozen: false }));
  let picked = 0;
  for (let read = 0; read < 20; read += 1) if (selectMints([...spam, real], `read-${read}`).analyzed.some((p) => p.mint === real.mint)) picked += 1;
  assert.ok(picked > 0, "the owner's real token is analysed on at least some reads");
});

// ---------------------------------------------------------------- finding 12: scaled-UI amounts

test("review #12: value comes from raw units, and a scaled or interest-bearing mint is flagged", async () => {
  const SCALED = fakeMint("Scam", 2); // a base58 prefix (no 0, O, I or l) so the desk accepts it
  const t22 = [tokenAccount(HOLDER, SCALED, "2000000", 6, "4", "spl-token-2022"), tokenAccount(HOLDER, SCALED, "1000000", 6, null, "spl-token-2022")];
  const rpc = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const ok = (result: unknown) => Response.json({ jsonrpc: "2.0", id: 1, result });
    if (body.method === "getBalance") return ok({ context: { slot: 1 }, value: 0 });
    if (body.method === "getTokenAccountsByOwner") return ok({ context: { slot: 1 }, value: body.params[1].programId === TOKEN_PROGRAM ? [] : t22 });
    if (body.method === "getMultipleAccounts") {
      const slice = body.params[1].dataSlice;
      return ok({ context: { slot: 1 }, value: (body.params[0] as string[]).map(() => mintAccount({ program: "spl-token-2022", tlv: [ext.scaledUi()] }, slice)) });
    }
    return new Response("{}", { status: 500 });
  }) as unknown as typeof fetch;
  const d = dex((mints) => Response.json(mints.includes(SCALED) ? [pair(SCALED, 2, 900_000)] : []), () => Response.json([]));
  const r = await readHoldings(HOLDER, { chain: rpcChainReader("https://rpc.example.test/", rpc), prices: d.prices }, NOW);
  const h = r.holdings.find((x) => x.mint === SCALED)!;
  assert.equal(h.valueUsd, 3 * 2, "3 raw-unit tokens at $2, not the scaled display amount");
  assert.ok(h.flags.includes("scaled_amount"), "the scaled display is called out");
});

// ---------------------------------------------------------------- finding 5: oversized or odd mints

test("review #5: mint accounts are read as a bounded byte slice and decoded from the real layout", () => {
  const real = fx("holdings-mints-b64.json").mints;
  for (const [sym, m] of Object.entries<any>(real)) {
    const d = parseMintData(Buffer.from(m.base64, "base64"), m.owner);
    assert.ok(d, sym);
    assert.equal(d!.mintAuthority, typeof m.parsed.mintAuthority === "string", `${sym} mint authority`);
    assert.equal(d!.freezeAuthority, typeof m.parsed.freezeAuthority === "string", `${sym} freeze authority`);
    const exts = new Map<string, any>((m.parsed.extensions ?? []).map((e: any) => [e.extension, e.state]));
    assert.equal(d!.permanentDelegate, typeof exts.get("permanentDelegate")?.delegate === "string", `${sym} permanent delegate`);
    assert.equal(d!.transferHook, typeof exts.get("transferHook")?.programId === "string", `${sym} transfer hook`);
    assert.equal(d!.paused, exts.get("pausableConfig")?.paused === true, `${sym} paused`);
    assert.equal(d!.scaled, exts.has("scaledUiAmountConfig") || exts.has("interestBearingConfig"), `${sym} scaled`);
    if (exts.has("tokenMetadata")) assert.equal(d!.metaSymbol, exts.get("tokenMetadata").symbol, `${sym} metadata symbol`);
  }
});

test("review #5: one mint with huge metadata degrades to 'checks unavailable' instead of failing the whole read", async () => {
  const BIG = fakeMint("Big", 3);
  const rpc = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const ok = (result: unknown) => Response.json({ jsonrpc: "2.0", id: 1, result });
    if (body.method === "getBalance") return ok({ context: { slot: 1 }, value: 1_000_000_000 });
    if (body.method === "getTokenAccountsByOwner") return ok({ context: { slot: 1 }, value: body.params[1].programId === TOKEN_PROGRAM ? [tokenAccount(HOLDER, USDC, "5000000", 6, "5")] : [tokenAccount(HOLDER, BIG, "1", 6, "0.000001", "spl-token-2022")] });
    if (body.method === "getMultipleAccounts") {
      // A plain jsonParsed request would carry the whole 1 MB name.
      if (body.params[1].encoding !== "base64") return new Response("x".repeat(1_000_001), { status: 200 });
      const slice = body.params[1].dataSlice;
      return ok({ context: { slot: 1 }, value: (body.params[0] as string[]).map((m) => (m === BIG ? mintAccount({ program: "spl-token-2022", tlv: [ext.metadata("x".repeat(1_000_000), "BIG")] }, slice) : mintAccount({ mintAuthority: true, freezeAuthority: true }, slice))) });
    }
    return new Response("{}", { status: 500 });
  }) as unknown as typeof fetch;
  const d = dex(() => Response.json([pair(WSOL_MINT, 140, 17_000_000), pair(USDC, 1, 2_000_000)]), () => Response.json([]));
  const r = await readHoldings(HOLDER, { chain: rpcChainReader("https://rpc.example.test/", rpc), prices: d.prices }, NOW);
  assert.equal(r.holdings.find((h) => h.mint === USDC)!.amount, "5", "the rest of the wallet still reads");
  assert.ok(r.holdings.find((h) => h.mint === BIG), "the odd mint is still listed");
});

test("review #5: the mint request asks for base64 with a bounded dataSlice", async () => {
  let params: any = null;
  const rpc = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (body.method === "getMultipleAccounts") params = body.params[1];
    return Response.json({ jsonrpc: "2.0", id: 1, result: { context: { slot: 1 }, value: (body.params[0] as string[]).map(() => mintAccount({})) } });
  }) as unknown as typeof fetch;
  await rpcChainReader("https://rpc.example.test/", rpc).mints([USDC]);
  assert.equal(params.encoding, "base64");
  assert.ok(params.dataSlice && params.dataSlice.offset === 0 && params.dataSlice.length <= 8192);
  void TOKEN_2022_PROGRAM;
});
