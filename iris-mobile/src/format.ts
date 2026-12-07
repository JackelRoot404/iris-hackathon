// Value formatting shared by every screen. A missing number renders as "—".

import type { Instrument } from "./core/board";

export const DASH = "—";

export function price(n: number): string {
  if (n >= 1000) return `$${n.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  if (n >= 1) return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (n >= 0.01) return `$${n.toFixed(4)}`;
  // Small-unit tokens: four significant figures.
  return `$${n.toPrecision(4)}`;
}

export function value(i: Instrument): string {
  switch (i.unit) {
    case "usd":
      return price(i.value);
    case "percent":
      return `${i.value.toFixed(2)}%`;
    case "probability":
      return `${Math.round(i.value * 100)}%`;
    case "rate":
      return i.value >= 100 ? i.value.toFixed(2) : i.value.toFixed(4);
    case "thousands":
      return `${i.value > 0 ? "+" : ""}${i.value.toLocaleString("en-US")}K`;
    default:
      return String(i.value);
  }
}

export function signed(n: number | null, digits = 2, suffix = ""): string {
  if (n === null) return DASH;
  return `${n > 0 ? "+" : ""}${n.toFixed(digits)}${suffix}`;
}

/** The single most relevant change for a board row. */
export function headlineChange(i: Instrument): { text: string; n: number | null; label: string } {
  if (i.cadence === "realtime") {
    const n = i.change.h24;
    return { text: i.changeKind === "pts" ? signed(n, 1, " pts") : signed(n, 2, "%"), n, label: "24h" };
  }
  const n = i.change.prior;
  const text =
    i.changeKind === "bp" ? (n === null ? DASH : `${n > 0 ? "+" : ""}${n} bp`) : i.changeKind === "pts" ? signed(n, 2, " pts") : signed(n, 2, "%");
  return { text, n, label: i.cadence === "monthly" ? "vs prior month" : "vs prior day" };
}

export function compactUsd(n: number | null): string {
  if (n === null) return DASH;
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `$${Math.round(n / 1e3)}K`;
  return `$${Math.round(n)}`;
}

export const utc = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

export function asOfLabel(i: Instrument): string {
  if (i.cadence === "realtime") return utc(i.observedAt);
  if (i.cadence === "monthly") {
    const [y, m] = i.asOf.split("-").map(Number);
    return `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1]} ${y}`;
  }
  return i.asOf;
}

export function ago(fromMs: number, nowMs: number): string {
  const mins = Math.floor(Math.max(0, nowMs - fromMs) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const h = Math.floor(mins / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

export function until(toMs: number, nowMs: number): string {
  const mins = Math.max(0, Math.round((toMs - nowMs) / 60_000));
  if (mins < 60) return `in ${mins} min`;
  const h = Math.floor(mins / 60);
  if (h < 48) return `in ${h}h ${mins % 60}m`;
  return `in ${Math.floor(h / 24)}d ${h % 24}h`;
}

export function easternLabel(iso: string): string {
  // Display in New York time for US releases; computed without Intl tz data.
  const ms = Date.parse(iso);
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const dstStart = Date.UTC(y, 2, 8 + ((7 - new Date(Date.UTC(y, 2, 8)).getUTCDay()) % 7), 7);
  const dstEnd = Date.UTC(y, 10, 1 + ((7 - new Date(Date.UTC(y, 10, 1)).getUTCDay()) % 7), 6);
  const dst = ms >= dstStart && ms < dstEnd;
  const et = new Date(ms - (dst ? 4 : 5) * 3600_000);
  const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][et.getUTCDay()];
  const mo = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][et.getUTCMonth()];
  const hh = et.getUTCHours();
  const mm = String(et.getUTCMinutes()).padStart(2, "0");
  return `${wd} ${mo} ${et.getUTCDate()}, ${((hh + 11) % 12) + 1}:${mm} ${hh < 12 ? "am" : "pm"} ET`;
}

export const SOURCE_NAMES: Record<string, string> = {
  dexscreener: "DEX Screener",
  treasury: "U.S. Treasury",
  nyfed: "New York Fed",
  ecb: "ECB",
  bls: "BLS",
  polymarket: "Polymarket",
  sec: "SEC EDGAR",
  fed: "Federal Reserve",
  fixture: "Demo data",
  iris: "Iris",
};
