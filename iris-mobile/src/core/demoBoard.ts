// Labelled demo board for when the app is not connected to staging. Every
// value has source "fixture" and the UI says DEMO DATA wherever it appears.

import type { Group, Unit } from "./board";

const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");

type Row = [string, Group, string, string, number, Unit, "pct" | "bp" | "pts" | "abs", number | null, number | null, number | null, "realtime" | "daily" | "monthly"];

const ROWS: Row[] = [
  ["crypto:SOL", "crypto", "SOL", "Solana", 150.25, "usd", "pct", 0.4, 1.2, null, "realtime"],
  ["crypto:BTC", "crypto", "BTC", "Bitcoin", 61200, "usd", "pct", 0.2, 1.6, null, "realtime"],
  ["crypto:ETH", "crypto", "ETH", "Ether", 1720, "usd", "pct", -0.1, 2.2, null, "realtime"],
  ["crypto:JUP", "crypto", "JUP", "Jupiter", 0.224, "usd", "pct", 4.6, 9.1, null, "realtime"],
  ["crypto:BONK", "crypto", "BONK", "Bonk", 0.00000206, "usd", "pct", -0.1, 1.9, null, "realtime"],
  ["rates:UST2Y", "rates", "US 2Y", "US Treasury 2-year note", 4.63, "percent", "bp", null, null, -13, "daily"],
  ["rates:UST10Y", "rates", "US 10Y", "US Treasury 10-year note", 4.92, "percent", "bp", null, null, -12, "daily"],
  ["rates:EFFR", "rates", "EFFR", "Effective fed funds rate", 3.88, "percent", "bp", null, null, 0, "daily"],
  ["fx:EURUSD", "fx", "EUR/USD", "Euro in USD", 1.099, "rate", "pct", null, null, -0.02, "daily"],
  ["fx:EURJPY", "fx", "EUR/JPY", "Euro in JPY", 174.35, "rate", "pct", null, null, -0.85, "daily"],
  ["macro:CPI_MOM", "macro", "CPI m/m", "Consumer prices, month over month", 0.17, "percent", "pts", null, null, -0.42, "monthly"],
  ["macro:UNRATE", "macro", "Unemployment", "Unemployment rate", 4.1, "percent", "pts", null, null, -0.1, "monthly"],
  ["odds:demo1", "odds", "25 bps hike", "Will the Fed raise rates 25 bps in January?", 0.52, "probability", "pts", 1, 5, null, "realtime"],
];

export function demoBoard(nowMs: number) {
  const at = iso(nowMs);
  const day = at.slice(0, 10);
  const month = at.slice(0, 7);
  const instruments = ROWS.map(([id, group, symbol, name, value, unit, changeKind, h1, h24, prior, cadence]) => ({
    id,
    group,
    symbol,
    name,
    value,
    unit,
    changeKind,
    change: { h1, h24, prior },
    cadence,
    asOf: cadence === "realtime" ? at : cadence === "daily" ? day : month,
    observedAt: at,
    source: "fixture",
    sourceUrl: "https://irisdata.tech/",
    note: "Demo data, not a market price.",
  }));
  return {
    schemaVersion: 2,
    kind: "iris_board",
    environment: "demo",
    generatedAt: at,
    instruments,
    calendar: [
      { id: "demo:fomc", kind: "fomc", title: "FOMC rate decision", at: iso(nowMs + 16 * 86400_000), source: "fixture", sourceUrl: "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm" },
      { id: "demo:cpi", kind: "macro", title: "CPI", at: iso(nowMs + 17 * 86400_000), source: "fixture", sourceUrl: "https://www.bls.gov/schedule/news_release/cpi.htm" },
    ],
    filings: [],
    moves: [
      {
        id: `move:demo:JUP:${at}`,
        instrumentId: "crypto:JUP",
        symbol: "JUP",
        window: "1h",
        movePct: 4.6,
        observedAt: at,
        headline: "JUP is up 4.6% in the last hour.",
        context: [
          { kind: "flow", text: "900 buys vs 300 sells in the last hour; volume $1.2M, 3.1× its average hour.", at, source: "fixture", sourceUrl: null },
          { kind: "breadth", text: "Only JUP is up more than 1% this hour among 5 tracked tokens: the move looks specific to it.", at, source: "fixture", sourceUrl: null },
        ],
        caveat: "Demo card. Context Iris could see in the same window, not proof of cause.",
      },
    ],
    sources: [{ source: "fixture", ok: true, observedAt: at }],
    attribution: ["Demo data generated on this phone. Not market data."],
  };
}
