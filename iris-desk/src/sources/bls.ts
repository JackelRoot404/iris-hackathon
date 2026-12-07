import { num, round } from "../csv.ts";
import { easternToUtcIso } from "../time.ts";
import type { CalendarEvent, Instrument } from "../types.ts";

export const BLS_API = "https://api.bls.gov/publicAPI/v1/timeseries/data/";
export const BLS_SERIES = ["CUUR0000SA0", "LNS14000000", "CES0000000001"];
export const BLS_ICS = "https://www.bls.gov/schedule/news_release/bls.ics";

interface Obs {
  ym: string;
  v: number | null;
  footnotes: string[];
}

function series(payload: any, id: string): Obs[] {
  const s = payload?.Results?.series?.find((x: any) => x?.seriesID === id);
  if (!s || !Array.isArray(s.data)) return [];
  return s.data
    .filter((d: any) => /^M(0[1-9]|1[0-2])$/.test(d?.period ?? "") && /^\d{4}$/.test(d?.year ?? ""))
    .map((d: any) => ({
      ym: `${d.year}-${d.period.slice(1)}`,
      v: num(d.value),
      footnotes: (d.footnotes ?? []).map((f: any) => f?.text).filter((t: unknown): t is string => typeof t === "string"),
    }))
    .sort((a: Obs, b: Obs) => (a.ym < b.ym ? 1 : -1));
}

const at = (list: Obs[], ym: string) => list.find((o) => o.ym === ym);
function shift(ym: string, months: number): string {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + months, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function base(id: string, symbol: string, name: string, value: number, unit: Instrument["unit"], asOf: string, fetchedAt: string, url: string): Instrument {
  return {
    id,
    group: "macro",
    symbol,
    name,
    value,
    unit,
    changeKind: "pts",
    change: { h1: null, h24: null, prior: null },
    cadence: "monthly",
    asOf,
    observedAt: fetchedAt,
    source: "bls",
    sourceUrl: url,
  };
}

export function parseBlsApi(payload: unknown, fetchedAt: string): Instrument[] {
  const out: Instrument[] = [];
  // BLS answers rate limits with HTTP 200 and a REQUEST_NOT_PROCESSED status.
  if ((payload as any)?.status !== "REQUEST_SUCCEEDED") return out;
  const cpi = series(payload, "CUUR0000SA0");
  if (cpi[0]?.v != null) {
    const ym = cpi[0].ym;
    const prev = at(cpi, shift(ym, -1));
    const prev2 = at(cpi, shift(ym, -2));
    const yearAgo = at(cpi, shift(ym, -12));
    const gaps = cpi.filter((o) => o.v === null).map((o) => o.ym);
    const note = gaps.length
      ? `BLS did not publish ${gaps.join(", ")} (2025 lapse in appropriations); Iris leaves those months blank.`
      : undefined;
    if (prev?.v != null) {
      const mom = round((cpi[0].v / prev.v - 1) * 100, 2);
      const priorMom = prev2?.v != null ? round((prev.v / prev2.v - 1) * 100, 2) : null;
      out.push({
        ...base("macro:CPI_MOM", "CPI m/m", "Consumer prices, month over month (CPI-U, not seasonally adjusted)", mom, "percent", ym, fetchedAt, "https://www.bls.gov/cpi/"),
        change: { h1: null, h24: null, prior: priorMom === null ? null : round(mom - priorMom, 2) },
        derived: true,
        note,
      });
    }
    if (yearAgo?.v != null) {
      out.push({
        ...base("macro:CPI_YOY", "CPI y/y", "Consumer prices, year over year (CPI-U)", round((cpi[0].v / yearAgo.v - 1) * 100, 2), "percent", ym, fetchedAt, "https://www.bls.gov/cpi/"),
        derived: true,
      });
    }
  }
  const u = series(payload, "LNS14000000");
  if (u[0]?.v != null) {
    const p = at(u, shift(u[0].ym, -1));
    out.push({
      ...base("macro:UNRATE", "Unemployment", "Unemployment rate (seasonally adjusted)", u[0].v, "percent", u[0].ym, fetchedAt, "https://www.bls.gov/cps/"),
      change: { h1: null, h24: null, prior: p?.v != null ? round(u[0].v - p.v, 1) : null },
    });
  }
  const nfp = series(payload, "CES0000000001");
  if (nfp[0]?.v != null) {
    const p = at(nfp, shift(nfp[0].ym, -1));
    if (p?.v != null) {
      const prelim = nfp[0].footnotes.some((f) => /preliminary/i.test(f));
      out.push({
        ...base("macro:NFP", "Payrolls", "Nonfarm payrolls, change on the month (thousands)", Math.round(nfp[0].v - p.v), "thousands", nfp[0].ym, fetchedAt, "https://www.bls.gov/ces/"),
        changeKind: "abs",
        derived: true,
        note: prelim ? "Latest month is preliminary and will be revised." : undefined,
      });
    }
  }
  return out;
}

const RELEASES: Record<string, string> = {
  "Consumer Price Index": "CPI",
  "Employment Situation": "Jobs report",
  "Producer Price Index": "PPI",
  "Job Openings and Labor Turnover Survey": "JOLTS",
  "Employment Cost Index": "Employment cost index",
};

export function parseBlsIcs(text: string, nowMs: number, limit = 6): CalendarEvent[] {
  const out: CalendarEvent[] = [];
  for (const block of text.split("BEGIN:VEVENT").slice(1)) {
    const summary = /SUMMARY:([^\r\n]+)/.exec(block)?.[1]?.trim();
    const dt = /DTSTART;TZID=US-Eastern:(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})/.exec(block);
    if (!summary || !dt || !RELEASES[summary]) continue;
    const iso = easternToUtcIso(+dt[1], +dt[2], +dt[3], +dt[4], +dt[5]);
    if (Date.parse(iso) <= nowMs) continue;
    out.push({
      id: `bls:${RELEASES[summary]}:${iso}`,
      kind: "macro",
      title: RELEASES[summary],
      at: iso,
      source: "bls",
      sourceUrl: "https://www.bls.gov/schedule/news_release/",
      note: `${summary} release, 8:30 or 10:00 a.m. ET per BLS schedule.`,
    });
  }
  out.sort((a, b) => (a.at < b.at ? -1 : 1));
  const seen = new Set<string>();
  return out.filter((e) => (seen.has(e.id) ? false : (seen.add(e.id), true))).slice(0, limit);
}
