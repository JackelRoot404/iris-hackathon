import { invocationEvidence, type InvocationEvidence } from "./discovery.ts";
// Seeker trader review: an opt-in, read-only look at the signed-in wallet's
// recent trading, in SOL terms, with a deterministic "what kind of trader"
// verdict.
//
//   - Only the session's own wallet is read. A request carries no address, and
//     anything in the query string or headers is ignored.
//   - Nothing is read before the owner opts in: the review rides the same
//     consent as holdings, bound to the wallet that granted it, and a request
//     without it is refused before any Solana call.
//   - Only the newest MAX_TXS transactions are read, from responses capped by
//     size. Nothing is stored: read, counted, returned, dropped. Logs carry no
//     wallet, mint or amount.
//   - Amounts are SOL taken from the transactions themselves. Iris has no
//     historical USD prices, so nothing is converted to dollars and a
//     token-to-token swap is counted but never valued.
//   - Numbers the window cannot support are absent, not guessed: an unreadable
//     transaction is counted, a failed one is skipped, and a verdict needs the
//     swaps to back it.
//
// Nothing here builds, signs or submits a transaction.

import { USER_AGENT } from "./board.ts";
import { checkName, hasConsent, KNOWN_TOKENS, units, WSOL_MINT } from "./holdings.ts";
import { rateLimit, SeekerError, type LiveSession, type SeekerStore } from "./seeker.ts";

export const REVIEW_SCHEMA_VERSION = 1;
/** Newest transactions read per review. Oldest ones fall out of the window. */
export const MAX_TXS = 60;
/** `getTransaction` calls per JSON-RPC batch request. */
export const RPC_BATCH = 10;
/** Reviews per Genesis Token per minute. */
export const REVIEW_PER_MIN = 2;
/** Reviews per minute across every caller. A review costs up to ~61 RPC
 *  credits (1 signature list + 60 transactions); two a minute caps the worst
 *  case near what holdings can spend at its own default (30 reads x ~4 calls),
 *  rather than above it. */
export const DEFAULT_REVIEW_LOOKUPS_PER_MIN = 2;
/** A SOL leg smaller than this is account rent or a fee, not a trade. */
export const MIN_TRADE_LAMPORTS = 5_000_000n;
/** Tokens named through DEX Screener in one call; the rest show no symbol. */
const MAX_NAMES = 30;
const DEX_TIMEOUT_MS = 6_000;
const RPC_TIMEOUT_MS = 15_000;
const MAX_RPC_BYTES = 2_000_000;
const MAX_DEX_BYTES = 1_000_000;
/** 2100-01-01: a block time outside this is not a date Iris will format. */
const MAX_BLOCK_TIME = 4_102_444_800;
const DAY_MS = 86_400_000;
const SHORT_WINDOW_DAYS = 7;

/** Every verdict the desk can reach. The app has wording for each; a test in
 *  iris-mobile checks that no verdict is left without it. */
export const VERDICTS = ["no_history", "unreadable", "no_trades", "too_few", "flipper", "swing", "accumulator", "active", "mixed"] as const;
export type Verdict = (typeof VERDICTS)[number];

/** Every note the desk can attach, for the app to word. */
export const REVIEW_NOTES = ["window_only", "sol_only", "short_history", "transfers_excluded", "t2t_excluded", "bundle_excluded", "failed_excluded", "unreadable_rows", "not_advice"] as const;
export type ReviewNote = (typeof REVIEW_NOTES)[number];

export interface ReviewPosition {
  symbol: string | null;
  /** Exact decimal SOL strings, as counted from the transactions. */
  spentSol: string;
  receivedSol: string;
  netSol: string;
  buys: number;
  sells: number;
  firstAt: string;
  lastAt: string;
  /** Seconds between the first buy and the last sell, for a round trip. */
  holdSecs: number | null;
  /** True when this window bought more of the token than it sold and no
   *  token-to-token swap touched it: nothing was sold, so the net is an open
   *  position rather than a result. */
  held: boolean;
}

export interface ReviewReport {
  kind: "iris_review";
  schemaVersion: typeof REVIEW_SCHEMA_VERSION;
  environment: "staging";
  observedAt: string;
  window: { requested: number; scanned: number; failed: number; unreadable: number; undated: number; from: string | null; to: string | null };
  activity: {
    buys: number;
    sells: number;
    tokenToToken: number;
    /** Transactions that moved several tokens one way: counted, never split
     *  across them, because the RPC does not say which token paid what. */
    complex: number;
    tokensTraded: number;
    transfersIn: number;
    transfersOut: number;
    solSpent: string;
    solReceived: string;
    netSol: string;
    feesSol: string;
    minTradeSol: string;
  };
  positions: ReviewPosition[];
  counts: { positions: number; roundTrips: number; winners: number; losers: number; medianHoldSecs: number | null };
  verdict: { code: Verdict };
  notes: ReviewNote[];
  sources: { source: string; ok: boolean; observedAt: string | null; error?: string }[];
}

// ---------------------------------------------------------------- rpc shapes

type R = Record<string, any>;
const isRec = (v: unknown): v is R => typeof v === "object" && v !== null && !Array.isArray(v);
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** A transaction signature is 64 bytes of base58: longer than an address, and
 *  the address pattern would silently drop every real one. */
const SIG58 = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const DIGITS = /^\d{1,40}$/;

export interface TxBalanceRow {
  mint: string;
  owner: string;
  /** Raw units, as the chain reported them. */
  amount: string;
}

/** One transaction, cut down to what the review counts. */
export interface RawTx {
  discovery?: InvocationEvidence;
  signature: string;
  /** Unix seconds, or null when the RPC reported none. */
  blockTime: number | null;
  err: unknown;
  /** Lamports, as charged to the fee payer. */
  fee: number;
  feePayer: string | null;
  accountKeys: string[];
  preBalances: number[];
  postBalances: number[];
  preTokens: TxBalanceRow[];
  postTokens: TxBalanceRow[];
}

export interface Sig {
  signature: string;
  blockTime: number | null;
  failed: boolean;
}

export interface HistoryWindow {
  /** The wallet's newest signatures that were asked about. */
  requested: number;
  /** Signatures the RPC itself marked failed; they are never fetched. */
  failed: number;
  txs: RawTx[];
}

export interface HistoryReader {
  transactions(wallet: string, limit: number): Promise<HistoryWindow>;
}

export interface NameReader {
  names(mints: string[]): Promise<{ names: Map<string, string | null>; ok: boolean }>;
}

export interface ReviewSources {
  history: HistoryReader;
  names: NameReader;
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

/** A block time, or null. Bounded, because `new Date(NaN)` and
 *  `new Date(1e15)` both throw out of assembly and would turn a readable
 *  window into a 500 after the credits were already spent. */
const blockTimeOf = (v: unknown): number | null =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0 && v <= MAX_BLOCK_TIME ? v : null;

/** `getSignaturesForAddress` result → the signatures worth fetching, and how
 *  many rows were asked about. A row the RPC marked failed is counted, never
 *  fetched: a failed transaction moved nothing, and fetching it would spend a
 *  credit to learn that. A row whose signature cannot be read is counted and
 *  never fetched either: it stays visible as an unreadable entry. */
export function parseSignatures(result: unknown, limit = MAX_TXS, deduplicate = false): { requested: number; sigs: Sig[] } {
  if (!Array.isArray(result)) throw new SeekerError(503, "SOLANA_RPC_UNAVAILABLE");
  // The RPC is asked for `limit` rows and must not answer with more; a longer
  // answer is cut, not counted, so the window cannot claim more than it covers.
  const bounded = result.slice(0, Math.max(0, limit));
  const seen = new Set<string>();
  const rows = deduplicate ? bounded.filter(row => {
    if (!isRec(row) || typeof row.signature !== "string") return true;
    if (seen.has(row.signature)) return false;
    seen.add(row.signature); return true;
  }) : bounded;
  const sigs: Sig[] = [];
  for (const row of rows) {
    if (!isRec(row) || typeof row.signature !== "string" || !SIG58.test(row.signature)) continue;
    sigs.push({
      signature: row.signature,
      blockTime: blockTimeOf(row.blockTime),
      failed: row.err !== null && row.err !== undefined,
    });
  }
  return { requested: rows.length, sigs };
}

/** Token balance rows of one transaction. A row that looks like a balance but
 *  cannot be read makes the whole transaction unreadable rather than silently
 *  shifting a delta. */
function tokenRows(raw: unknown): { rows: TxBalanceRow[]; bad: boolean } {
  if (!Array.isArray(raw)) return { rows: [], bad: false };
  const rows: TxBalanceRow[] = [];
  let bad = false;
  for (const row of raw) {
    if (!isRec(row) || typeof row.mint !== "string" || !B58.test(row.mint) || typeof row.owner !== "string") {
      bad = true;
      continue;
    }
    const ta = row.uiTokenAmount;
    if (!isRec(ta) || typeof ta.amount !== "string" || !DIGITS.test(ta.amount)) {
      bad = true;
      continue;
    }
    rows.push({ mint: row.mint, owner: row.owner, amount: ta.amount });
  }
  return { rows, bad };
}

/** One `getTransaction` (jsonParsed) result → the fields the review counts, or
 *  null when it cannot be read as a transaction at all. */
export function parseTx(result: unknown, signature: string): RawTx | null {
  if (!isRec(result)) return null;
  const tx = isRec(result.transaction) ? result.transaction : null;
  const msg = tx && isRec(tx.message) ? tx.message : null;
  const meta = isRec(result.meta) ? result.meta : null;
  if (!msg || !meta || !Array.isArray(msg.accountKeys)) return null;
  const keys: string[] = [];
  for (const k of msg.accountKeys) {
    const p = typeof k === "string" ? k : isRec(k) && typeof k.pubkey === "string" ? k.pubkey : null;
    if (!p || !B58.test(p)) return null;
    keys.push(p);
  }
  const lamports = (xs: unknown): number[] | null => {
    if (!Array.isArray(xs) || xs.length !== keys.length) return null;
    const out: number[] = [];
    for (const v of xs) {
      if (!Number.isSafeInteger(v) || (v as number) < 0) return null;
      out.push(v as number);
    }
    return out;
  };
  const pre = lamports(meta.preBalances);
  const post = lamports(meta.postBalances);
  if (!pre || !post) return null;
  const preTokens = tokenRows(meta.preTokenBalances);
  const postTokens = tokenRows(meta.postTokenBalances);
  if (preTokens.bad || postTokens.bad) return null;
  return {
    signature,
    discovery: invocationEvidence(result, signature),
    blockTime: blockTimeOf(result.blockTime),
    err: meta.err ?? null,
    fee: Number.isSafeInteger(meta.fee) && meta.fee >= 0 ? meta.fee : 0,
    feePayer: keys[0] ?? null,
    accountKeys: keys,
    preBalances: pre,
    postBalances: post,
    preTokens: preTokens.rows,
    postTokens: postTokens.rows,
  };
}

/** Plain JSON-RPC over fetch, batched, so 60 transactions cost 6 requests
 *  rather than 60. The URL can carry an API key: it is never logged. */
export function rpcHistoryReader(url: string, fetchImpl: typeof fetch = fetch, deduplicate = false): HistoryReader {
  const unavailable = () => new SeekerError(503, "SOLANA_RPC_UNAVAILABLE");
  const call = async (body: unknown): Promise<unknown> => {
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": USER_AGENT },
        body: JSON.stringify(body),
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
    } catch {
      throw unavailable();
    }
    try {
      return JSON.parse(text);
    } catch {
      throw unavailable();
    }
  };
  return {
    async transactions(wallet, limit) {
      const sigRes = await call({ jsonrpc: "2.0", id: "sigs", method: "getSignaturesForAddress", params: [wallet, { limit, commitment: "confirmed" }] });
      if (!isRec(sigRes) || sigRes.error !== undefined || !("result" in sigRes)) throw unavailable();
      const { requested, sigs } = parseSignatures(sigRes.result, limit, deduplicate);
      const wanted = sigs.filter((s) => !s.failed);
      const batches: Sig[][] = [];
      for (let i = 0; i < wanted.length; i += RPC_BATCH) batches.push(wanted.slice(i, i + RPC_BATCH));
      // One request per batch, each answered in one response. A batch that does
      // not answer is a failure, not a smaller window: half a history would
      // make every number below it wrong.
      const responses = await Promise.all(
        batches.map((b, bi) =>
          call(
            b.map((s, i) => ({
              jsonrpc: "2.0",
              id: bi * RPC_BATCH + i,
              method: "getTransaction",
              // Version 1 is what mainnet swaps are written in as of 2026-11:
              // with maxSupportedTransactionVersion 0 the RPC answers
              // -32015 for every one of them, and 4 of 10 sampled mainnet
              // swaps came back unreadable. jsonParsed still inlines lookup
              // keys into accountKeys, so balances line up index for index.
              params: [s.signature, { encoding: "jsonParsed", commitment: "confirmed", maxSupportedTransactionVersion: 1 }],
            })),
          ),
        ),
      );
      const txs: RawTx[] = [];
      responses.forEach((r, bi) => {
        if (!Array.isArray(r)) throw unavailable();
        const byId = new Map<number, R>();
        for (const row of r) if (isRec(row) && Number.isInteger(row.id)) byId.set(row.id as number, row);
        batches[bi].forEach((s, i) => {
          const row = byId.get(bi * RPC_BATCH + i);
          // A per-call error (an old transaction the node no longer keeps) is
          // one unreadable entry, and stays visible as such in the window. A
          // row that carries `error: null` is a success: `=== undefined` would
          // read every such transaction as unreadable.
          const tx = row && row.error == null ? parseTx(row.result, s.signature) : null;
          if (tx) txs.push(tx);
        });
      });
      return { requested, failed: sigs.length - wanted.length, txs };
    },
  };
}

// ---------------------------------------------------------------- names

/** Names for the mints the review shows: the desk's own allowlist first, then
 *  one DEX Screener call for the rest. A name is cosmetic — a failed call
 *  leaves symbols null and the review is served anyway. Unknown names are
 *  cleaned and checked exactly like holdings: a lure or a link is withheld. */
export function dexNameReader(fetchImpl: typeof fetch = fetch): NameReader {
  return {
    async names(mints) {
      const names = new Map<string, string | null>();
      const wanted: string[] = [];
      for (const m of mints) {
        const known = KNOWN_TOKENS[m];
        if (known) names.set(m, known.symbol);
        else if (wanted.length < MAX_NAMES) wanted.push(m);
      }
      if (wanted.length === 0) return { names, ok: true };
      try {
        const res = await fetchImpl(`https://api.dexscreener.com/tokens/v1/solana/${wanted.join(",")}`, {
          headers: { "user-agent": USER_AGENT, accept: "application/json" },
          signal: AbortSignal.timeout(DEX_TIMEOUT_MS),
          redirect: "manual",
        });
        if (res.status !== 200) throw new Error(`UPSTREAM_HTTP ${res.status}`);
        const payload: unknown = JSON.parse(await readCapped(res, MAX_DEX_BYTES));
        if (!Array.isArray(payload)) throw new Error("UPSTREAM_MALFORMED");
        const want = new Set(wanted);
        for (const p of payload) {
          if (!isRec(p) || p.chainId !== "solana" || !isRec(p.baseToken)) continue;
          const mint = p.baseToken.address;
          if (typeof mint !== "string" || !want.has(mint)) continue;
          // Same cleaner as holdings: an unsafe name, or one that copies a
          // known token's, is withheld rather than put on screen.
          const n = checkName(p.baseToken.symbol, p.baseToken.name);
          names.set(mint, n.flags.length > 0 ? null : n.symbol);
        }
        return { names, ok: true };
      } catch {
        return { names, ok: false };
      }
    },
  };
}

// ---------------------------------------------------------------- ledger

interface Pos {
  mint: string;
  spent: bigint;
  received: bigint;
  /** Raw token units bought and sold for SOL inside this window. They decide
   *  whether a position closed: SOL received for a position still half held is
   *  not a result. Units are per mint, so they compare directly. */
  bought: bigint;
  sold: bigint;
  buys: number;
  sells: number;
  firstMs: number;
  lastMs: number;
  /** Moved in a token-to-token swap: counted, never valued. */
  t2t: boolean;
  /** Moved in any swap at all, so it is a token this wallet traded. */
  swapped: boolean;
}

export interface Ledger {
  requested: number;
  failed: number;
  parsed: number;
  unreadable: number;
  undated: number;
  buys: number;
  sells: number;
  tokenToToken: number;
  complex: number;
  transfersIn: number;
  transfersOut: number;
  solSpent: bigint;
  solReceived: bigint;
  fees: bigint;
  tokens: Map<string, Pos>;
  fromMs: number | null;
  toMs: number | null;
}

/** Per-transaction balance deltas → what the wallet traded.
 *
 *  wSOL is folded into the SOL leg, so wrapping SOL is not a trade and a swap
 *  from a wSOL account is still priced in SOL. A buy or a sell needs a SOL leg
 *  of at least MIN_TRADE_LAMPORTS; anything smaller is rent or a fee, and the
 *  token moved is counted as a transfer instead. A transaction that moves
 *  tokens both ways is a token-to-token swap: counted, never valued, because
 *  Iris has no price for the token that left. */
export function buildLedger(win: HistoryWindow, wallet: string): Ledger {
  const l: Ledger = {
    requested: win.requested,
    failed: win.failed,
    parsed: 0,
    unreadable: 0,
    undated: 0,
    buys: 0,
    sells: 0,
    tokenToToken: 0,
    complex: 0,
    transfersIn: 0,
    transfersOut: 0,
    solSpent: 0n,
    solReceived: 0n,
    fees: 0n,
    tokens: new Map(),
    fromMs: null,
    toMs: null,
  };
  // Signatures that were asked about and never came back (an old transaction
  // the node no longer keeps) are unreadable, and the window says so.
  l.unreadable += Math.max(0, win.requested - win.failed - win.txs.length);
  for (const t of win.txs) {
    if (t.err !== null && t.err !== undefined) {
      l.failed += 1;
      continue;
    }
    if (t.blockTime === null) {
      l.undated += 1;
      continue;
    }
    const idx = t.accountKeys.indexOf(wallet);
    if (idx < 0) {
      l.unreadable += 1;
      continue;
    }
    const ms = t.blockTime * 1000;
    l.parsed += 1;
    l.fromMs = l.fromMs === null ? ms : Math.min(l.fromMs, ms);
    l.toMs = l.toMs === null ? ms : Math.max(l.toMs, ms);
    if (t.feePayer === wallet) l.fees += BigInt(t.fee);

    const pre = new Map<string, bigint>();
    const post = new Map<string, bigint>();
    for (const row of t.preTokens) if (row.owner === wallet) pre.set(row.mint, (pre.get(row.mint) ?? 0n) + BigInt(row.amount));
    for (const row of t.postTokens) if (row.owner === wallet) post.set(row.mint, (post.get(row.mint) ?? 0n) + BigInt(row.amount));

    const wsol = (post.get(WSOL_MINT) ?? 0n) - (pre.get(WSOL_MINT) ?? 0n);
    pre.delete(WSOL_MINT);
    post.delete(WSOL_MINT);
    const sol = BigInt(t.postBalances[idx]) - BigInt(t.preBalances[idx]) + wsol;

    const ins: [string, bigint][] = [];
    const outs: [string, bigint][] = [];
    for (const mint of new Set([...pre.keys(), ...post.keys()])) {
      const d = (post.get(mint) ?? 0n) - (pre.get(mint) ?? 0n);
      if (d > 0n) ins.push([mint, d]);
      else if (d < 0n) outs.push([mint, -d]);
    }

    const pos = (mint: string) => {
      let p = l.tokens.get(mint);
      if (!p) {
        p = { mint, spent: 0n, received: 0n, bought: 0n, sold: 0n, buys: 0, sells: 0, firstMs: ms, lastMs: ms, t2t: false, swapped: false };
        l.tokens.set(mint, p);
      }
      p.firstMs = Math.min(p.firstMs, ms);
      p.lastMs = Math.max(p.lastMs, ms);
      return p;
    };

    if (ins.length > 0 && outs.length > 0) {
      // Both directions: nothing here can be priced.
      l.tokenToToken += 1;
      for (const [m] of [...ins, ...outs]) {
        const p = pos(m);
        p.t2t = true;
        p.swapped = true;
      }
      continue;
    }
    if (ins.length === 1 && outs.length === 0 && sol <= -MIN_TRADE_LAMPORTS) {
      const p = pos(ins[0][0]);
      p.spent += -sol;
      p.bought += ins[0][1];
      p.buys += 1;
      p.swapped = true;
      l.buys += 1;
      l.solSpent += -sol;
      continue;
    }
    if (outs.length === 1 && ins.length === 0 && sol >= MIN_TRADE_LAMPORTS) {
      const p = pos(outs[0][0]);
      p.received += sol;
      p.sold += outs[0][1];
      p.sells += 1;
      p.swapped = true;
      l.sells += 1;
      l.solReceived += sol;
      continue;
    }
    // Several tokens moved one way for one SOL amount: counted, not split.
    const many = ins.length > 1 && outs.length === 0 && sol <= -MIN_TRADE_LAMPORTS ? true : outs.length > 1 && ins.length === 0 && sol >= MIN_TRADE_LAMPORTS;
    if (many) {
      l.complex += 1;
      // Counted as a swap, and the tokens are traded, but never split: the RPC
      // does not say which token paid what.
      for (const [m] of [...ins, ...outs]) pos(m).swapped = true;
      continue;
    }
    if (ins.length > 0 && outs.length === 0) {
      l.transfersIn += ins.length;
      continue;
    }
    if (outs.length > 0 && ins.length === 0) {
      l.transfersOut += outs.length;
    }
    // A transaction with no token movement is a SOL transfer or an account
    // cleanup: not trading, so not counted.
  }
  return l;
}

// ---------------------------------------------------------------- verdict

export interface VerdictInput {
  /** Transactions the window actually counted. */
  scanned: number;
  /** Every swap counted: buys, sells, token-to-token and bundles. */
  swaps: number;
  buys: number;
  sells: number;
  /** Round trips that closed inside the window (see buildLedger). */
  roundTrips: number;
  /** Swaps that were counted and never valued: token-to-token plus bundles. */
  other: number;
  medianHoldSecs: number | null;
}

/** The trader type, from counts alone. Ordered rules, first match wins.
 *
 *  - "No trades" means no swaps at all, so a bundle or a token-to-token swap
 *    counts: a trader who only did those has not been idle.
 *  - A hold time needs at least two closed round trips: a median of one trade
 *    is that trade, not a style. The old `swaps >= 8` gate is gone with it.
 *  - Accumulating means SOL in, tokens kept: a wallet that also rotates tokens
 *    token-to-token or through bundles is doing something else.
 *
 *  Six hours or three days are product words for "fast" and "days", not advice. */
export function verdictFor(v: VerdictInput): Verdict {
  if (v.scanned === 0) return "no_history";
  if (v.swaps === 0) return "no_trades";
  if (v.swaps < 3) return "too_few";
  if (v.roundTrips >= 2 && v.medianHoldSecs !== null && v.medianHoldSecs < 6 * 3600) return "flipper";
  if (v.roundTrips >= 2 && v.medianHoldSecs !== null && v.medianHoldSecs < 72 * 3600) return "swing";
  if (v.buys >= 3 && v.sells <= 1 && v.other === 0) return "accumulator";
  if (v.swaps >= 20) return "active";
  return "mixed";
}

// ---------------------------------------------------------------- assembly

const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");

/** Exact decimal SOL, sign included. */
export function sol(lamports: bigint): string {
  const neg = lamports < 0n;
  const s = units(neg ? -lamports : lamports, 9);
  return neg ? `-${s}` : s;
}

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

/** Biggest move first, then most trades, then mint — so two runs over the same
 *  window always order the same way. */
const rankOrder = (a: Pos, b: Pos): number => {
  const an = a.received - a.spent;
  const bn = b.received - b.spent;
  const av = an < 0n ? -an : an;
  const bv = bn < 0n ? -bn : bn;
  if (av !== bv) return av > bv ? -1 : 1;
  if (a.buys + a.sells !== b.buys + b.sells) return b.buys + b.sells - (a.buys + a.sells);
  return a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0;
};

export function assembleReview(l: Ledger, names: Map<string, string | null>, namesOk: boolean, nowMs: number): ReviewReport {
  const at = iso(nowMs);
  // A round trip counts only when the window saw the whole thing: the position
  // was bought and sold for SOL, and sold in full. Half a position sold is not
  // a win or a loss yet, and a token moved through a token swap has no SOL
  // result at all.
  const closed = [...l.tokens.values()].filter((p) => p.bought > 0n && p.sold >= p.bought && !p.t2t);
  const nets = closed.map((p) => p.received - p.spent);
  const winners = nets.filter((n) => n > 0n).length;
  const losers = nets.filter((n) => n < 0n).length;
  const medianHoldSecs = median(closed.map((p) => Math.max(0, Math.floor((p.lastMs - p.firstMs) / 1000))));
  const swaps = l.buys + l.sells + l.tokenToToken + l.complex;

  const ranked = [...l.tokens.values()].filter((p) => p.buys + p.sells > 0).sort(rankOrder);

  const positions: ReviewPosition[] = ranked.slice(0, 5).map((p) => ({
    symbol: names.get(p.mint) ?? null,
    spentSol: sol(p.spent),
    receivedSol: sol(p.received),
    netSol: sol(p.received - p.spent),
    buys: p.buys,
    sells: p.sells,
    firstAt: iso(p.firstMs),
    lastAt: iso(p.lastMs),
    holdSecs: p.buys > 0 && p.sells > 0 ? Math.max(0, Math.floor((p.lastMs - p.firstMs) / 1000)) : null,
    held: p.bought > p.sold && !p.t2t,
  }));

  const span = l.fromMs !== null && l.toMs !== null ? l.toMs - l.fromMs : 0;
  const notes: ReviewNote[] = ["window_only", "sol_only"];
  if (l.fromMs !== null && span < SHORT_WINDOW_DAYS * DAY_MS) notes.push("short_history");
  if (l.transfersIn + l.transfersOut > 0) notes.push("transfers_excluded");
  if (l.tokenToToken > 0) notes.push("t2t_excluded");
  if (l.complex > 0) notes.push("bundle_excluded");
  if (l.failed > 0) notes.push("failed_excluded");
  if (l.unreadable + l.undated > 0) notes.push("unreadable_rows");
  notes.push("not_advice");

  return {
    kind: "iris_review",
    schemaVersion: REVIEW_SCHEMA_VERSION,
    environment: "staging",
    observedAt: at,
    window: { requested: l.requested, scanned: l.parsed, failed: l.failed, unreadable: l.unreadable, undated: l.undated, from: l.fromMs === null ? null : iso(l.fromMs), to: l.toMs === null ? null : iso(l.toMs) },
    activity: {
      buys: l.buys,
      sells: l.sells,
      tokenToToken: l.tokenToToken,
      complex: l.complex,
      tokensTraded: [...l.tokens.values()].filter((p) => p.swapped).length,
      transfersIn: l.transfersIn,
      transfersOut: l.transfersOut,
      solSpent: sol(l.solSpent),
      solReceived: sol(l.solReceived),
      netSol: sol(l.solReceived - l.solSpent),
      feesSol: sol(l.fees),
      minTradeSol: sol(MIN_TRADE_LAMPORTS),
    },
    positions,
    counts: { positions: ranked.length, roundTrips: closed.length, winners, losers, medianHoldSecs },
    verdict: {
      code:
        // Nothing to read at all is not "no trades": it is a window Iris could
        // not read, and it says so instead of calling the wallet idle.
        l.requested > 0 && l.parsed === 0 && l.unreadable + l.undated > 0
          ? "unreadable"
          : verdictFor({
              scanned: l.parsed,
              swaps,
              buys: l.buys,
              sells: l.sells,
              roundTrips: closed.length,
              other: l.tokenToToken + l.complex,
              medianHoldSecs,
            }),
    },
    notes,
    sources: [
      { source: "solana", ok: true, observedAt: at },
      namesOk ? { source: "dexscreener", ok: true, observedAt: at } : { source: "dexscreener", ok: false, observedAt: null, error: "UPSTREAM_UNAVAILABLE" },
    ],
  };
}

// ---------------------------------------------------------------- access

export interface ReviewEnv {
  REVIEW_LOOKUPS_PER_MIN?: string;
}

/** The only way to a review. Order matters: consent first (a request without
 *  it writes nothing and spends nothing), then this Genesis Token's limit,
 *  then the desk-wide budget, and only then the chain. */
export async function reviewFor(env: ReviewEnv, store: SeekerStore, session: LiveSession, src: ReviewSources, nowMs = Date.now()): Promise<ReviewReport> {
  if (!(await hasConsent(store, session))) throw new SeekerError(403, "REVIEW_CONSENT_REQUIRED");
  // "0" turns reviews off for the whole desk: no RPC, no name call. Checked
  // before any counter, because `rateLimit` counts the attempt: a request the
  // desk is going to refuse must not also spend the caller's own minute. A
  // value that is not a number keeps the default rather than closing the door.
  const raw = env.REVIEW_LOOKUPS_PER_MIN;
  const n = raw === undefined || raw.trim() === "" ? DEFAULT_REVIEW_LOOKUPS_PER_MIN : Number(raw);
  const budget = Number.isFinite(n) && n >= 0 ? n : DEFAULT_REVIEW_LOOKUPS_PER_MIN;
  if (budget === 0) throw new SeekerError(429, "RATE_LIMITED");
  if (!(await rateLimit(store, "review", session.mint, nowMs, REVIEW_PER_MIN))) throw new SeekerError(429, "RATE_LIMITED");
  if (!(await rateLimit(store, "review-all", "all", nowMs, budget))) throw new SeekerError(429, "RATE_LIMITED");
  let win: HistoryWindow;
  try {
    win = await src.history.transactions(session.wallet, MAX_TXS);
  } catch (e) {
    throw e instanceof SeekerError ? e : new SeekerError(503, "SOLANA_RPC_UNAVAILABLE");
  }
  const ledger = buildLedger(win, session.wallet);
  const traded = [...ledger.tokens.values()]
    .filter((p) => p.buys + p.sells > 0)
    .sort(rankOrder)
    .map((p) => p.mint);
  // A name call is cosmetic and the wallet can withdraw consent while the
  // chain read runs: check once more before spending the upstream call.
  if (!(await hasConsent(store, session))) throw new SeekerError(403, "REVIEW_CONSENT_REQUIRED");
  let names = new Map<string, string | null>();
  let namesOk = true;
  try {
    const r = await src.names.names(traded.slice(0, MAX_NAMES));
    names = r.names;
    namesOk = r.ok;
  } catch {
    namesOk = false;
  }
  const report = assembleReview(ledger, names, namesOk, nowMs);
  // A review takes seconds. If consent was withdrawn, or the session retired,
  // while it ran, the report is dropped rather than handed over.
  if (!(await hasConsent(store, session))) throw new SeekerError(403, "REVIEW_CONSENT_REQUIRED");
  return report;
}
