import { easternToUtcIso } from "../time.ts";
import type { CalendarEvent } from "../types.ts";

export const FOMC_URL = "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm";
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/**
 * Scheduled FOMC decisions. The statement is released at 2:00 p.m. ET on the
 * last day of the meeting; an asterisk marks meetings with a Summary of
 * Economic Projections.
 */
export function parseFomc(html: string, nowMs: number, limit = 3): CalendarEvent[] {
  const out: CalendarEvent[] = [];
  const heads = [...html.matchAll(/(\d{4}) FOMC Meetings/g)];
  heads.forEach((h, idx) => {
    const year = Number(h[1]);
    const seg = html.slice(h.index, heads[idx + 1]?.index ?? html.length);
    for (const m of seg.matchAll(/fomc-meeting__month[^>]*>\s*<strong>([^<]+)<\/strong>[\s\S]*?fomc-meeting__date[^>]*>([^<]+)</g)) {
      const monthName = m[1].trim().split("/").pop()!;
      const month = MONTHS.indexOf(monthName) + 1;
      const dates = m[2].trim();
      const lastDay = Number(/(\d+)\*?\s*$/.exec(dates.replace(/\(.*\)/, "").trim())?.[1]);
      if (!month || !lastDay) continue;
      const sep = dates.includes("*");
      // A meeting printed under "January" whose month index is lower than the
      // previous row (e.g. Jan after Dec) belongs to the next year.
      const at = easternToUtcIso(year, month, lastDay, 14, 0);
      out.push({
        id: `fomc:${at}`,
        kind: "fomc",
        title: "FOMC rate decision",
        at,
        source: "fed",
        sourceUrl: FOMC_URL,
        note: sep ? "Includes the Summary of Economic Projections and a press conference." : "Statement at 2:00 p.m. ET, press conference at 2:30 p.m.",
      });
    }
  });
  const seen = new Set<string>();
  return out
    .filter((e) => Date.parse(e.at) > nowMs)
    .sort((a, b) => (a.at < b.at ? -1 : 1))
    .filter((e) => (seen.has(e.at) ? false : (seen.add(e.at), true)))
    .slice(0, limit);
}
