import { test } from "node:test";
import assert from "node:assert/strict";

import { buildMoves, MOVE_THRESHOLDS } from "../src/moves.ts";
import type { CalendarEvent, Filing, Instrument } from "../src/types.ts";

const NOW = "2026-11-23T00:10:00Z";
const NOW_MS = Date.parse(NOW);

function coin(symbol: string, h1: number | null, h24: number | null, extra: Partial<Instrument["market"]> = {}): Instrument {
  return {
    id: `crypto:${symbol}`,
    group: "crypto",
    symbol,
    name: symbol,
    value: 1,
    unit: "usd",
    changeKind: "pct",
    change: { h1, h24, prior: null },
    cadence: "realtime",
    asOf: NOW,
    observedAt: NOW,
    source: "dexscreener",
    sourceUrl: `https://dexscreener.com/solana/${symbol.toLowerCase()}`,
    market: { liquidityUsd: 1e6, volume24hUsd: 24e6, volume1hUsd: 1e6, buys1h: 100, sells1h: 100, ...extra },
  };
}

const quiet = ["SOL", "JUP", "BONK", "WIF", "JTO", "RAY"].map((s) => coin(s, 0.2, 1));

test("no card for an ordinary move", () => {
  assert.deepEqual(buildMoves({ instruments: quiet, calendar: [], filings: [], nowMs: NOW_MS }), []);
});

test("a big 1h move gets a card with flow, volume and breadth context, all sourced", () => {
  const pump = coin("PUMP", 6.2, 11, { buys1h: 900, sells1h: 300, volume1hUsd: 4e6, volume24hUsd: 24e6 });
  const [card] = buildMoves({ instruments: [...quiet, pump], calendar: [], filings: [], nowMs: NOW_MS });
  assert.equal(card.symbol, "PUMP");
  assert.equal(card.window, "1h");
  assert.equal(card.movePct, 6.2);
  assert.match(card.headline, /PUMP is up 6\.2% in the last hour/);
  assert.match(card.caveat, /not proof of cause/i);
  const kinds = card.context.map((c) => c.kind);
  assert.ok(kinds.includes("flow"));
  assert.ok(kinds.includes("breadth"));
  const flow = card.context.find((c) => c.kind === "flow")!;
  assert.match(flow.text, /900 buys vs 300 sells/);
  assert.match(flow.text, /4\.0× its average hour/);
  assert.equal(flow.source, "dexscreener");
  assert.equal(flow.sourceUrl, pump.sourceUrl);
  const breadth = card.context.find((c) => c.kind === "breadth")!;
  assert.match(breadth.text, /only PUMP/i);
});

test("broad market move is called out as market-wide, not token-specific", () => {
  const all = ["SOL", "JUP", "BONK", "WIF", "JTO", "RAY"].map((s) => coin(s, -3.5, -6));
  const cards = buildMoves({ instruments: all, calendar: [], filings: [], nowMs: NOW_MS });
  assert.ok(cards.length >= 1);
  const breadth = cards[0].context.find((c) => c.kind === "breadth")!;
  assert.match(breadth.text, /6 of 6 tracked tokens are down/);
});

test("a macro release or FOMC decision in the window is listed with its time and source", () => {
  const cpi: CalendarEvent = { id: "bls:CPI", kind: "macro", title: "CPI", at: "2026-11-22T23:40:00Z", source: "bls", sourceUrl: "https://www.bls.gov/cpi/" };
  const later: CalendarEvent = { id: "bls:JOBS", kind: "macro", title: "Jobs report", at: "2026-12-04T13:30:00Z", source: "bls", sourceUrl: "https://www.bls.gov/ces/" };
  const [card] = buildMoves({ instruments: [...quiet, coin("SOL2", 5, 5)], calendar: [cpi, later], filings: [], recentEvents: [cpi], nowMs: NOW_MS });
  const macro = card.context.find((c) => c.kind === "macro")!;
  assert.match(macro.text, /CPI was released 30 min before/);
  assert.equal(macro.sourceUrl, "https://www.bls.gov/cpi/");
  assert.ok(!card.context.some((c) => /Jobs report/.test(c.text)), "future events are not context");
});

test("a fresh filing from a crypto-exposed company is listed", () => {
  const f: Filing = { id: "sec:1", ticker: "COIN", company: "Coinbase Global, Inc.", form: "8-K", filedAt: "2026-11-22T22:00:00Z", items: "items 2.02 and 9.01", url: "https://www.sec.gov/Archives/x" };
  const [card] = buildMoves({ instruments: [...quiet, coin("SOL2", -5, -5)], calendar: [], filings: [f], nowMs: NOW_MS });
  const filing = card.context.find((c) => c.kind === "filing")!;
  assert.match(filing.text, /COIN filed an 8-K \(items 2\.02 and 9\.01\) 2h 10m before/);
});

test("odds swings are context; liquidity pulls are flagged", () => {
  const thin = coin("WIF2", 7, 7, { liquidityUsd: 60_000 });
  const odds: Instrument = {
    ...coin("FED", null, null),
    id: "odds:1",
    group: "odds",
    symbol: "25 bps increase",
    name: "Will the Fed increase interest rates by 25 bps after the December 2026 meeting?",
    value: 0.515,
    unit: "probability",
    changeKind: "pts",
    change: { h1: 6, h24: 4, prior: null },
    source: "polymarket",
    sourceUrl: "https://polymarket.com/event/fed",
  };
  const [card] = buildMoves({ instruments: [...quiet, thin, odds], calendar: [], filings: [], nowMs: NOW_MS });
  assert.ok(card.context.some((c) => c.kind === "liquidity" && /\$60K/.test(c.text)));
  const o = card.context.find((c) => c.kind === "odds")!;
  assert.match(o.text, /moved \+6\.0 pts to 52%/);
});

test("thresholds are conservative and cards are capped and ordered by size", () => {
  assert.ok(MOVE_THRESHOLDS.h1 >= 3 && MOVE_THRESHOLDS.h24 >= 8);
  const many = Array.from({ length: 12 }, (_, i) => coin(`T${i}`, 3 + i, 3 + i));
  const cards = buildMoves({ instruments: many, calendar: [], filings: [], nowMs: NOW_MS });
  assert.ok(cards.length <= 5);
  assert.equal(cards[0].symbol, "T11");
  assert.ok(cards.every((c, i) => i === 0 || Math.abs(cards[i - 1].movePct) >= Math.abs(c.movePct)));
  assert.equal(new Set(cards.map((c) => c.id)).size, cards.length);
});

test("missing change data never manufactures a move", () => {
  const blank = coin("NULL", null, null);
  assert.deepEqual(buildMoves({ instruments: [blank], calendar: [], filings: [], nowMs: NOW_MS }), []);
});
