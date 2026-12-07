// Display model for the Phoenix v2 envelope. Pure and exact: venue numbers
// are shown as the text the desk sent (thousands grouping only), never
// through Number, and every unknown stays visibly unknown.
import { PHOENIX_REASON_TEXT, type PhoenixPerpsPosition, type PhoenixPerpsReport } from "./perpsPhoenix";

/** Exact venue decimal as USD text: grouping only, no rounding. */
export function exactUsd(v: string | null): string {
  if (v === null) return "Unavailable";
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(v);
  if (!m) return "Unavailable";
  const int = (m[2].replace(/^0+(?=\d)/, "")).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${m[1]}$${int}${m[3] ? `.${m[3]}` : ""}`;
}

export interface PositionView { key: string; title: string; rows: [string, string][]; supported: boolean; reasons: string[] }
export interface SubaccountView { key: string; title: string; rows: [string, string][]; positions: PositionView[]; empty: string | null }
export interface PhoenixView {
  badge: string;
  provenance: string[];
  stateText: string | null;
  orders: string;
  sources: string[];
  gaps: string[];
  subaccounts: SubaccountView[];
}

const SOURCE_ERROR_TEXT: Record<string, string> = {
  PHOENIX_DEADLINE: "Phoenix did not answer in time",
  PHOENIX_UNAVAILABLE: "Phoenix was unreachable or refused",
  PHOENIX_BAD_RESPONSE: "Phoenix sent an unusable response",
};

function positionView(r: PhoenixPerpsReport, p: PhoenixPerpsPosition): PositionView {
  const liq = p.liquidation === "reported" ? exactUsd(p.liquidationPriceUsd) : p.liquidation === "no_boundary" ? "No boundary reported by the venue" : "Unknown";
  // Market details and the mark are read for the one configured pin only
  // (exact, case-sensitive). Another market's row never borrows them.
  const pin = r.source.symbolPin;
  const pinned = p.symbol === pin;
  return {
    key: p.id,
    title: `${p.symbol} · ${p.side === null ? "NO SIDE (zero lots)" : p.side.toUpperCase()}`,
    rows: [
      ["Size (venue lots, exact)", p.sizeLots],
      ["Size in SOL (exact lot shift)", pinned ? p.sizeSol ?? "Unavailable" : `Not converted (only ${pin} is converted to SOL)`],
      ["Entry price (venue)", exactUsd(p.entryPriceUsd)],
      ["Position value (venue-reported, absolute)", exactUsd(p.sizeUsd)],
      ["Mark (venue, JSON number)", !pinned ? `Not read (only the ${pin} mark is read)` : r.mark.status === "ok" ? exactUsd(r.mark.priceUsd) : "Unavailable"],
      ["Liquidation estimate (venue)", liq],
      ["Position PnL", "Unavailable (Phoenix reports PnL per subaccount)"],
      ["Leverage", "Unavailable (not reported, never computed)"],
    ],
    supported: p.supported,
    reasons: p.unsupportedReasons.map((x) => PHOENIX_REASON_TEXT[x]),
  };
}

export function phoenixView(r: PhoenixPerpsReport): PhoenixView {
  const demo = r.mode === "demo";
  const stateText =
    r.state === "positions" ? null
    : r.state === "empty" ? "Phoenix shows this trader account with no open position."
    : r.state === "no_account" ? "Phoenix reports no Phoenix trader account for this wallet (portfolio 0)."
    : "Part of the account was not shown, so Iris cannot tell whether it is empty.";
  const only = `(${r.source.symbolPin} only)`;
  const market =
    r.market.status === "ok" ? `Market details ${only}: read (${r.market.marketStatus})`
    : r.market.status === "error" ? `Market details ${only}: unavailable (${SOURCE_ERROR_TEXT[r.market.errorCode ?? ""] ?? "unavailable"})`
    : `Market details ${only}: not requested (no position)`;
  const mark =
    r.mark.status === "ok" ? `Mark ${only}: read`
    : r.mark.status === "no_mark" ? `Mark ${only}: none reported by the venue`
    : r.mark.status === "out_of_range" ? `Mark ${only}: outside the displayable range`
    : r.mark.status === "error" ? `Mark ${only}: unavailable (${SOURCE_ERROR_TEXT[r.mark.errorCode ?? ""] ?? "unavailable"})`
    : `Mark ${only}: not requested (no position)`;
  const gaps = [
    ...r.incomplete.map((x) => `Not shown by the source (unknown, not empty): ${x}`),
    ...r.omittedAsEmpty.map((x) => `Read as empty under the pinned SDK wire profile: ${x}`),
    ...r.inconsistent.map((x) => `Source contradicts itself: ${x}`),
  ];
  return {
    badge: demo ? "DEMO · SYNTHETIC PHOENIX-SHAPED DATA · NOT A REAL ACCOUNT · NO WALLET" : "PHOENIX READ · PRIVATE PROTOTYPE · MANUAL SNAPSHOT",
    provenance: [
      `Account as of slot ${r.account.asOfSlot} (index ${r.account.asOfSlotIndex}): slot is provenance, not a time`,
      "Account time: unknown (Phoenix reports none)",
      "Mark time: unknown (Phoenix reports none)",
      `Symbol pin ${r.source.symbolPin}: a configured pin, not verified as the live market`,
      `Wire profile ${r.account.wireProfile}`,
    ],
    stateText,
    orders: r.hasOpenOrders === true ? "Open orders: present" : r.hasOpenOrders === false ? "Open orders: none shown" : "Open orders: unknown (not shown by the source)",
    sources: [market, mark],
    gaps,
    subaccounts: r.subaccounts.map((s) => {
      const positions = r.positions.filter((p) => p.subaccountIndex === s.subaccountIndex).map((p) => positionView(r, p));
      return {
        key: String(s.subaccountIndex),
        title: `Subaccount ${s.subaccountIndex} · ${s.marginMode} margin`,
        rows: [
          ["Collateral (whole subaccount)", exactUsd(s.collateralUsd)],
          ["Unrealized PnL (whole subaccount, aggregate)", exactUsd(s.unrealizedPnlUsd)],
          ["Margin", s.marginStatus === "ok" ? "Reported" : s.marginStatus === "error" ? `Unavailable (${s.marginErrorCode})` : "Not reported"],
        ],
        positions,
        empty: positions.length ? null : "No visible position in this subaccount.",
      };
    }),
  };
}
