// Seeker holdings: an opt-in, read-only view of the signed-in wallet's public
// token balances, priced with the desk's own DEX Screener rule.
//
//   - Only the session's own wallet is read. A request carries no address, and
//     anything in the query string or headers is ignored.
//   - Nothing is read before the owner opts in. Consent is stored per Seeker
//     Genesis Token, bound to the wallet that granted it, and revocable; a
//     request without it is refused before any Solana or price call.
//   - Balances are never stored on the desk: read, priced, returned, dropped.
//     Logs carry no wallet, mint or amount.
//   - Unknown tokens' names are untrusted input (spam airdrops carry phishing
//     text), so they are cleaned, checked and flagged, never passed on raw.
//   - A missing price is null, never 0, and a pool thinner than the board's
//     liquidity floor gives no price, the same rule the desk board uses.
//
// Nothing here builds, signs or submits a transaction.

import { USER_AGENT } from "./board.ts";
import { num } from "./csv.ts";
import { MIN_LIQUIDITY_USD } from "./sources/dexscreener.ts";
import { consentKey, rateLimit, SeekerError, type LiveSession, type SeekerStore } from "./seeker.ts";

export const HOLDINGS_SCHEMA_VERSION = 1;
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const WSOL_MINT = "So11111111111111111111111111111111111111112";

/** Fungible tokens analysed per request. Past this a wallet is mostly airdrop
 *  spam; the rest are counted, not analysed, so one wallet cannot turn a
 *  request into unbounded price and RPC work. */
export const MAX_ANALYZED = 60;
/** Reads per Genesis Token per minute. */
export const HOLDINGS_PER_MIN = 6;
/** Reads per minute across every caller. Each read costs up to 4 RPC credits
 *  and up to 7 DEX Screener requests (3 batches + 4 fallbacks), so the default
 *  keeps the desk well inside DEX Screener's 300-a-minute limit. */
export const DEFAULT_HOLDINGS_LOOKUPS_PER_MIN = 30;
export const MAX_FALLBACKS = 4;
const DEX_BATCH = 30;
const RPC_TIMEOUT_MS = 10_000;
const DEX_TIMEOUT_MS = 6_000;
// ~1,400 token accounts. Kept well under what one request can parse inside a
// Workers CPU budget; a bigger wallet gets WALLET_TOO_LARGE, not a timeout.
const MAX_RPC_BYTES = 1_000_000;
const MAX_DEX_BYTES = 1_000_000;

export { consentKey };

/** Mints Iris recognises, with the names it shows for them. Everything else is
 *  "unknown" and gets the stricter checks. Sources: the desk board's TOKENS,
 *  the issuer's page for SKR (solanamobile.com/skr), DEX Screener listings. */
export const KNOWN_TOKENS: Record<string, { symbol: string; name: string }> = {
  [WSOL_MINT]: { symbol: "wSOL", name: "Wrapped SOL" },
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: { symbol: "USDC", name: "USD Coin" },
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: { symbol: "USDT", name: "Tether USD" },
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": { symbol: "PYUSD", name: "PayPal USD" },
  SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3: { symbol: "SKR", name: "Seeker" },
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: { symbol: "JitoSOL", name: "Jito Staked SOL" },
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: { symbol: "mSOL", name: "Marinade Staked SOL" },
  bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1: { symbol: "bSOL", name: "BlazeStake Staked SOL" },
  jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v: { symbol: "JupSOL", name: "Jupiter Staked SOL" },
  "5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm": { symbol: "INF", name: "Sanctum Infinity" },
  cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij: { symbol: "cbBTC", name: "Coinbase Wrapped BTC" },
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs": { symbol: "WETH", name: "Ether (Wormhole)" },
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: { symbol: "JUP", name: "Jupiter" },
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: { symbol: "BONK", name: "Bonk" },
  EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm: { symbol: "WIF", name: "dogwifhat" },
  jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL: { symbol: "JTO", name: "Jito" },
  HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3: { symbol: "PYTH", name: "Pyth Network" },
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R": { symbol: "RAY", name: "Raydium" },
  rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof: { symbol: "RENDER", name: "Render" },
  hntyVP6YFm1Hg25TN9WGLqM12b8TQmcknKrdu1oxWux: { symbol: "HNT", name: "Helium" },
  pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn: { symbol: "PUMP", name: "Pump" },
};
const isKnown = (mint: string) => Object.prototype.hasOwnProperty.call(KNOWN_TOKENS, mint);

/** Every flag the desk can raise. The app has wording for each; a test in
 *  iris-mobile checks that no flag is left without it. */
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
  /** "native" for the SOL balance, otherwise the mint. Unique per report. */
  id: string;
  mint: string;
  symbol: string | null;
  name: string | null;
  known: boolean;
  native: boolean;
  /** Exact decimal string, as the chain reports it. */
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
  kind: "iris_holdings";
  schemaVersion: typeof HOLDINGS_SCHEMA_VERSION;
  environment: "staging";
  observedAt: string;
  slot: number | null;
  /** Sum over priced holdings only; null when nothing could be priced. */
  totalValueUsd: number | null;
  priceFloorUsd: number;
  counts: { listed: number; priced: number; collectibles: number; notAnalyzed: number };
  holdings: Holding[];
  sources: { source: string; ok: boolean; observedAt: string | null; error?: string }[];
}

// ---------------------------------------------------------------- names

const canon = (s: string) => s.normalize("NFKC").toUpperCase().replace(/[^A-Z0-9]/g, "");
/** Look-alike digits folded to the letter they imitate, so S0L reads as SOL. */
const FOLD: Record<string, string> = { "0": "O", "1": "I", "3": "E", "4": "A", "5": "S", "7": "T", "8": "B", $: "S", "!": "I" };
const fold = (s: string) => s.replace(/[0134578$!]/g, (c) => FOLD[c] ?? c);
const KNOWN_CANON = new Set<string>(
  ["SOL", "BTC", "ETH", "SOLANA", "BITCOIN", "ETHEREUM", "ETHER", ...Object.values(KNOWN_TOKENS).flatMap((t) => [canon(t.symbol), canon(t.name)])].filter((s) => s.length >= 3),
);
const letters = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
// Control, format, private-use, unassigned, surrogate, default-ignorable and
// combining characters: they hide, reorder or merge into the text around them,
// and a token name has no use for any of them. TAG characters (U+E0000), the
// variation-selector blocks, the unassigned specials (U+FFF0-FFF8), shorthand
// and musical format controls all fall inside these classes, so one class list
// covers the whole family rather than a hand-written set of ranges.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Default_Ignorable_Code_Point}\p{M}]/gu;
// Airdrop-phishing tells: the words that sell a fake payout, and anything that
// reads as a link. Matched against letters only, so "Cl-aim", "C l a i m" and
// "claimable" all hit, and no dot in any script can hide the TLD.
const LURE = /claim|airdrop|reward|voucher|giveaway|redeem|eligib|bonus|gift|prize|winner|presale|whitelist|freemint|visit|http|www/;
/** "word.tld" in any spacing: a name that reads as a link is the lure itself. */
const DOMAIN = /[a-z0-9][a-z0-9-]*(?:\s*\.\s*|\s+dot\s+)[a-z]{2,}/i;
// An unknown token is shown only in plain ASCII. Anything else can imitate a
// well-known name with look-alike letters, so it is withheld instead.
const SAFE_SYMBOL = /^[A-Za-z0-9$_-]{1,12}$/;
const SAFE_NAME = /^[A-Za-z0-9 &'()\-.,!$]{1,32}$/;
// Normalisation is the only super-linear step here and it runs on its whole
// input, so the raw text is cut first: a display name is 32 characters at most.
const RAW_CAP = 64;

export function cleanText(raw: unknown, max: number): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.slice(0, RAW_CAP).normalize("NFKC").replace(HIDDEN, "").replace(/\s+/g, " ").trim();
  return s ? [...s].slice(0, max).join("") : null;
}

/** True when a field reads as a copycat of a well-known token: the whole field
 *  is the name, a look-alike-digit spelling of it, or that name with a one- or
 *  two-character affix (wUSDC, USDC2, JUPITERX). Whole-field only, so an
 *  ordinary name like "Popcat (SOL)" is not accused. */
function copycat(text: string): boolean {
  const c = canon(text);
  if (!c) return false;
  if (KNOWN_CANON.has(c) || KNOWN_CANON.has(fold(c))) return true;
  for (const k of KNOWN_CANON) if (k.length >= 3 && (c.startsWith(k) || c.endsWith(k)) && c.length - k.length <= 2) return true;
  return false;
}

/** An unknown token's symbol and name, cleaned, or withheld when they read as
 *  a lure, a link or a look-alike. Fullwidth and other compatibility forms fold
 *  first, so "ＵＳＤＣ" is caught as a well-known name; characters that hide text
 *  are removed before the checks, never after. */
export function checkName(rawSymbol: unknown, rawName: unknown): { symbol: string | null; name: string | null; flags: HoldingFlag[] } {
  const symbol = cleanText(rawSymbol, 16);
  const name = cleanText(rawName, 32);
  const bad = (t: string | null, safe: RegExp) => t !== null && (!safe.test(t) || DOMAIN.test(t) || LURE.test(letters(t)));
  if (bad(symbol, SAFE_SYMBOL) || bad(name, SAFE_NAME)) return { symbol: null, name: null, flags: ["unsafe_name"] };
  const flags: HoldingFlag[] = [];
  if ((symbol && copycat(symbol)) || (name && copycat(name))) flags.push("impersonates_known");
  return { symbol, name, flags };
}

// ---------------------------------------------------------------- amounts

export function units(raw: bigint, decimals: number): string {
  const s = raw.toString().padStart(decimals + 1, "0");
  const int = s.slice(0, s.length - decimals);
  const frac = s.slice(s.length - decimals).replace(/0+$/, "");
  return frac ? `${int}.${frac}` : int;
}

/** Exact sum of two non-negative decimal strings. */
export function addDecimal(a: string, b: string): string {
  const [ai, af = ""] = a.split(".");
  const [bi, bf = ""] = b.split(".");
  const d = Math.max(af.length, bf.length);
  return units(BigInt(ai + af.padEnd(d, "0")) + BigInt(bi + bf.padEnd(d, "0")), d);
}

// ---------------------------------------------------------------- chain parsing

type R = Record<string, any>;
const isRec = (v: unknown): v is R => typeof v === "object" && v !== null && !Array.isArray(v);
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const DECIMAL = /^\d{1,60}(\.\d{1,60})?$/;

export interface TokenAccountRow {
  mint: string;
  program: "spl-token" | "spl-token-2022";
  raw: bigint;
  decimals: number;
  /** UI amount as the chain reported it, or null when it reported none — the
   *  display scale is then unknown, and the amount comes from raw units. */
  ui: string | null;
  frozen: boolean;
}

/** `getTokenAccountsByOwner` (jsonParsed) result → rows. A row that is not a
 *  token account of `owner` under `program` is dropped, whatever the RPC says. */
export function parseTokenAccounts(result: unknown, owner: string, program: string): TokenAccountRow[] {
  if (!isRec(result) || !Array.isArray(result.value)) throw new SeekerError(503, "SOLANA_RPC_UNAVAILABLE");
  const out: TokenAccountRow[] = [];
  for (const row of result.value) {
    const acc = isRec(row) ? row.account : null;
    const data = isRec(acc) ? acc.data : null;
    const info = isRec(data) && isRec(data.parsed) && data.parsed.type === "account" ? data.parsed.info : null;
    if (!isRec(info) || acc.owner !== program) continue;
    if (data.program !== "spl-token" && data.program !== "spl-token-2022") continue;
    if (info.owner !== owner || typeof info.mint !== "string" || !B58.test(info.mint)) continue;
    const ta = info.tokenAmount;
    if (!isRec(ta) || typeof ta.amount !== "string" || !/^\d{1,40}$/.test(ta.amount)) continue;
    if (!Number.isInteger(ta.decimals) || ta.decimals < 0 || ta.decimals > 30) continue;
    const raw = BigInt(ta.amount);
    // The UI amount as the chain reports it, or null. Null is a fact: the
    // display scale is unknown, so the amount is derived from raw units
    // instead of being mixed with accounts that did report one.
    const ui = typeof ta.uiAmountString === "string" && DECIMAL.test(ta.uiAmountString) ? ta.uiAmountString : null;
    out.push({ mint: info.mint, program: data.program, raw, decimals: ta.decimals, ui, frozen: info.state === "frozen" });
  }
  return out;
}

export interface MintInfo {
  mintAuthority: boolean;
  freezeAuthority: boolean;
  permanentDelegate: boolean;
  transferFeeBps: number;
  transferHook: boolean;
  nonTransferable: boolean;
  paused: boolean;
  /** The issuer scales displayed balances (interest-bearing or scaled-UI
   *  amount). The wallet's UI amount is then not the raw token count, which is
   *  what a market prices. */
  scaled: boolean;
  /** Token-2022 on-chain metadata: untrusted, used only for unknown tokens. */
  metaSymbol: string | null;
  metaName: string | null;
}

/** Base64 → bytes, without a dependency: `atob` is in both Workers and Node. */
function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

/** `getMultipleAccounts` (base64, with a byte slice) over `mints` → what
 *  matters to a holder. Base64 rather than jsonParsed because a mint carrying
 *  a huge metadata name makes the RPC's JSON parse (and the Worker's) burn
 *  memory and CPU on one hostile account; with a slice the read is bounded and
 *  the account simply parses to what fits. */
export function parseMintAccounts(result: unknown, mints: string[]): Map<string, MintInfo | null> {
  if (!isRec(result) || !Array.isArray(result.value) || result.value.length !== mints.length) throw new SeekerError(503, "SOLANA_RPC_UNAVAILABLE");
  const out = new Map<string, MintInfo | null>();
  mints.forEach((mint, i) => {
    const acc = result.value[i];
    const data = isRec(acc) ? acc.data : null;
    if (!isRec(acc) || typeof acc.owner !== "string" || !Array.isArray(data) || data[1] !== "base64" || typeof data[0] !== "string") {
      out.set(mint, null);
      return;
    }
    let bytes: Uint8Array;
    try {
      bytes = base64ToBytes(data[0]);
    } catch {
      out.set(mint, null);
      return;
    }
    out.set(mint, parseMintData(bytes, acc.owner));
  });
  return out;
}

const u16 = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8);
const u32 = (b: Uint8Array, at: number) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;
const TEXT = new TextDecoder();
/** A string field inside a TLV. A length we would never display is refused
 *  rather than decoded: it is either corrupt or an attack. */
const tlvString = (b: Uint8Array, at: number, len: number, end: number): string | null =>
  len > 512 || at + len > end ? null : TEXT.decode(b.subarray(at, at + len));

/** Token-2022 `ExtensionType`, as the on-chain discriminant. Only the mint
 *  extensions a holder needs to know about are read; the rest are skipped by
 *  their declared length, and a length that runs past the slice ends the walk
 *  (nothing after it can be located). */
const EXT = {
  transferFeeConfig: 1, interestBearingConfig: 10, nonTransferable: 9, permanentDelegate: 12, transferHook: 14, metadataPointer: 18, tokenMetadata: 19, scaledUiAmount: 25, pausable: 26,
} as const;
/** The bytes Iris asks for per mint: the 82-byte base mint, the 165-byte
 *  extension header, and every extension a holder cares about. Metadata is the
 *  dernier extension on a real mint, and anything longer than this is cut by
 *  the slice instead of being parsed. */
export const MINT_SLICE = 4096;

/** One mint account's bytes → issuer facts. Null when the account is not a
 *  mint at all; a mint whose slice cuts an extension short degrades to what
 *  was readable rather than failing the read. */
export function parseMintData(bytes: Uint8Array, owner: string): MintInfo | null {
  if (owner !== TOKEN_PROGRAM && owner !== TOKEN_2022_PROGRAM) return null;
  if (bytes.length < 82) return null;
  const m: MintInfo = {
    mintAuthority: bytes[0] === 1,
    freezeAuthority: bytes[46] === 1,
    permanentDelegate: false,
    transferFeeBps: 0,
    transferHook: false,
    nonTransferable: false,
    paused: false,
    scaled: false,
    metaSymbol: null,
    metaName: null,
  };
  if (owner !== TOKEN_2022_PROGRAM) return m;
  if (bytes.length < 166) return m; // a plain mint: the account has no room for extensions
  if (bytes[165] !== 1) return null; // AccountType::Mint — anything else is not a mint
  let at = 166;
  while (at + 4 <= bytes.length) {
    const type = u16(bytes, at);
    const len = u16(bytes, at + 2);
    const start = at + 4;
    const end = start + len;
    if (type === 0 || end > bytes.length) break;
    switch (type) {
      case EXT.transferFeeConfig:
        // authority 32 + withdraw authority 32 + withheld amount 8, then the
        // older and newer TransferFee, each epoch 8 + maximum fee 8 + bps 2.
        if (len >= 108) m.transferFeeBps = Math.max(u16(bytes, start + 88), u16(bytes, start + 106));
        break;
      case EXT.nonTransferable:
        m.nonTransferable = true;
        break;
      case EXT.permanentDelegate:
        if (len >= 32 && bytes.subarray(start, start + 32).some((b) => b !== 0)) m.permanentDelegate = true;
        break;
      case EXT.transferHook:
        if (len >= 64 && bytes.subarray(start + 32, start + 64).some((b) => b !== 0)) m.transferHook = true;
        break;
      case EXT.pausable:
        if (len >= 33) m.paused = bytes[start + 32] === 1;
        break;
      case EXT.interestBearingConfig:
      case EXT.scaledUiAmount:
        m.scaled = true;
        break;
      case EXT.tokenMetadata: {
        // update authority 32 + mint 32, then name/symbol/uri as 4-byte-length
        // prefixed strings. The raw metadata is what the DEX echoes, so it is
        // only a fallback for the pool's own text.
        if (len < 64) break;
        let o = start + 64;
        const nLen = u32(bytes, o);
        const name = tlvString(bytes, o + 4, nLen, end);
        o += 4 + nLen;
        if (o + 4 <= end) {
          const sLen = u32(bytes, o);
          const symbol = tlvString(bytes, o + 4, sLen, end);
          if (name !== null) m.metaName = name;
          if (symbol !== null) m.metaSymbol = symbol;
        } else if (name !== null) {
          m.metaName = name;
        }
        break;
      }
      default:
        break;
    }
    at = end;
  }
  return m;
}

// ---------------------------------------------------------------- prices

export interface Pool {
  priceUsd: number;
  liquidityUsd: number;
  change24hPct: number | null;
  url: string | null;
  symbol: unknown;
  name: unknown;
}

/** Deepest Solana pool per wanted mint, where that mint is the base token. */
export function pickPools(payload: unknown, wanted: Set<string>, into = new Map<string, Pool>()): Map<string, Pool> {
  if (!Array.isArray(payload)) return into;
  for (const p of payload) {
    if (!isRec(p) || p.chainId !== "solana" || !isRec(p.baseToken)) continue;
    const mint = p.baseToken.address;
    if (typeof mint !== "string" || !wanted.has(mint)) continue;
    const price = num(p.priceUsd);
    const liq = num(p.liquidity?.usd);
    if (price === null || !(price > 0) || liq === null || !(liq > 0)) continue;
    const prev = into.get(mint);
    if (prev && prev.liquidityUsd >= liq) continue;
    into.set(mint, {
      priceUsd: price,
      liquidityUsd: liq,
      change24hPct: num(p.priceChange?.h24),
      url: typeof p.url === "string" && /^https:\/\/dexscreener\.com\/[^\s]*$/.test(p.url) ? p.url : null,
      symbol: p.baseToken.symbol,
      name: p.baseToken.name,
    });
  }
  return into;
}

/** DEX Screener's batch endpoint returns one pool per token, and not always
 *  the deepest (JTO: a $17K pool while a $669K one exists). Ask again, one
 *  token at a time, for a few: known tokens without a pool above the floor
 *  first, then unknown tokens that have a market but only a thin one. A token
 *  with no pool at all (most airdrop spam) is not asked about again. */
export function fallbackMints(mints: string[], pools: Map<string, Pool>, max = MAX_FALLBACKS): string[] {
  const thin = (m: string) => {
    const p = pools.get(m);
    return !p || p.liquidityUsd < MIN_LIQUIDITY_USD;
  };
  const known = mints.filter((m) => isKnown(m) && thin(m));
  const unknown = mints.filter((m) => !isKnown(m) && pools.has(m) && thin(m));
  return [...known, ...unknown].slice(0, max);
}

export interface PriceResult {
  pools: Map<string, Pool>;
  /** Mints whose batch answered, so "no pool" is a fact rather than an outage. */
  checked: Set<string>;
  complete: boolean;
}

export interface PriceReader {
  /** Throws when no price request succeeded at all. */
  pools(mints: string[]): Promise<PriceResult>;
}

class TooLarge extends Error {}

async function readCapped(res: Response, max: number): Promise<string> {
  if (Number(res.headers.get("content-length") ?? "0") > max) throw new TooLarge();
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new TooLarge();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export function dexPriceReader(fetchImpl: typeof fetch = fetch): PriceReader {
  const get = async (url: string): Promise<unknown> => {
    const res = await fetchImpl(url, { headers: { "user-agent": USER_AGENT, accept: "application/json" }, signal: AbortSignal.timeout(DEX_TIMEOUT_MS), redirect: "manual" });
    if (res.status !== 200) throw new Error(`UPSTREAM_HTTP ${res.status}`);
    return JSON.parse(await readCapped(res, MAX_DEX_BYTES));
  };
  return {
    async pools(mints) {
      const wanted = new Set(mints);
      const pools = new Map<string, Pool>();
      const checked = new Set<string>();
      const batches: string[][] = [];
      for (let i = 0; i < mints.length; i += DEX_BATCH) batches.push(mints.slice(i, i + DEX_BATCH));
      const results = await Promise.allSettled(batches.map((b) => get(`https://api.dexscreener.com/tokens/v1/solana/${b.join(",")}`)));
      if (batches.length && results.every((r) => r.status === "rejected")) throw new Error("DEX_UNAVAILABLE");
      let complete = true;
      const answered = new Set<string>();
      results.forEach((r, i) => {
        // A 200 whose body is not a list is a failed batch, not an empty
        // market: the tokens in it are unknown, and none of them may be
        // flagged no_price or thin_liquidity on the strength of it.
        if (r.status !== "fulfilled" || !Array.isArray(r.value)) {
          complete = false;
          return;
        }
        pickPools(r.value, wanted, pools);
        for (const m of batches[i]) answered.add(m);
      });
      for (const m of mints) {
        if (!answered.has(m)) continue;
        const p = pools.get(m);
        // A known token's batch pool is not necessarily its deepest (JTO: a
        // $17K pool while a $669K one exists), so only a pool above the floor
        // settles it here. An unknown token is taken at its word: no pool is
        // no market.
        if (!isKnown(m) || (p !== undefined && p.liquidityUsd >= MIN_LIQUIDITY_USD)) checked.add(m);
      }
      const again = fallbackMints(mints.filter((m) => answered.has(m)), pools);
      const extra = await Promise.allSettled(again.map((m) => get(`https://api.dexscreener.com/token-pairs/v1/solana/${m}`)));
      extra.forEach((r, i) => {
        if (r.status === "fulfilled" && Array.isArray(r.value)) {
          pickPools(r.value, wanted, pools);
          checked.add(again[i]);
        } else {
          complete = false; // no verdict for this one: it stays unknown
        }
      });
      return { pools, checked, complete };
    },
  };
}

// ---------------------------------------------------------------- chain reader

export interface ChainBalances {
  lamports: bigint;
  accounts: TokenAccountRow[];
  slot: number | null;
}

export interface ChainReader {
  balances(wallet: string): Promise<ChainBalances>;
  mints(mints: string[]): Promise<Map<string, MintInfo | null>>;
}

export interface HoldingsSources {
  chain: ChainReader;
  prices: PriceReader;
}

/** Plain JSON-RPC over fetch, so every response is size-capped before it is
 *  parsed. The URL can carry an API key: it is never logged. */
export function rpcChainReader(url: string, fetchImpl: typeof fetch = fetch): ChainReader {
  const unavailable = () => new SeekerError(503, "SOLANA_RPC_UNAVAILABLE");
  const call = async (method: string, params: unknown[]): Promise<unknown> => {
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": USER_AGENT },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
        redirect: "manual",
      });
    } catch {
      throw unavailable();
    }
    if (res.status !== 200) throw unavailable();
    let text: string;
    try {
      text = await readCapped(res, MAX_RPC_BYTES);
    } catch (e) {
      throw e instanceof TooLarge ? new SeekerError(422, "WALLET_TOO_LARGE") : unavailable();
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw unavailable();
    }
    if (!isRec(body) || body.error !== undefined || !("result" in body)) throw unavailable();
    return body.result;
  };
  const accounts = (wallet: string, programId: string) =>
    call("getTokenAccountsByOwner", [wallet, { programId }, { encoding: "jsonParsed", commitment: "confirmed" }]);
  return {
    async balances(wallet) {
      const [bal, classic, t22] = await Promise.all([call("getBalance", [wallet, { commitment: "confirmed" }]), accounts(wallet, TOKEN_PROGRAM), accounts(wallet, TOKEN_2022_PROGRAM)]);
      if (!isRec(bal) || !Number.isInteger(bal.value) || bal.value < 0) throw unavailable();
      const slot = isRec(classic) && isRec(classic.context) && Number.isSafeInteger(classic.context.slot) ? classic.context.slot : null;
      return {
        lamports: BigInt(bal.value),
        slot,
        accounts: [...parseTokenAccounts(classic, wallet, TOKEN_PROGRAM), ...parseTokenAccounts(t22, wallet, TOKEN_2022_PROGRAM)],
      };
    },
    async mints(mints) {
      if (mints.length === 0) return new Map();
      return parseMintAccounts(
        await call("getMultipleAccounts", [mints, { encoding: "base64", dataSlice: { offset: 0, length: MINT_SLICE }, commitment: "confirmed" }]),
        mints,
      );
    },
  };
}

// ---------------------------------------------------------------- assembly

interface Position {
  mint: string;
  raw: bigint;
  decimals: number;
  ui: string | null;
  frozen: boolean;
}

/** One position per mint (a wallet can hold several accounts of one token),
 *  zero balances dropped, one-of-one tokens counted as collectibles.
 *
 *  Known tokens first, then a salted shuffle: any wallet can be sent a few
 *  hundred spam mints, and ordering by mint address alone would let an
 *  airdropper grind a low prefix and take every analysed slot on every read,
 *  forever. A fresh salt per read means the slots rotate, so an owner's real
 *  token is eventually seen. */
export function selectMints(accounts: TokenAccountRow[], salt = ""): { analyzed: Position[]; notAnalyzed: number; collectibles: number } {
  const by = new Map<string, Position>();
  for (const a of accounts) {
    if (a.raw === 0n) continue;
    const prev = by.get(a.mint);
    if (!prev) by.set(a.mint, { mint: a.mint, raw: a.raw, decimals: a.decimals, ui: a.ui, frozen: a.frozen });
    else {
      prev.raw += a.raw;
      prev.ui = prev.ui !== null && a.ui !== null ? addDecimal(prev.ui, a.ui) : null;
      prev.frozen ||= a.frozen;
    }
  }
  let collectibles = 0;
  const fungible: Position[] = [];
  for (const p of by.values()) {
    if (p.decimals === 0 && p.raw === 1n) collectibles += 1;
    else fungible.push(p);
  }
  const order = (m: string) => {
    let h = 0x811c9dc5;
    const s = `${salt}|${m}`;
    for (let i = 0; i < s.length; i += 1) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
    return h;
  };
  fungible.sort((a, b) => Number(isKnown(b.mint)) - Number(isKnown(a.mint)) || order(a.mint) - order(b.mint) || (a.mint < b.mint ? -1 : 1));
  return { analyzed: fungible.slice(0, MAX_ANALYZED), notAnalyzed: Math.max(0, fungible.length - MAX_ANALYZED), collectibles };
}

const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");

export function assembleHoldings(
  chain: { lamports: bigint; slot: number | null },
  selection: { analyzed: Position[]; notAnalyzed: number; collectibles: number },
  mintInfo: Map<string, MintInfo | null>,
  prices: PriceResult & { ok: boolean },
  nowMs: number,
): HoldingsReport {
  const at = iso(nowMs);
  const reliable = (mint: string) => {
    const p = prices.pools.get(mint);
    return p && p.liquidityUsd >= MIN_LIQUIDITY_USD ? p : null;
  };
  // A pool below the floor is only evidence about a *known* token once its own
  // one-by-one lookup has settled it: the batch endpoint returns one pool per
  // token, and not always a deep one (JTO). Without that, the token is shown
  // with no price and no claim either way.
  const priceFlags = (mint: string): HoldingFlag[] => {
    const p = prices.pools.get(mint);
    if (p && p.liquidityUsd < MIN_LIQUIDITY_USD) return prices.checked.has(mint) ? ["thin_liquidity"] : [];
    return !p && prices.checked.has(mint) ? ["no_price"] : [];
  };
  const liquidity = (mint: string) => {
    const p = prices.pools.get(mint);
    return p ? Math.round(p.liquidityUsd) : null;
  };

  const holdings: Holding[] = [];
  if (chain.lamports > 0n) {
    const p = reliable(WSOL_MINT);
    const amount = units(chain.lamports, 9);
    holdings.push({
      id: "native",
      mint: WSOL_MINT,
      symbol: "SOL",
      name: "Solana",
      known: true,
      native: true,
      amount,
      priceUsd: p?.priceUsd ?? null,
      valueUsd: p ? Number(amount) * p.priceUsd : null,
      change24hPct: p?.change24hPct ?? null,
      liquidityUsd: liquidity(WSOL_MINT),
      transferFeeBps: null,
      sourceUrl: p?.url ?? null,
      flags: priceFlags(WSOL_MINT),
    });
  }
  for (const pos of selection.analyzed) {
    const known = isKnown(pos.mint) ? KNOWN_TOKENS[pos.mint] : null;
    const info = mintInfo.get(pos.mint) ?? null;
    const pool = prices.pools.get(pos.mint);
    const p = reliable(pos.mint);
    const flags: HoldingFlag[] = priceFlags(pos.mint);
    let symbol: string | null;
    let name: string | null;
    if (known) {
      symbol = known.symbol;
      name = known.name;
    } else {
      const n = checkName(pool?.symbol ?? info?.metaSymbol ?? null, pool?.name ?? info?.metaName ?? null);
      symbol = n.symbol;
      name = n.name;
      flags.push(...n.flags);
      // Issuer controls that well-known tokens are known to have (USDC can be
      // frozen, PYUSD has a permanent delegate) say little about them; on an
      // unknown token they are the rug-pull tells.
      if (info?.mintAuthority) flags.push("mint_authority");
      if (info?.freezeAuthority) flags.push("freeze_authority");
      if (info?.permanentDelegate) flags.push("permanent_delegate");
    }
    // What limits the holder's own transfers applies to every token.
    if (pos.frozen) flags.push("frozen");
    if (info && info.transferFeeBps > 0) flags.push("transfer_fee");
    if (info?.transferHook) flags.push("transfer_hook");
    if (info?.nonTransferable) flags.push("non_transferable");
    if (info?.paused) flags.push("paused");
    // Value comes from raw units — the token count a market prices — never
    // from a display amount the issuer scales (interest, scaled-UI config).
    const rawAmount = units(pos.raw, pos.decimals);
    if (info?.scaled) flags.push("scaled_amount");
    let priceUsd = p?.priceUsd ?? null;
    let valueUsd = p ? Number(rawAmount) * p.priceUsd : null;
    // An unknown token's "value" cannot exceed what its own pool could pay: an
    // airdrop claiming a billion dollars against a $50K pool is a lure, not a
    // balance. Well-known tokens are priced against real markets, CEX ones
    // included, so the rule is theirs alone to escape.
    if (!known && p && valueUsd !== null && valueUsd > p.liquidityUsd) {
      priceUsd = null;
      valueUsd = null;
      flags.push("thin_liquidity");
    }
    holdings.push({
      id: pos.mint,
      mint: pos.mint,
      symbol,
      name,
      known: !!known,
      native: false,
      amount: pos.ui ?? rawAmount,
      priceUsd,
      valueUsd,
      change24hPct: p?.change24hPct ?? null,
      liquidityUsd: liquidity(pos.mint),
      transferFeeBps: info && info.transferFeeBps > 0 ? info.transferFeeBps : null,
      sourceUrl: p?.url ?? null,
      flags: [...new Set(flags)],
    });
  }

  const key = (h: Holding) => h.symbol ?? "~";
  holdings.sort(
    (a, b) =>
      (b.valueUsd ?? -1) - (a.valueUsd ?? -1) ||
      Number(b.known) - Number(a.known) ||
      Number(b.native) - Number(a.native) ||
      (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0) ||
      (a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0),
  );
  const priced = holdings.filter((h) => h.valueUsd !== null);
  return {
    kind: "iris_holdings",
    schemaVersion: HOLDINGS_SCHEMA_VERSION,
    environment: "staging",
    observedAt: at,
    slot: chain.slot,
    totalValueUsd: priced.length ? priced.reduce((s, h) => s + (h.valueUsd ?? 0), 0) : null,
    priceFloorUsd: MIN_LIQUIDITY_USD,
    counts: { listed: holdings.length, priced: priced.length, collectibles: selection.collectibles, notAnalyzed: selection.notAnalyzed },
    holdings,
    sources: [
      { source: "solana", ok: true, observedAt: at },
      prices.ok ? { source: "dexscreener", ok: true, observedAt: at } : { source: "dexscreener", ok: false, observedAt: null, error: "UPSTREAM_UNAVAILABLE" },
    ],
  };
}

const onChain = async <T>(p: Promise<T>): Promise<T> => {
  try {
    return await p;
  } catch (e) {
    throw e instanceof SeekerError ? e : new SeekerError(503, "SOLANA_RPC_UNAVAILABLE");
  }
};

/** Read, price, assemble. A Solana failure is a 503, never an empty wallet; a
 *  price outage still returns balances, with prices null and the source down. */
export async function readHoldings(wallet: string, src: HoldingsSources, nowMs = Date.now()): Promise<HoldingsReport> {
  const chain = await onChain(src.chain.balances(wallet));
  // A fresh salt per read: which unknown tokens fit in the analysed slot is a
  // rotating sample, not whichever mints sort lowest.
  const selection = selectMints(chain.accounts, crypto.randomUUID());
  const mints = selection.analyzed.map((p) => p.mint);
  const priceMints = [WSOL_MINT, ...mints.filter((m) => m !== WSOL_MINT)];
  const [info, prices] = await Promise.all([
    onChain(src.chain.mints(mints)),
    src.prices.pools(priceMints).then(
      (r) => ({ ...r, ok: r.complete }),
      () => ({ pools: new Map<string, Pool>(), checked: new Set<string>(), complete: false, ok: false }),
    ),
  ]);
  return assembleHoldings(chain, selection, info, prices, nowMs);
}

// ---------------------------------------------------------------- consent + access

/** Does *this session* have the wallet's consent to read holdings? Consent is
 *  bound to the session that granted it, and that session must still be the
 *  device's current one: a retired session, a signed-out one, or a fresh
 *  sign-in that has not been asked yet all answer no. */
export async function hasConsent(store: SeekerStore, session: LiveSession): Promise<boolean> {
  if ((await store.get(`current:${session.mint}`)) !== session.id) return false;
  const raw = await store.get(consentKey(session.mint));
  if (!raw) return false;
  try {
    const row = JSON.parse(raw) as { wallet?: unknown; session?: unknown };
    return row.wallet === session.wallet && row.session === session.id;
  } catch {
    return false;
  }
}

export async function setConsent(store: SeekerStore, session: LiveSession, body: unknown, nowMs = Date.now()): Promise<{ holdingsConsent: boolean }> {
  if (!isRec(body) || typeof body.granted !== "boolean") throw new SeekerError(400, "BAD_REQUEST");
  const current = `current:${session.mint}`;
  if (!body.granted) {
    // Turning it off costs nothing and is never limited: a rate limit must not
    // be able to keep a wallet switched on. Only this session's own row goes,
    // and only while this session is still the device's current one.
    await store.deleteIfEquals(current, session.id, [consentKey(session.mint)]);
    return { holdingsConsent: false };
  }
  if (!(await rateLimit(store, "consent", session.mint, nowMs))) throw new SeekerError(429, "RATE_LIMITED");
  const row = JSON.stringify({ wallet: session.wallet, session: session.id, grantedAt: iso(nowMs) });
  // Compare-and-set: a grant from a session that was retired while this request
  // was in flight must not switch a newer sign-in's wallet on.
  if (!(await store.putIfEquals(current, session.id, consentKey(session.mint), row))) throw new SeekerError(401, "UNAUTHORIZED");
  return { holdingsConsent: true };
}

export interface HoldingsEnv {
  HOLDINGS_LOOKUPS_PER_MIN?: string;
}

/** The only way to a holdings read. Order matters: consent first (a request
 *  without it writes nothing and spends nothing), then this Genesis Token's
 *  limit, then the desk-wide budget, and only then the chain. */
export async function holdingsFor(env: HoldingsEnv, store: SeekerStore, session: LiveSession, src: HoldingsSources, nowMs = Date.now()): Promise<HoldingsReport> {
  if (!(await hasConsent(store, session))) throw new SeekerError(403, "HOLDINGS_CONSENT_REQUIRED");
  if (!(await rateLimit(store, "holdings", session.mint, nowMs, HOLDINGS_PER_MIN))) throw new SeekerError(429, "RATE_LIMITED");
  // "0" turns holdings reads off for the whole desk: no RPC, no price call. A
  // value that is not a number keeps the default rather than closing the door.
  const raw = env.HOLDINGS_LOOKUPS_PER_MIN;
  const n = raw === undefined || raw.trim() === "" ? DEFAULT_HOLDINGS_LOOKUPS_PER_MIN : Number(raw);
  const budget = Number.isFinite(n) && n >= 0 ? n : DEFAULT_HOLDINGS_LOOKUPS_PER_MIN;
  if (!(await rateLimit(store, "holdings-all", "all", nowMs, budget))) throw new SeekerError(429, "RATE_LIMITED");
  const report = await readHoldings(session.wallet, src, nowMs);
  // A read takes seconds. If consent was withdrawn, or the session retired,
  // while it ran, the balances are dropped rather than handed over.
  if (!(await hasConsent(store, session))) throw new SeekerError(403, "HOLDINGS_CONSENT_REQUIRED");
  return report;
}
