import { num } from "../csv.ts";
import type { Instrument } from "../types.ts";

export const NYFED_URLS = {
  EFFR: "https://markets.newyorkfed.org/api/rates/unsecured/effr/last/2.json",
  SOFR: "https://markets.newyorkfed.org/api/rates/secured/sofr/last/2.json",
} as const;

const NAMES = { EFFR: "Effective fed funds rate", SOFR: "Secured overnight financing rate" } as const;

export function parseNyFed(payload: any, kind: "EFFR" | "SOFR", fetchedAt: string): Instrument | null {
  const rates = Array.isArray(payload?.refRates) ? payload.refRates.filter((r: any) => r?.type === kind) : [];
  if (!rates.length) return null;
  rates.sort((a: any, b: any) => (a.effectiveDate < b.effectiveDate ? 1 : -1));
  const v = num(rates[0].percentRate);
  if (v === null || typeof rates[0].effectiveDate !== "string") return null;
  const p = rates[1] ? num(rates[1].percentRate) : null;
  const target =
    kind === "EFFR" && num(rates[0].targetRateFrom) !== null && num(rates[0].targetRateTo) !== null
      ? `Target range ${rates[0].targetRateFrom.toFixed(2)}–${rates[0].targetRateTo.toFixed(2)}%.`
      : undefined;
  return {
    id: `rates:${kind}`,
    group: "rates",
    symbol: kind,
    name: NAMES[kind],
    value: v,
    unit: "percent",
    changeKind: "bp",
    change: { h1: null, h24: null, prior: p === null ? null : Math.round((v - p) * 100) },
    cadence: "daily",
    asOf: rates[0].effectiveDate,
    observedAt: fetchedAt,
    source: "nyfed",
    sourceUrl: "https://www.newyorkfed.org/markets/reference-rates/" + kind.toLowerCase(),
    note: target,
  };
}
