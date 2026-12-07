// Judge-runnable proof that real CoinGecko data flows through Iris.
//
//   npm run history:live            (from iris-desk/)
//
// Makes exactly one keyless GET to CoinGecko's public market_chart endpoint
// and runs the body through the same reader, parser and report builder the
// `/v1/history` route uses (`coingeckoReader` → `historyFor` → `parseHistory`),
// so the rows printed are the rows the app would receive. Nothing is retried,
// stored, deployed or polled; no key or account is needed. A rate limit or an
// outage is reported as such and nothing is shown in its place.

import {
  ATTRIBUTION,
  ATTRIBUTION_URL,
  coingeckoConfig,
  coingeckoReader,
  historyFor,
  type HistoryReport,
} from "./history.ts";
import { SeekerError, type SeekerStore } from "./seeker.ts";

export interface LiveReceipt {
  observedAt: string;
  request: string;
  tier: "keyless";
  outboundCalls: number;
  httpStatus: number | null;
  outcome: "ok" | "rate_limited" | "unavailable" | "invalid_response" | "stale" | "error";
}

export interface LiveRun {
  exitCode: 0 | 1 | 2;
  lines: string[];
  receipt: LiveReceipt;
  report?: HistoryReport;
}

function memoryStore(): SeekerStore {
  const m = new Map<string, string>();
  return {
    get: async (k) => m.get(k) ?? null,
    put: async (k, v) => void m.set(k, v),
    putIfAbsent: async (k, v) => {
      if (!m.has(k)) m.set(k, v);
      return m.get(k) as string;
    },
    putIfEquals: async (guard, expected, k, v) => {
      if (m.get(guard) !== expected) return false;
      m.set(k, v);
      return true;
    },
    deleteIfEquals: async (guard, expected, keys) => {
      if (m.get(guard) !== expected) return false;
      for (const k of keys) m.delete(k);
      return true;
    },
    increment: async (k) => {
      const n = Number(m.get(k) ?? "0") + 1;
      m.set(k, String(n));
      return n;
    },
    list: async (prefix, limit) =>
      [...m.entries()]
        .filter(([k]) => k >= prefix)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .slice(0, limit)
        .map(([key, value]) => ({ key, value })),
    delete: async (keys) => {
      for (const k of keys) m.delete(k);
    },
  };
}

const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");
const pct = (n: number) => `${n > 0 ? "+" : ""}${n.toFixed(4)}%`;
const day = (s: string) => s.slice(0, 10);
/** Display only: the report keeps the provider's exact price strings (see --json). */
const usd = (s: string) => Number(s).toFixed(2).padStart(10);

/** One bounded live read. `fetchImpl` and `nowMs` exist for tests. */
export async function runHistoryLive(opts: { fetchImpl?: typeof fetch; nowMs?: number } = {}): Promise<LiveRun> {
  const nowMs = opts.nowMs ?? Date.now();
  const cfg = coingeckoConfig({}); // keyless by design: no key is read here
  const base = opts.fetchImpl ?? fetch;
  const receipt: LiveReceipt = {
    observedAt: iso(nowMs),
    request: `GET ${cfg.url}`,
    tier: "keyless",
    outboundCalls: 0,
    httpStatus: null,
    outcome: "error",
  };
  const counted: typeof fetch = async (input, init) => {
    receipt.outboundCalls += 1;
    const res = await base(input, init);
    receipt.httpStatus = res.status;
    return res;
  };

  try {
    const report = await historyFor(memoryStore(), coingeckoReader(cfg, counted), nowMs);
    receipt.outcome = "ok";
    const lines = [
      "Iris · SOL daily history from CoinGecko (live, one request)",
      "",
      "  UTC day       open (USD)  close (USD)     change",
      ...report.days.map(
        (d) => `  ${day(d.startAt)}    ${usd(d.startPriceUsd)}   ${usd(d.endPriceUsd)}   ${pct(d.changePct).padStart(9)}`,
      ),
      "",
      `  As of ${report.asOf} (end of the last completed UTC day; today's partial tick is dropped).`,
      "  Prices rounded to cents for display; `-- --json` prints the exact values the app receives.",
      "  These are past daily moves a user can choose as a scenario. Not a forecast.",
      `  ${ATTRIBUTION} — ${ATTRIBUTION_URL}`,
    ];
    return { exitCode: 0, lines, receipt, report };
  } catch (e) {
    const code = e instanceof SeekerError ? e.code : "";
    let line: string;
    if (code === "HISTORY_UNAVAILABLE" && receipt.httpStatus === 429) {
      receipt.outcome = "rate_limited";
      line = "CoinGecko rate-limited this request (HTTP 429). Nothing was retried; wait a minute and run it again.";
    } else if (code === "HISTORY_UNAVAILABLE") {
      receipt.outcome = "unavailable";
      line = receipt.httpStatus === null
        ? "CoinGecko could not be reached (network error or 8 s timeout). Nothing is shown in its place."
        : `CoinGecko answered HTTP ${receipt.httpStatus}, not data. Nothing is shown in its place.`;
    } else if (code === "HISTORY_BAD_RESPONSE") {
      receipt.outcome = "invalid_response";
      line = "CoinGecko's response failed Iris's validation, so nothing is shown. Iris never displays unchecked data.";
    } else if (code === "HISTORY_STALE") {
      receipt.outcome = "stale";
      line = "CoinGecko's newest completed day is more than 48 h old, so Iris will not present it as current history.";
    } else {
      receipt.outcome = "error";
      line = `Unexpected failure: ${e instanceof Error ? e.message : String(e)}`;
    }
    return { exitCode: receipt.outcome === "error" ? 1 : 2, lines: [line], receipt };
  }
}
