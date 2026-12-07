// Seeker holdings, client side: validates the desk's holdings report and
// words its flags. Holdings are opt-in and read-only: the desk reads the
// signed-in wallet's public balances; nothing here builds or signs anything.
// This module only shapes data, so it runs under node tests.

export const HOLDING_FLAGS = [
  "no_price",
  "thin_liquidity",
  "scaled_amount",
  "frozen",
  "permanent_delegate",
  "transfer_fee",
  "transfer_hook",
  "non_transferable",
  "paused",
  "mint_authority",
  "freeze_authority",
  "impersonates_known",
  "unsafe_name",
] as const;
export type HoldingFlag = (typeof HOLDING_FLAGS)[number];

export interface Holding {
  id: string;
  mint: string;
  symbol: string | null;
  name: string | null;
  known: boolean;
  native: boolean;
  amount: string;
  priceUsd: number | null;
  valueUsd: number | null;
  change24hPct: number | null;
  liquidityUsd: number | null;
  transferFeeBps: number | null;
  sourceUrl: string | null;
  flags: HoldingFlag[];
}

export interface HoldingsReport {
  observedAt: string;
  observedAtMs: number;
  totalValueUsd: number | null;
  priceFloorUsd: number | null;
  counts: { listed: number; priced: number; collectibles: number; notAnalyzed: number };
  holdings: Holding[];
  pricesOk: boolean;
}

type R = Record<string, any>;
const isRec = (v: unknown): v is R => typeof v === "object" && v !== null && !Array.isArray(v);
const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MAX_FUTURE_SKEW_MS = 2 * 60_000;
// The ranges that hide, reorder or merge into the text around them: control and
// format characters, the TAG block, variation selectors, the unassigned
// specials, shorthand and musical format controls, and combining marks. Written
// as ranges rather than Unicode property escapes, because the phone's engine
// does not have to support the latter.
const INVISIBLE =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u0300-\u036f\u0483-\u0489\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u1ab0-\u1aff\u1dc0-\u1dff\u200b-\u200f\u202a-\u202e\u2060-\u206f\u20d0-\u20ff\u3164\ufe00-\ufe0f\ufe20-\ufe2f\ufeff\uffa0\ufff0-\ufff8\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}]/gu;
// An unknown token is shown only in plain ASCII, and a name that reads as a
// lure or a link is never shown, whatever the desk said.
const SAFE_SYMBOL = /^[A-Za-z0-9$_-]{1,12}$/;
const SAFE_NAME = /^[A-Za-z0-9 &'()\-.,!$]{1,32}$/;
const LURE = /claim|airdrop|reward|voucher|giveaway|redeem|eligib|bonus|gift|prize|winner|presale|whitelist|freemint|visit|http|www/;
const DOMAIN = /[a-z0-9][a-z0-9-]*(?:\s*\.\s*|\s+dot\s+)[a-z]{2,}/i;
const RAW_CAP = 64;

/** Defence in depth: the desk already cleans names, but the app never renders a
 *  hidden-character name, a lure, a link or anything non-ASCII even if a
 *  response were tampered with. Returns null when the text is not safe to show. */
function text(v: unknown, max: number, safe?: RegExp): string | null {
  if (typeof v !== "string") return null;
  const s = v.slice(0, RAW_CAP).replace(INVISIBLE, "").replace(/\s+/g, " ").trim();
  if (!s) return null;
  // Cut to the display width first: a name longer than the cap is a wider name,
  // not a hostile one, and nothing the user cannot see can lure them.
  const cut = [...s].slice(0, max).join("");
  if (safe && !safe.test(cut)) return null;
  if (safe && (DOMAIN.test(cut) || LURE.test(cut.toLowerCase().replace(/[^a-z]/g, "")))) return null;
  return cut;
}

const positive = (v: unknown): number | null => (fin(v) && v > 0 ? v : null);
const nonNegative = (v: unknown): number | null => (fin(v) && v >= 0 ? v : null);
const count = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : 0);

function holding(v: unknown): Holding | null {
  if (!isRec(v)) return null;
  if (typeof v.id !== "string" || v.id.length > 60 || typeof v.mint !== "string" || !B58.test(v.mint)) return null;
  if (v.id !== v.mint && !(v.id === "native" && v.native === true)) return null;
  if (typeof v.amount !== "string" || v.amount.length > 90 || !/^\d+(\.\d+)?$/.test(v.amount)) return null;
  const flags = Array.isArray(v.flags) ? [...new Set(v.flags.filter((f: unknown): f is HoldingFlag => HOLDING_FLAGS.includes(f as HoldingFlag)))] : [];
  // A zero price is a placeholder, not a price; a value needs a price.
  const priceUsd = positive(v.priceUsd);
  const fee = Number.isInteger(v.transferFeeBps) && v.transferFeeBps > 0 && v.transferFeeBps <= 10_000 ? (v.transferFeeBps as number) : null;
  const hidden = flags.includes("unsafe_name");
  const symbol = hidden ? null : text(v.symbol, 16, SAFE_SYMBOL);
  const name = hidden ? null : text(v.name, 32, SAFE_NAME);
  // A name or symbol the desk should not have sent is withheld and called out,
  // so the row says why it has no name rather than showing nothing. Both fields
  // go together: a half-shown pair would read as a different token.
  const refused = !hidden && ((typeof v.symbol === "string" && symbol === null) || (typeof v.name === "string" && name === null));
  return {
    id: v.id,
    mint: v.mint,
    symbol: refused ? null : symbol,
    name: refused ? null : name,
    known: v.known === true,
    native: v.native === true,
    amount: v.amount,
    priceUsd,
    valueUsd: priceUsd === null ? null : nonNegative(v.valueUsd),
    change24hPct: fin(v.change24hPct) ? v.change24hPct : null,
    liquidityUsd: nonNegative(v.liquidityUsd),
    transferFeeBps: fee,
    sourceUrl: typeof v.sourceUrl === "string" && v.sourceUrl.length <= 300 && /^https:\/\/dexscreener\.com\/[^\s]*$/.test(v.sourceUrl) ? v.sourceUrl : null,
    flags: refused ? [...new Set([...flags, "unsafe_name" as HoldingFlag])] : flags,
  };
}

export function parseHoldings(payload: unknown, nowMs: number): HoldingsReport | null {
  if (!isRec(payload) || payload.kind !== "iris_holdings" || payload.schemaVersion !== 1 || payload.environment !== "staging") return null;
  const observedAtMs = typeof payload.observedAt === "string" ? Date.parse(payload.observedAt) : NaN;
  if (!Number.isFinite(observedAtMs) || observedAtMs > nowMs + MAX_FUTURE_SKEW_MS) return null;
  if (!Array.isArray(payload.holdings) || !isRec(payload.counts)) return null;
  const seen = new Set<string>();
  const holdings: Holding[] = [];
  for (const raw of payload.holdings.slice(0, 200)) {
    const h = holding(raw);
    if (h && !seen.has(h.id)) {
      seen.add(h.id);
      holdings.push(h);
    }
  }
  const priced = holdings.filter((h) => h.valueUsd !== null);
  const sources = Array.isArray(payload.sources) ? payload.sources : [];
  return {
    observedAt: payload.observedAt as string,
    observedAtMs,
    // Recomputed from the rows the app will show, so the total can't disagree with them.
    totalValueUsd: priced.length ? priced.reduce((s, h) => s + (h.valueUsd ?? 0), 0) : null,
    priceFloorUsd: positive(payload.priceFloorUsd),
    counts: {
      listed: holdings.length,
      priced: priced.length,
      collectibles: count(payload.counts.collectibles),
      notAnalyzed: count(payload.counts.notAnalyzed),
    },
    holdings,
    pricesOk: sources.some((s: unknown) => isRec(s) && s.source === "dexscreener" && s.ok === true),
  };
}

// ---------------------------------------------------------------- errors

export type HoldingsFailure =
  | "consent_required"
  | "rate_limited"
  | "chain_unavailable"
  | "wallet_too_large"
  | "seeker_only"
  | "unauthorized"
  | "offline"
  | "bad_response";

const CODES: Record<string, HoldingsFailure> = {
  HOLDINGS_CONSENT_REQUIRED: "consent_required",
  REVIEW_CONSENT_REQUIRED: "consent_required",
  RATE_LIMITED: "rate_limited",
  SOLANA_RPC_UNAVAILABLE: "chain_unavailable",
  WALLET_TOO_LARGE: "wallet_too_large",
  SEEKER_ONLY: "seeker_only",
  UNAUTHORIZED: "unauthorized",
};

export function holdingsFailure(status: number, body: unknown): HoldingsFailure {
  const code = isRec(body) && typeof body.error === "string" ? body.error : "";
  if (CODES[code]) return CODES[code];
  if (status === 401) return "unauthorized";
  return status >= 500 ? "chain_unavailable" : "bad_response";
}

export const HOLDINGS_FAILURE_TEXT: Record<HoldingsFailure, string> = {
  consent_required: "Holdings and the trader review are off for this sign-in. Turn them on in Account → Read-only access.",
  rate_limited: "That's a lot of refreshes. Try again in a minute.",
  chain_unavailable: "Iris couldn't read the Solana network right now. Try again in a minute.",
  wallet_too_large: "This wallet holds more token accounts than Iris can read at once.",
  seeker_only: "Holdings are for Seeker sign-ins only.",
  unauthorized: "Your Seeker session has ended. Sign in again from Account.",
  offline: "Couldn't reach Iris. Check your connection.",
  bad_response: "Iris sent an unexpected response.",
};

// ---------------------------------------------------------------- wording

export type FlagTone = "bad" | "warn";

export function flagLabel(f: HoldingFlag, h: Pick<Holding, "transferFeeBps">): { short: string; long: string; tone: FlagTone } {
  switch (f) {
    case "unsafe_name":
      return { short: "Scam-style name", long: "Its name looked like a lure (a link or a \u201cclaim\u201d offer), so Iris hides it. Never visit links from tokens you didn't buy.", tone: "bad" };
    case "impersonates_known":
      return { short: "Copycat name", long: "It uses the name of a well-known token, but it is a different token.", tone: "bad" };
    case "permanent_delegate":
      return { short: "Issuer can move it", long: "The issuer can move or burn this token from any wallet, including yours.", tone: "bad" };
    case "frozen":
      return { short: "Frozen", long: "The issuer has frozen this token in your wallet. It can't be moved.", tone: "bad" };
    case "paused":
      return { short: "Paused", long: "The issuer has paused all transfers of this token.", tone: "bad" };
    case "non_transferable":
      return { short: "Can't be sent", long: "This token can't be transferred.", tone: "warn" };
    case "transfer_fee": {
      const pct = h.transferFeeBps === null ? null : h.transferFeeBps / 100;
      return { short: pct === null ? "Transfer fee" : `Fee ${pct}%`, long: pct === null ? "Every transfer pays a fee." : `Every transfer pays a ${pct}% fee.`, tone: "warn" };
    }
    case "transfer_hook":
      return { short: "Transfer hook", long: "Every transfer runs the issuer's own program, which can change how transfers behave.", tone: "warn" };
    case "mint_authority":
      return { short: "Mintable", long: "The issuer can still create more of this token.", tone: "warn" };
    case "freeze_authority":
      return { short: "Freezable", long: "The issuer can freeze this token in any wallet.", tone: "warn" };
    case "thin_liquidity":
      return { short: "Thin market", long: "The pool Iris found is too small to pay a position this size, or below the $50K floor, so it shows no price.", tone: "warn" };
    case "scaled_amount":
      return { short: "Scaled display", long: "The issuer scales or rebalances the displayed balance, so the amount shown is not a count of tokens; Iris values the raw units.", tone: "warn" };
    case "no_price":
      return { short: "No market", long: "DEX Screener lists no market for it, so Iris shows no price.", tone: "warn" };
  }
}

/** Display only. The exact amount stays a string; this rounds it for a row. */
export function amountLabel(amount: string): string {
  const n = Number(amount);
  if (!Number.isFinite(n)) return amount.slice(0, 16);
  if (n === 0) return "0";
  if (n >= 1e12) return `${(n / 1e12).toFixed(2)}T`;
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1000) return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
  if (n >= 1) return n.toLocaleString("en-US", { maximumFractionDigits: 4 });
  if (n >= 0.000001) return String(Number(n.toPrecision(4)));
  return "<0.000001";
}

export function usdLabel(n: number | null): string {
  if (n === null) return "\u2014";
  if (n >= 1) return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (n >= 0.01) return `$${n.toFixed(2)}`;
  return n > 0 ? "<$0.01" : "$0.00";
}

/** The same cleaning and symbol shape the holdings list uses, for the trader
 *  review's token symbols. Null when the text is not safe to show. */
export function cleanSymbol(v: unknown): string | null {
  return text(v, 12, SAFE_SYMBOL);
}

export function displayName(h: Holding): { title: string; subtitle: string } {
  if (h.flags.includes("unsafe_name")) return { title: "Hidden name", subtitle: `Unknown token \u00b7 ${h.mint.slice(0, 4)}\u2026${h.mint.slice(-4)}` };
  const title = h.symbol ?? h.name ?? `${h.mint.slice(0, 4)}\u2026${h.mint.slice(-4)}`;
  const subtitle = h.native ? "Solana (native balance)" : h.known ? (h.name ?? "") : `Unknown token${h.name && h.name !== title ? ` \u00b7 ${h.name}` : ""}`;
  return { title, subtitle };
}

// ---------------------------------------------------------------- first-connect offer

/** One offer per sign-in. The answer is remembered against this wallet and
 *  session; signing out or signing in again clears it (and the desk withdraws
 *  consent on both), so the next sign-in asks again. An empty stored key means
 *  "not asked". */
export const offerKey = (s: { wallet: string; sessionExpiresAt: string; signedInAt?: string }) => `${s.wallet}|${s.sessionExpiresAt}|${s.signedInAt ?? ""}`;

export function shouldOfferHoldings(s: { wallet: string; sessionExpiresAt: string; signedInAt?: string } | undefined, consent: boolean | null, askedKey: string | null): boolean {
  return !!s && consent === false && askedKey !== offerKey(s);
}
