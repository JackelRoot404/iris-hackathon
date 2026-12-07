import { num, round } from "../csv.ts";
import type { Instrument } from "../types.ts";

export const POLYMARKET_TAGS = { fed: 159, crypto: 21 } as const;
export const polymarketUrl = (tagId: number) =>
  `https://gamma-api.polymarket.com/markets?limit=6&active=true&closed=false&order=volume24hr&ascending=false&tag_id=${tagId}`;

/**
 * Undecided yes/no markets (3–97 %) from each tag list, highest 24h volume
 * first. Values are the market's own price for "Yes", not an Iris forecast.
 */
export function parsePolymarket(lists: unknown[], fetchedAt: string, limit = 8): Instrument[] {
  const out: Instrument[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const m of list as any[]) {
      if (!m || m.closed || !m.active || typeof m.id !== "string" || seen.has(m.id)) continue;
      let outcomes: unknown;
      let prices: unknown;
      try {
        outcomes = JSON.parse(m.outcomes);
        prices = JSON.parse(m.outcomePrices);
      } catch {
        continue;
      }
      if (!Array.isArray(outcomes) || !Array.isArray(prices) || outcomes[0] !== "Yes" || outcomes[1] !== "No") continue;
      const yes = num(prices[0]);
      if (yes === null || yes < 0.03 || yes > 0.97) continue;
      const slug = m.events?.[0]?.slug;
      if (typeof slug !== "string" || !/^[a-z0-9-]+$/.test(slug)) continue;
      seen.add(m.id);
      const pts = (x: unknown) => {
        const v = num(x);
        return v === null ? null : round(v * 100, 1);
      };
      out.push({
        id: `odds:${m.id}`,
        group: "odds",
        symbol: typeof m.groupItemTitle === "string" && m.groupItemTitle ? m.groupItemTitle : "Yes",
        name: String(m.question).slice(0, 140),
        value: yes,
        unit: "probability",
        changeKind: "pts",
        change: { h1: pts(m.oneHourPriceChange), h24: pts(m.oneDayPriceChange), prior: null },
        cadence: "realtime",
        asOf: typeof m.updatedAt === "string" ? m.updatedAt.replace(/\.\d+Z$/, "Z") : fetchedAt,
        observedAt: fetchedAt,
        source: "polymarket",
        sourceUrl: `https://polymarket.com/event/${slug}`,
        note: typeof m.events?.[0]?.title === "string" ? m.events[0].title : undefined,
        market: { liquidityUsd: num(m.liquidityNum), volume24hUsd: num(m.volume24hr), volume1hUsd: null, buys1h: null, sells1h: null },
      });
    }
  }
  return out
    .sort((a, b) => (b.market?.volume24hUsd ?? 0) - (a.market?.volume24hUsd ?? 0))
    .slice(0, limit);
}
