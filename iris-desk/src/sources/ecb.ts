import { num, parseCsv, round } from "../csv.ts";
import type { Instrument } from "../types.ts";

export const ECB_CURRENCIES = ["USD", "JPY", "GBP", "CNY", "CAD", "CHF"] as const;
export const ECB_URL = `https://data-api.ecb.europa.eu/service/data/EXR/D.${ECB_CURRENCIES.join("+")}.EUR.SP00.A?lastNObservations=2&format=csvdata`;

/** ECB euro reference rates, as published: units of currency per 1 euro. */
export function parseEcbCsv(text: string, fetchedAt: string): Instrument[] {
  const rows = parseCsv(text);
  if (rows.length < 2) return [];
  const h = rows[0];
  const iCur = h.indexOf("CURRENCY");
  const iDate = h.indexOf("TIME_PERIOD");
  const iVal = h.indexOf("OBS_VALUE");
  if (iCur < 0 || iDate < 0 || iVal < 0) return [];
  const by = new Map<string, { date: string; v: number }[]>();
  for (const r of rows.slice(1)) {
    const v = num(r[iVal]);
    if (v === null || v <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(r[iDate] ?? "")) continue;
    const list = by.get(r[iCur]) ?? [];
    list.push({ date: r[iDate], v });
    by.set(r[iCur], list);
  }
  const out: Instrument[] = [];
  for (const cur of ECB_CURRENCIES) {
    const list = (by.get(cur) ?? []).sort((a, b) => (a.date < b.date ? 1 : -1));
    if (!list.length) continue;
    const [latest, prior] = list;
    out.push({
      id: `fx:EUR${cur}`,
      group: "fx",
      symbol: `EUR/${cur}`,
      name: `Euro in ${cur} (ECB reference rate)`,
      value: latest.v,
      unit: "rate",
      changeKind: "pct",
      change: { h1: null, h24: null, prior: prior ? round((latest.v / prior.v - 1) * 100, 2) : null },
      cadence: "daily",
      asOf: latest.date,
      observedAt: fetchedAt,
      source: "ecb",
      sourceUrl: `https://data.ecb.europa.eu/data/datasets/EXR/EXR.D.${cur}.EUR.SP00.A`,
      note: "Published once a business day around 16:00 CET; for information only.",
    });
  }
  return out;
}
