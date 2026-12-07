import { num, parseCsv, round } from "../csv.ts";
import { usDate } from "../time.ts";
import type { Instrument } from "../types.ts";

export function treasuryUrl(year: number): string {
  return `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${year}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${year}&page&_format=csv`;
}
const PAGE = "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve";

const POINTS: [string, string, string][] = [
  ["3 Mo", "UST3M", "3-month bill"],
  ["2 Yr", "UST2Y", "2-year note"],
  ["10 Yr", "UST10Y", "10-year note"],
  ["30 Yr", "UST30Y", "30-year bond"],
];

export function parseTreasuryCsv(text: string, fetchedAt: string): Instrument[] {
  const rows = parseCsv(text);
  if (rows.length < 3) return [];
  const header = rows[0];
  const dated = rows
    .slice(1)
    .map((r) => ({ date: usDate(r[0] ?? ""), r }))
    .filter((x): x is { date: string; r: string[] } => x.date !== null)
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  if (dated.length < 2) return [];
  const [latest, prior] = dated;
  const col = (label: string) => header.indexOf(label);
  const out: Instrument[] = [];
  const vals: Record<string, number> = {};
  for (const [label, sym, name] of POINTS) {
    const i = col(label);
    if (i < 0) continue;
    const v = num(latest.r[i]);
    const p = num(prior.r[i]);
    if (v === null) continue;
    vals[sym] = v;
    out.push(instrument(`rates:${sym}`, sym.replace("UST", "US "), `US Treasury ${name}`, v, p, latest.date, fetchedAt));
  }
  if (vals.UST10Y !== undefined && vals.UST2Y !== undefined) {
    const i10 = col("10 Yr");
    const i2 = col("2 Yr");
    const p10 = num(prior.r[i10]);
    const p2 = num(prior.r[i2]);
    const spread = round(vals.UST10Y - vals.UST2Y, 2);
    const priorSpread = p10 !== null && p2 !== null ? round(p10 - p2, 2) : null;
    out.push({
      ...instrument("rates:US10Y2Y", "10s2s", "10-year minus 2-year spread", spread, priorSpread, latest.date, fetchedAt),
      derived: true,
      note: "Derived by Iris from the two Treasury par yields above.",
    });
  }
  return out;
}

function instrument(id: string, symbol: string, name: string, v: number, p: number | null, asOf: string, fetchedAt: string): Instrument {
  return {
    id,
    group: "rates",
    symbol,
    name,
    value: v,
    unit: "percent",
    changeKind: "bp",
    change: { h1: null, h24: null, prior: p === null ? null : Math.round((v - p) * 100) },
    cadence: "daily",
    asOf,
    observedAt: fetchedAt,
    source: "treasury",
    sourceUrl: PAGE,
  };
}
