import { isoSeconds } from "../time.ts";
import type { Filing } from "../types.ts";

/** Crypto-exposed public companies whose 8-Ks often move crypto. */
export const SEC_COMPANIES = [
  { ticker: "COIN", cik: "0001679788" },
  { ticker: "MSTR", cik: "0001050446" },
  { ticker: "HOOD", cik: "0001783879" },
  { ticker: "CRCL", cik: "0001876042" },
];
export const secAtomUrl = (cik: string) =>
  `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${cik}&type=8-K&dateb=&owner=include&count=10&output=atom`;

const decode = (s: string) =>
  s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");

export function parseSecAtom(xml: string, ticker: string, limit = 3): Filing[] {
  const company = decode(/<conformed-name>([^<]+)<\/conformed-name>/.exec(xml)?.[1] ?? ticker);
  const out: Filing[] = [];
  for (const entry of xml.split("<entry>").slice(1)) {
    const form = /<filing-type>([^<]+)<\/filing-type>/.exec(entry)?.[1]?.trim();
    const acc = /<accession-number>([^<]+)<\/accession-number>/.exec(entry)?.[1]?.trim();
    const href = /<filing-href>([^<]+)<\/filing-href>/.exec(entry)?.[1]?.trim();
    const updated = /<updated>([^<]+)<\/updated>/.exec(entry)?.[1]?.trim();
    const items = decode(/<items-desc>([^<]*)<\/items-desc>/.exec(entry)?.[1]?.trim() ?? "");
    if (!form || !acc || !href || !updated || !href.startsWith("https://www.sec.gov/Archives/")) continue;
    const ms = Date.parse(updated);
    if (!Number.isFinite(ms)) continue;
    out.push({ id: `sec:${acc}`, ticker, company, form, filedAt: isoSeconds(ms), items, url: href });
    if (out.length >= limit) break;
  }
  return out;
}
