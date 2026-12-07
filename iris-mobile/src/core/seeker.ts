// Seeker sign-in: client side of Sign-in-with-Solana against the Iris desk.
//
// The server issues the whole SIWS payload; the wallet signs it; the server
// verifies the signature and the Seeker Genesis Token and returns a session.
// This module only shapes and validates data, so it runs under node tests.
// The wallet itself is reached through Mobile Wallet Adapter in
// src/wallet.ts. Nothing here builds or signs a transaction.

import { STAGING_API } from "./connect";

export interface SiwsPayload {
  domain: string;
  uri: string;
  statement: string;
  version: string;
  chainId: string;
  nonce: string;
  issuedAt: string;
  expirationTime: string;
}

export interface SeekerSession {
  kind: "seeker";
  api: string;
  token: string;
  wallet: string;
  skr: string | null;
  memberNumber: string;
  trialEndsAt: string;
  sessionExpiresAt: string;
  /** When the desk minted this session; tells two sign-ins of one wallet apart. */
  signedInAt: string;
}

export type SignInFailure =
  | "cancelled"
  | "no_wallet"
  | "not_a_seeker"
  | "trial_ended"
  | "signature_rejected"
  | "expired"
  | "server_unavailable"
  | "offline"
  | "bad_response";

const EXPECTED_HOST = new URL(STAGING_API).host;

/** Must match the desk's own wording exactly: the wallet is about to display
 *  this text, so a compromised or tampered response may not rewrite it. */
export const SIGN_IN_STATEMENT = "Sign in to Iris with your Seeker. This proves you hold this wallet; it is not a transaction and costs nothing.";
const MAX_CLOCK_SKEW_MS = 5 * 60_000;

/** Milliseconds for a canonical whole-second UTC instant ("2026-11-23T20:13:01Z"),
 *  or null. The round trip refuses milliseconds, offsets, and impossible dates
 *  that Date.parse would silently roll over (Feb 30 becomes Mar 2). */
function canonicalInstant(s: string): number | null {
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().replace(".000Z", "Z") === s ? ms : null;
}

/** Refuse any payload that doesn't bind to the staging desk on mainnet, so a
 *  tampered response can't make the wallet sign for another site. */
export function checkIssuedPayload(raw: unknown, nowMs: number): SiwsPayload | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  const str = (k: string) => (typeof p[k] === "string" ? (p[k] as string) : null);
  const out = {
    domain: str("domain"),
    uri: str("uri"),
    statement: str("statement"),
    version: str("version"),
    chainId: str("chainId"),
    nonce: str("nonce"),
    issuedAt: str("issuedAt"),
    expirationTime: str("expirationTime"),
  };
  if (Object.values(out).some((v) => v === null)) return null;
  if (out.domain !== EXPECTED_HOST || out.uri !== STAGING_API) return null;
  if (out.chainId !== "solana:mainnet" || out.version !== "1") return null;
  if (!/^[0-9a-f]{72}$/.test(out.nonce!)) return null;
  if (out.statement !== SIGN_IN_STATEMENT) return null;
  // Backstop: every field above is already pinned to an exact value or a strict
  // format, so this cannot fire today. It stays so that loosening any one of
  // them later can never let a second line into the wallet prompt.
  for (const v of Object.values(out)) if (/[\r\n]/.test(v!)) return null;
  const issued = canonicalInstant(out.issuedAt!);
  const exp = canonicalInstant(out.expirationTime!);
  if (issued === null || exp === null) return null;
  // Each bound asks "is it inside?", so a NaN can never pass by comparing false.
  if (!(exp > nowMs)) return null;
  if (!(exp - issued > 0 && exp - issued <= 5 * 60_000)) return null;
  if (!(Math.abs(issued - nowMs) <= MAX_CLOCK_SKEW_MS)) return null;
  return out as SiwsPayload;
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function base58(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros += 1;
  const digits: number[] = [];
  for (const byte of bytes) {
    let carry = byte;
    for (let i = 0; i < digits.length; i += 1) {
      carry += digits[i] << 8;
      digits[i] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  return "1".repeat(zeros) + digits.reverse().map((d) => B58[d]).join("");
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Base64 or base64url → bytes. MWA hands back base64 strings. */
export function fromBase64(s: string): Uint8Array | null {
  const clean = s.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  if (!/^[A-Za-z0-9+/]*$/.test(clean) || clean.length % 4 === 1) return null;
  const out: number[] = [];
  let buf = 0;
  let bits = 0;
  for (const ch of clean) {
    buf = (buf << 6) | B64.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buf >> bits) & 0xff);
    }
  }
  return new Uint8Array(out);
}

export interface WalletSignInResult {
  /** base64 public key, as MWA returns it */
  address: string;
  /** base64 */
  signed_message: string;
  /** base64 */
  signature: string;
}

/** MWA's sign_in_result → the exact body /v1/auth/seeker expects. */
export function signInBody(issued: SiwsPayload, r: WalletSignInResult): { address: string; nonce: string; signature: number[]; signedMessage: number[] } | null {
  const pub = fromBase64(r.address);
  const sig = fromBase64(r.signature);
  const msg = fromBase64(r.signed_message);
  if (!pub || pub.length !== 32 || !sig || sig.length !== 64 || !msg || msg.length === 0 || msg.length > 4096) return null;
  return { address: base58(pub), nonce: issued.nonce, signature: [...sig], signedMessage: [...msg] };
}

const ERROR_MAP: Record<string, SignInFailure> = {
  NO_SEEKER_GENESIS_TOKEN: "not_a_seeker",
  TRIAL_ENDED: "trial_ended",
  BAD_SIGNATURE: "signature_rejected",
  NONCE_INVALID_OR_EXPIRED: "expired",
  NONCE_ALREADY_USED: "expired",
  SOLANA_RPC_UNAVAILABLE: "server_unavailable",
  SIGN_IN_NOT_CONFIGURED: "server_unavailable",
};

export function failureFromServer(status: number, body: unknown): SignInFailure {
  const code = body && typeof body === "object" ? String((body as Record<string, unknown>).error ?? "") : "";
  if (ERROR_MAP[code]) return ERROR_MAP[code];
  return status >= 500 ? "server_unavailable" : "bad_response";
}

export function sessionFromServer(raw: unknown, api: string, nowMs: number): SeekerSession | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, any>;
  const token = typeof r.token === "string" && /^[A-Za-z0-9_-]{24,128}$/.test(r.token) ? r.token : null;
  const wallet = typeof r.wallet === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(r.wallet) ? r.wallet : null;
  const trialEndsAt = typeof r.trial?.endsAt === "string" ? r.trial.endsAt : null;
  const sessionExpiresAt = typeof r.sessionExpiresAt === "string" ? r.sessionExpiresAt : null;
  if (!token || !wallet || !trialEndsAt || !sessionExpiresAt) return null;
  if (!(Date.parse(sessionExpiresAt) > nowMs)) return null;
  const skr = typeof r.skr === "string" && /^[a-z0-9-]{1,63}\.skr$/i.test(r.skr) ? r.skr : null;
  const memberNumber = typeof r.trial?.memberNumber === "string" && /^\d{1,12}$/.test(r.trial.memberNumber) ? r.trial.memberNumber : "";
  const signedInAt = typeof r.signedInAt === "string" && Number.isFinite(Date.parse(r.signedInAt)) ? r.signedInAt : "";
  return { kind: "seeker", api, token, wallet, skr, memberNumber, trialEndsAt, sessionExpiresAt, signedInAt };
}

export const FAILURE_TEXT: Record<SignInFailure, string> = {
  cancelled: "Sign-in cancelled.",
  no_wallet: "No Solana wallet answered on this phone. Open Seed Vault Wallet once, then try again.",
  not_a_seeker: "This wallet doesn't hold a Seeker Genesis Token. Sign in with the wallet that came with your Seeker.",
  trial_ended: "Your Seeker free access period has ended.",
  signature_rejected: "The wallet's signature didn't check out. Try again.",
  expired: "That sign-in request expired. Try again.",
  server_unavailable: "Iris couldn't check the Solana network right now. Try again in a minute.",
  offline: "Couldn't reach Iris. Check your connection.",
  bad_response: "Iris sent an unexpected response.",
};

export function shortWallet(w: string): string {
  return w.length > 10 ? `${w.slice(0, 4)}…${w.slice(-4)}` : w;
}

export function daysLeft(endsAt: string, nowMs: number): number {
  return Math.max(0, Math.ceil((Date.parse(endsAt) - nowMs) / 86_400_000));
}
