// Brief + Cut I UI model. Pure display/navigation logic only: it consumes
// values the existing parsers and exact core already produced, and never
// reads, clones or substitutes a raw reader result.
import type { ExactScenario, HistoryDay } from "./core/perps";
import type { PhoenixPerpsReport } from "./core/perpsPhoenix";
import { exactUsd, phoenixView, type PhoenixView } from "./core/perpsPhoenixView";

export type PrimaryPage = "position" | "context" | "sources";
export type SecondaryScreen = "desk" | "moves" | "calendar" | "alerts" | "account";
export interface NavItem { id: PrimaryPage; label: string; icon: PrimaryPage; selected: boolean; accessibilityLabel: string }

export const PRIMARY_PAGES: readonly PrimaryPage[] = ["position", "context", "sources"];
const PAGE_LABEL: Record<PrimaryPage, string> = { position: "Position", context: "Context", sources: "Sources" };
const PAGE_HINT: Record<PrimaryPage, string> = {
  position: "Position: the chosen position and scenario result",
  context: "Context: history, the next sourced event and market screens",
  sources: "Sources: provenance, every subaccount and limits",
};
/** The bottom chrome. A secondary screen is not a tab: while one is open no
 *  primary item claims selection. */
export function primaryNav(page: PrimaryPage, secondary: SecondaryScreen | null): NavItem[] {
  return PRIMARY_PAGES.map((id) => ({ id, label: PAGE_LABEL[id], icon: id, selected: secondary === null && page === id, accessibilityLabel: PAGE_HINT[id] }));
}
export const SECONDARY_TITLES: Record<SecondaryScreen, string> = { desk: "Market desk", moves: "Market moves", calendar: "Market calendar", alerts: "Alerts & evidence", account: "Account & access" };
/** Retained market screens, linked from Context and from Account. */
export const CONTEXT_LINKS: readonly SecondaryScreen[] = ["desk", "moves", "calendar", "alerts"];
export const ACCOUNT_LINKS: readonly SecondaryScreen[] = ["desk", "moves", "calendar", "alerts"];
export type Capability = "position" | "scenario" | "consent" | "history" | "event" | "provenance" | "desk" | "watchlist" | "holdings" | "review" | "moves" | "calendar" | "alerts" | "evidence" | "connection";
export type CapabilityHome = { page: PrimaryPage } | { screen: SecondaryScreen };
/** The native migration map (sketches/002-professional/NATIVE-ADAPTATION.md). */
export const CAPABILITY_HOME: Record<Capability, CapabilityHome> = {
  position: { page: "position" },
  scenario: { page: "position" },
  consent: { page: "position" },
  history: { page: "context" },
  event: { page: "context" },
  provenance: { page: "sources" },
  desk: { screen: "desk" },
  watchlist: { screen: "desk" },
  holdings: { screen: "desk" },
  review: { screen: "desk" },
  moves: { screen: "moves" },
  calendar: { screen: "calendar" },
  alerts: { screen: "alerts" },
  evidence: { screen: "alerts" },
  connection: { screen: "account" },
};

export interface NavState { page: PrimaryPage; secondary: SecondaryScreen | null; detailId: string | null; eventId: string | null; holdingOpen: boolean; reviewOpen: boolean }
export const ROOT_NAV: NavState = { page: "position", secondary: null, detailId: null, eventId: null, holdingOpen: false, reviewOpen: false };
/** A primary item closes every secondary and inner view. */
export function goPrimary(_s: NavState, page: PrimaryPage): NavState { return { ...ROOT_NAV, page }; }
/** A secondary screen keeps the page it was opened from, and starts clean. */
export function openSecondary(s: NavState, screen: SecondaryScreen): NavState { return { ...ROOT_NAV, page: s.page, secondary: screen }; }
/** A notification opens its exact evidence inside Alerts. */
export function openNotification(s: NavState, id: string): NavState { return { ...ROOT_NAV, page: s.page, secondary: "alerts", eventId: id }; }
/** Innermost view first; null only on the root Position page (let Android exit). */
export function backStep(s: NavState): NavState | null {
  if (s.holdingOpen) return { ...s, holdingOpen: false };
  if (s.reviewOpen) return { ...s, reviewOpen: false };
  if (s.detailId !== null) return { ...s, detailId: null };
  if (s.eventId !== null) return { ...s, eventId: null };
  if (s.secondary !== null) return { ...s, secondary: null };
  if (s.page !== "position") return { ...s, page: "position" };
  return null;
}

export type PctInput = { ok: true; value: number; text: string } | { ok: false; reason: string };
const PCT_REASON = "Enter a move from −50% to +50%, with up to four decimal places.";
/** Custom percent as typed or as displayed: ASCII "-", Unicode "−" or an
 *  explicit "+", at most two integer and four fraction digits, |x| ≤ 50.
 *  The canonical text keeps every typed digit (trailing zeros dropped), so
 *  the exact core sees the same ten-thousandths the user chose. */
export function normalizePct(raw: string): PctInput {
  const m = /^([+\-\u2212]?)(\d{1,2})(?:\.(\d{1,4}))?$/.exec(raw.trim());
  if (!m) return { ok: false, reason: PCT_REASON };
  const int = m[2].replace(/^0+(?=\d)/, ""), frac = (m[3] ?? "").replace(/0+$/, "");
  if (Number(int) > 50 || (int === "50" && frac)) return { ok: false, reason: PCT_REASON };
  const zero = int === "0" && !frac;
  const text = `${!zero && m[1] && m[1] !== "+" ? "-" : ""}${int}${frac ? `.${frac}` : ""}`;
  return { ok: true, value: Number(text), text };
}
/** Canonical percent text with an explicit sign: "−5%", "+3%", "0%". */
export function displayPct(text: string): string {
  if (/^-/.test(text)) return `\u2212${text.slice(1)}%`;
  return /^0(?:\.0*)?$/.test(text) ? "0%" : `+${text}%`;
}

export interface Rail { scale: number; left: string; center: "0"; right: string; dot: number; rangeStart: number; rangeWidth: number; direction: "down" | "up" | "flat"; caption: string; accessibilityLabel: string }
/** Adaptive rail: at least ±10%, widened in steps of 10 only when the chosen
 *  move is larger; zero is always the centre (0.5). */
export function adaptiveRail(pct: number): Rail {
  const scale = Math.max(10, Math.ceil(Math.abs(pct) / 10) * 10);
  const dot = (scale + pct) / (2 * scale);
  const rangeWidth = Math.abs(pct) / (2 * scale);
  return {
    scale, left: `\u2212${scale}%`, center: "0", right: `+${scale}%`,
    dot, rangeStart: pct < 0 ? dot : 0.5, rangeWidth,
    direction: pct < 0 ? "down" : pct > 0 ? "up" : "flat",
    caption: "Mark at 0 · adaptive scale",
    accessibilityLabel: `Chosen ${displayPct(String(pct))} move on a ±${scale}% scale centred on the mark. Not a market chart.`,
  };
}

export type BriefResult =
  | { kind: "result"; heading: string; change: string; price: string; tone: "down" | "up" | "flat"; pct: string; rail: Rail; crossing: string; accessibilityLabel: string }
  | { kind: "unavailable"; title: string; reason: string }
  | { kind: "invalid"; reason: string };
/** Exact venue/core decimal with an explicit sign: "−$75", "+$45", "$0".
 *  Wraps exactUsd (grouping only, no rounding) and changes only the sign. */
export function signedUsd(v: string | null): string {
  const text = exactUsd(v);
  if (text === "Unavailable") return text;
  if (text.startsWith("-")) return `\u2212${text.slice(1)}`;
  return /[1-9]/.test(text) ? `+${text}` : text;
}
const CROSSING = {
  none: "No liquidation boundary available.",
  crosses: "This chosen price crosses the synthetic liquidation estimate. A comparison, not a liquidation calculation.",
  clear: "This chosen price does not cross the synthetic estimate. Not a safety guarantee.",
};
/** The joined result panel. The scenario comes from the panel's own call to
 *  the exact demo core; this only chooses sign, tone and wording. */
export function briefResult(i: { gate: string | null; input: PctInput; scenario: ExactScenario | null }): BriefResult {
  if (i.gate !== null) return { kind: "unavailable", title: "Scenario unavailable", reason: i.gate };
  if (!i.input.ok) return { kind: "invalid", reason: i.input.reason };
  if (!i.scenario) return { kind: "unavailable", title: "Scenario unavailable", reason: "The exact core refused these inputs. Nothing has been estimated." };
  const s = i.scenario, pct = displayPct(i.input.text);
  const change = signedUsd(s.pnlChangeUsd), price = exactUsd(s.priceUsd);
  const tone = s.pnlChangeUsd.startsWith("-") ? "down" : /[1-9]/.test(s.pnlChangeUsd) ? "up" : "flat";
  return {
    kind: "result", heading: "DEMO · PRICE-ONLY PNL CHANGE", change, price, tone, pct,
    rail: adaptiveRail(i.input.value),
    crossing: s.crossesEstimate === null ? CROSSING.none : s.crossesEstimate ? CROSSING.crosses : CROSSING.clear,
    accessibilityLabel: `Demo price-only PnL change ${change} at synthetic scenario price ${price} for a ${pct} move. Not a forecast.`,
  };
}

export interface HistoryBar { key: string; changePct: number; direction: "down" | "up" | "flat"; magnitude: number; label: string }
/** One bar per listed day, exactly the listed change, signed around zero and
 *  scaled to the largest listed move. */
export function historyBars(days: HistoryDay[]): HistoryBar[] {
  const max = Math.max(0, ...days.map((d) => Math.abs(d.changePct)));
  return days.map((d) => {
    const direction = d.changePct < 0 ? "down" : d.changePct > 0 ? "up" : "flat";
    const abs = Math.abs(d.changePct).toFixed(2);
    return { key: d.endAt, changePct: d.changePct, direction, magnitude: max ? Math.abs(d.changePct) / max : 0, label: direction === "down" ? `\u2212${abs}%` : direction === "up" ? `+${abs}%` : `${abs}%` };
  });
}
export interface HistoryChoice { enabled: boolean; pctText: string; label: string; accessibilityLabel: string; selection: string; reason: string | null; returnToPosition: boolean }
/** Applying a listed day is the user's explicit act, allowed only where a
 *  scenario already exists; it never resets to, or substitutes, a demo. */
export function historyChoice(d: HistoryDay, c: { scenarioAvailable: boolean; expired: boolean; mode: "live" | "demo" }): HistoryChoice {
  const pct = normalizePct(d.changePct.toFixed(4));
  const pctText = pct.ok ? pct.text : "";
  const shown = pct.ok ? displayPct(pct.text) : "unavailable";
  const reason = !pct.ok || Math.abs(d.changePct) > 50 ? "Outside the ±50% scenario range."
    : c.expired ? "History cache expired. Read again before selecting a move."
    : !c.scenarioAvailable ? "Applying history needs a position a scenario can use; no position or sample is substituted."
    : null;
  return {
    enabled: reason === null, pctText, label: `Use ${shown}`,
    accessibilityLabel: `Use ${shown} ${c.mode === "demo" ? "synthetic" : "CoinGecko"} daily move ending ${d.endAt.slice(0, 10)}`,
    selection: `${d.startAt.slice(0, 10)} → ${d.endAt.slice(0, 10)} UTC (${c.mode === "demo" ? "synthetic" : "CoinGecko"})`,
    reason, returnToPosition: reason === null,
  };
}

/** Screen-reader announcement for an applied history move: the exact move
 *  and its dates in words (no arrow or minus glyphs), said once on arrival
 *  at Position. Built from the choice the user pressed. */
export function historyAnnouncement(c: HistoryChoice): string {
  const m = /^(\S+) \u2192 (\S+) UTC \((synthetic|CoinGecko)\)$/.exec(c.selection);
  const pct = c.pctText.startsWith("-") ? `minus ${c.pctText.slice(1)}` : /^0(?:\.0*)?$/.test(c.pctText) ? "0" : `plus ${c.pctText}`;
  const when = m ? `${m[3]} daily move ${pct} percent, ${m[1]} to ${m[2]} UTC` : `history move ${pct} percent, ${c.selection}`;
  return `Selected ${when}, applied on Position. Not a forecast.`;
}

export type BriefPosition =
  | { kind: "single"; symbol: string; side: "LONG" | "SHORT" | "NO SIDE"; subline: string; facts: [string, string][]; supported: boolean; mainReason: string | null; others: string[] }
  | { kind: "multiple"; title: string; body: string; rows: string[] }
  | { kind: "state"; title: string; body: string }
  | { kind: "none"; title: string; body: string };
const STATE_TITLE: Record<Exclude<PhoenixPerpsReport["state"], "positions">, string> = { empty: "No open position", no_account: "No Phoenix trader account", incomplete_context: "Account partly unknown" };
/** The short summary above the result. Reads the parsed report and the
 *  existing display view only; values are the view's exact text. */
export function briefPosition(r: PhoenixPerpsReport | null, v: PhoenixView | null): BriefPosition {
  if (!r || !v) return { kind: "none", title: "No position shown", body: "Position adapters are unavailable. Historical wallet activity is not a position. Explore the labelled synthetic demo. Nothing has been assumed." };
  if (r.state !== "positions") return { kind: "state", title: STATE_TITLE[r.state], body: v.stateText ?? "" };
  const views = v.subaccounts.flatMap((s) => s.positions.map((p) => ({ sub: s.key, p })));
  if (r.positions.length !== 1) {
    const subs = new Set(r.positions.map((p) => p.subaccountIndex)).size;
    return {
      kind: "multiple", title: `${r.positions.length} positions across ${subs} subaccount${subs === 1 ? "" : "s"}`,
      body: "Iris does not choose one. Each position, its subaccount and its limits are in Sources. Scenario unavailable.",
      rows: views.map(({ sub, p }) => `Subaccount ${sub} · ${p.title}`),
    };
  }
  const p = r.positions[0];
  const pv = views.find((x) => x.p.key === p.id)?.p;
  const row = (label: string) => pv?.rows.find(([l]) => l === label)?.[1] ?? "Unavailable";
  const demo = r.mode === "demo";
  const pinned = p.symbol === r.source.symbolPin;
  return {
    kind: "single", symbol: p.symbol, side: p.side === null ? "NO SIDE" : p.side === "long" ? "LONG" : "SHORT",
    subline: `${pinned && p.sizeSol !== null ? `${p.sizeSol} SOL` : `${p.sizeLots} venue lots`} · ${p.marginMode === "cross" ? "Cross" : "Isolated"} · Subaccount ${p.subaccountIndex}`,
    facts: [[demo ? "Synthetic mark" : "Venue mark", row("Mark (venue, JSON number)")], [demo ? "Synthetic entry" : "Entry (venue)", row("Entry price (venue)")], ["Position PnL", "Unavailable"], ["Leverage", "Unavailable"]],
    supported: p.supported, mainReason: pv?.reasons[0] ?? null,
    others: r.subaccounts.filter((s) => s.subaccountIndex !== p.subaccountIndex).map((s) =>
      `Subaccount ${s.subaccountIndex} · ${s.marginMode} margin · ${s.positionCount ? `${s.positionCount} position${s.positionCount === 1 ? "" : "s"}` : "no visible position"} · collateral ${exactUsd(s.collateralUsd)} (whole subaccount)`),
  };
}
export interface ModeStrip { title: string; detail: string; tone: "warn" | "accent" }
export function modeStrip(sample: boolean, r: PhoenixPerpsReport | null): ModeStrip {
  if (sample) return { title: "SYNTHETIC DEMO", detail: "No wallet · no live data", tone: "warn" };
  if (r?.mode === "live") return { title: "PHOENIX SNAPSHOT", detail: "Manual read-only snapshot · private prototype", tone: "accent" };
  return { title: "PRIVATE PROTOTYPE", detail: "No snapshot shown · nothing assumed", tone: "accent" };
}

export type PositionStateKind = "demo" | "none" | "empty" | "no_account" | "incomplete" | "multiple" | "unsupported" | "live";
export type PositionActionId = "demo" | "allow" | "read" | "account";
export interface PositionAction { id: PositionActionId; label: string; accessibilityLabel: string; disabled: boolean }
export interface PositionCard { title: string; body: string; reason: string | null; actions: PositionAction[] }
export interface PositionLayout { kind: PositionStateKind; showControls: boolean; showResult: boolean; showHistoryTeaser: boolean; showSummary: boolean; card: PositionCard | null }
export interface PositionLayoutInput {
  report: PhoenixPerpsReport | null; gate: string | null; note: string | null;
  sample: boolean; connected: boolean; seeker: boolean; consent: boolean | null; busy: boolean; historyBusy: boolean;
}
const STATE_KIND = { empty: "empty", no_account: "no_account", incomplete_context: "incomplete" } as const;
/** Position composition, as in the selected Brief's setState(): only an
 *  eligible synthetic demo (gate === null) gets the scenario controls. Every
 *  other state leads with a card that names the state, gives the reason and
 *  offers explicit actions. Nothing here switches state by itself; the panel
 *  runs an action only when the user presses it. The custom entry does not
 *  change the layout, so an invalid entry can still be corrected. */
export function positionLayout(i: PositionLayoutInput): PositionLayout {
  const r = i.report;
  const kind: PositionStateKind = r && i.gate === null ? "demo"
    : !r ? "none"
    : r.state !== "positions" ? STATE_KIND[r.state]
    : r.positions.length !== 1 ? "multiple"
    : r.mode === "live" ? "live" : "unsupported";
  if (kind === "demo") return { kind, showControls: true, showResult: true, showHistoryTeaser: true, showSummary: true, card: null };
  const v = r && r.state !== "positions" ? phoenixView(r).stateText : null;
  const copy: Record<Exclude<PositionStateKind, "demo">, [string, string]> = {
    none: ["No position shown", i.seeker
      ? "Position adapters are unavailable. Manually discover historical wallet activity or explore the labelled synthetic demo. Nothing has been assumed."
      : "Position adapters are unavailable. Seeker sign-in (Account) enables manual historical wallet activity discovery. The labelled synthetic demo needs no wallet or funds. Nothing has been assumed."],
    empty: [STATE_TITLE.empty, v ?? ""],
    no_account: [STATE_TITLE.no_account, v ?? ""],
    incomplete: [STATE_TITLE.incomplete_context, v ?? ""],
    multiple: ["Scenario unavailable", "Iris does not choose one of several positions. Each position, its subaccount and its limits are in Sources."],
    unsupported: ["Scenario unavailable", "This position has a shape the scenario does not support. Its values stay inspectable in Sources; the scenario does not guess."],
    live: ["Scenario unavailable", "This is a manual Phoenix snapshot, shown as the venue reported it. Live scenarios stay off."],
  };
  const [title, body] = copy[kind];
  const locked = i.busy || i.historyBusy;
  const actions: PositionAction[] = [{ id: "demo", label: i.sample ? "Reset demo" : "Explore synthetic demo", accessibilityLabel: "Explore the labelled synthetic demo position. No wallet, no live data.", disabled: locked }];
  if (!i.sample && i.seeker) actions.push(i.consent === true
    ? { id: "read", label: i.busy ? "Reading\u2026" : "Read my Phoenix account", accessibilityLabel: "Read my Phoenix account now, read-only", disabled: locked }
    : { id: "allow", label: "Allow Phoenix read-only", accessibilityLabel: "Allow Phoenix read-only access. Asks first; nothing is read until you choose.", disabled: locked });
  else if (!i.sample) actions.push({ id: "account", label: "Account & access", accessibilityLabel: "Open Account and access to sign in with Seeker", disabled: false });
  return {
    kind, showControls: false, showResult: false, showHistoryTeaser: false,
    showSummary: !!r && r.state === "positions" && r.positions.length > 0,
    card: { title, body, reason: kind === "none" ? i.note ?? i.gate : i.gate, actions },
  };
}
