// Board contract shared by the desk worker and the Seeker client.
//
// Honesty rules (docs/DATA_LAYER_DESIGN.md): a missing number is null, never 0;
// every value carries its source, a link back to it, and the time it describes.

export type Group = "crypto" | "rates" | "fx" | "macro" | "odds";
export type Cadence = "realtime" | "daily" | "monthly";
export type SourceId = "dexscreener" | "treasury" | "nyfed" | "ecb" | "bls" | "polymarket" | "sec" | "fed";

export interface Instrument {
  /** Stable id, e.g. "crypto:SOL", "rates:UST10Y". */
  id: string;
  group: Group;
  symbol: string;
  name: string;
  value: number;
  unit: "usd" | "percent" | "rate" | "probability" | "index" | "thousands";
  /** How the change fields are expressed. */
  changeKind: "pct" | "bp" | "pts" | "abs";
  change: { h1: number | null; h24: number | null; prior: number | null };
  cadence: Cadence;
  /** The period the value describes: an ISO instant for realtime, a date or month otherwise. */
  asOf: string;
  /** When Iris read it from the source. */
  observedAt: string;
  source: SourceId;
  sourceUrl: string;
  derived?: boolean;
  note?: string;
  market?: { liquidityUsd: number | null; volume24hUsd: number | null; volume1hUsd: number | null; buys1h: number | null; sells1h: number | null };
}

export interface CalendarEvent {
  id: string;
  kind: "macro" | "fomc";
  title: string;
  /** UTC instant of the release or decision. */
  at: string;
  source: SourceId;
  sourceUrl: string;
  note?: string;
}

export interface Filing {
  id: string;
  ticker: string;
  company: string;
  form: string;
  filedAt: string;
  items: string;
  url: string;
}

export interface SourceStatus {
  source: SourceId;
  ok: boolean;
  observedAt: string | null;
  error?: string;
}

export interface ContextItem {
  kind: "flow" | "liquidity" | "breadth" | "macro" | "fomc" | "odds" | "filing" | "rates" | "none";
  text: string;
  at: string | null;
  source: SourceId | "iris";
  sourceUrl: string | null;
}

export interface MoveCard {
  id: string;
  instrumentId: string;
  symbol: string;
  window: "1h" | "24h";
  movePct: number;
  observedAt: string;
  headline: string;
  context: ContextItem[];
  caveat: string;
}

export interface Board {
  schemaVersion: 2;
  kind: "iris_board";
  generatedAt: string;
  environment: "staging";
  instruments: Instrument[];
  calendar: CalendarEvent[];
  filings: Filing[];
  moves: MoveCard[];
  sources: SourceStatus[];
  attribution: string[];
}

export const ATTRIBUTION = [
  "Crypto prices: DEX Screener (Solana pools).",
  "Treasury yields: U.S. Department of the Treasury.",
  "© Federal Reserve Bank of New York. Content from the New York Fed subject to the Terms of Use at newyorkfed.org. The New York Fed does not endorse Iris.",
  "Source: ECB statistics.",
  "Source: U.S. Bureau of Labor Statistics.",
  "FOMC calendar: Board of Governors of the Federal Reserve System.",
  "Prediction-market odds: Polymarket. Odds are market prices, not forecasts by Iris.",
  "Filings: SEC EDGAR.",
];
