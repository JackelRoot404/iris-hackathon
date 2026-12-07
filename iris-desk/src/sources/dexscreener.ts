import { num, round } from "../csv.ts";
import type { Instrument } from "../types.ts";

export interface TrackedToken {
  symbol: string;
  name: string;
  mint: string;
}

/** Solana-native tokens plus bridged majors, priced from their deepest Solana pool. */
export const TOKENS: TrackedToken[] = [
  { symbol: "SOL", name: "Solana", mint: "So11111111111111111111111111111111111111112" },
  { symbol: "BTC", name: "Bitcoin (cbBTC on Solana)", mint: "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij" },
  { symbol: "ETH", name: "Ether (Wormhole on Solana)", mint: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs" },
  { symbol: "JUP", name: "Jupiter", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" },
  { symbol: "BONK", name: "Bonk", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
  { symbol: "WIF", name: "dogwifhat", mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm" },
  { symbol: "JTO", name: "Jito", mint: "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL" },
  { symbol: "PYTH", name: "Pyth Network", mint: "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3" },
  { symbol: "RAY", name: "Raydium", mint: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R" },
  { symbol: "RENDER", name: "Render", mint: "rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof" },
  { symbol: "HNT", name: "Helium", mint: "hntyVP6YFm1Hg25TN9WGLqM12b8TQmcknKrdu1oxWux" },
  { symbol: "PUMP", name: "Pump", mint: "pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn" },
];

/** A pool thinner than this can print any price; skip it rather than mislead. */
export const MIN_LIQUIDITY_USD = 50_000;

export function dexScreenerUrl(tokens: TrackedToken[]): string {
  return `https://api.dexscreener.com/tokens/v1/solana/${tokens.map((t) => t.mint).join(",")}`;
}

type Rec = Record<string, any>;

export function parseDexScreener(payload: unknown, tokens: TrackedToken[], fetchedAt: string): Instrument[] {
  if (!Array.isArray(payload)) return [];
  const best = new Map<string, { pair: Rec; liq: number; price: number }>();
  for (const pair of payload as Rec[]) {
    if (!pair || pair.chainId !== "solana") continue;
    const mint = pair.baseToken?.address;
    const price = num(pair.priceUsd);
    const liq = num(pair.liquidity?.usd);
    if (typeof mint !== "string" || price === null || price <= 0 || liq === null || liq < MIN_LIQUIDITY_USD) continue;
    const prev = best.get(mint);
    if (!prev || liq > prev.liq) best.set(mint, { pair, liq, price });
  }
  const out: Instrument[] = [];
  for (const token of tokens) {
    const hit = best.get(token.mint);
    if (!hit) continue;
    const { pair, liq, price } = hit;
    const ch = pair.priceChange ?? {};
    out.push({
      id: `crypto:${token.symbol}`,
      group: "crypto",
      symbol: token.symbol,
      name: token.name,
      value: price,
      unit: "usd",
      changeKind: "pct",
      change: { h1: num(ch.h1), h24: num(ch.h24), prior: null },
      cadence: "realtime",
      asOf: fetchedAt,
      observedAt: fetchedAt,
      source: "dexscreener",
      sourceUrl: typeof pair.url === "string" && pair.url.startsWith("https://dexscreener.com/") ? pair.url : "https://dexscreener.com/solana",
      market: {
        liquidityUsd: round(liq, 0),
        volume24hUsd: num(pair.volume?.h24),
        volume1hUsd: num(pair.volume?.h1),
        buys1h: num(pair.txns?.h1?.buys),
        sells1h: num(pair.txns?.h1?.sells),
      },
    });
  }
  return out;
}
