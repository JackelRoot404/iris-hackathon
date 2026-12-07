// Command bar search: ticker first, then name, then group keywords.

import type { Group, Instrument } from "./board";

const GROUP_WORDS: Record<Group, string[]> = {
  crypto: ["crypto", "token", "coin", "solana"],
  rates: ["rates", "yield", "treasury", "bond", "fed", "funds", "sofr"],
  fx: ["fx", "forex", "currency", "eur", "usd", "jpy", "gbp"],
  macro: ["macro", "cpi", "inflation", "jobs", "payrolls", "unemployment", "bls"],
  odds: ["odds", "polymarket", "prediction", "fed", "bet"],
};

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9.%]/g, "");

export function searchInstruments(list: Instrument[], query: string, limit = 12): Instrument[] {
  const q = norm(query);
  if (!q) return [];
  const scored: { i: Instrument; s: number }[] = [];
  for (const i of list) {
    const sym = norm(i.symbol);
    const id = norm(i.id.split(":")[1] ?? "");
    const name = norm(i.name);
    let s = 0;
    if (sym === q || id === q) s = 100;
    else if (sym.startsWith(q) || id.startsWith(q)) s = 80;
    else if (id.endsWith(q) || sym.endsWith(q)) s = 70;
    else if (name.includes(q)) s = 50;
    else if (GROUP_WORDS[i.group].some((w) => w.startsWith(q) || q.startsWith(w))) s = 20;
    if (s) scored.push({ i, s });
  }
  return scored
    .sort((a, b) => b.s - a.s || a.i.symbol.length - b.i.symbol.length)
    .slice(0, limit)
    .map((x) => x.i);
}
