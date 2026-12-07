// Board fetch from the Iris staging desk. Only the configured staging origin is
// contacted, with the tester's bearer token, over https.

import type { Connection } from "./core/connect";
import { parsePerpsConsentMe, parsePerpsConsentResult } from "./core/perpsPhoenix";

export type FetchResult =
  | { ok: true; raw: string; json: unknown }
  | { ok: false; reason: "unauthorized" | "warming_up" | "offline" | "bad_response" };

export async function fetchBoard(c: Connection, timeoutMs = 12_000): Promise<FetchResult> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${c.api}/v1/board`, {
      headers: { authorization: `Bearer ${c.token}`, accept: "application/json" },
      signal: ctrl.signal,
    });
    if (res.status === 401) return { ok: false, reason: "unauthorized" };
    if (res.status === 503) return { ok: false, reason: "warming_up" };
    if (!res.ok) return { ok: false, reason: "bad_response" };
    const raw = await res.text();
    if (raw.length > 2_000_000) return { ok: false, reason: "bad_response" };
    try {
      return { ok: true, raw, json: JSON.parse(raw) };
    } catch {
      return { ok: false, reason: "bad_response" };
    }
  } catch {
    return { ok: false, reason: "offline" };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------- Seeker holdings
//
// Opt-in and read-only, holdings and trader review alike. Neither request
// names a wallet: the desk reads only the wallet behind this session. The app
// keeps the results in memory only.

async function call(c: Connection, path: string, init: RequestInit, timeoutMs: number): Promise<{ status: number; body: unknown } | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${c.api}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${c.token}`, accept: "application/json", ...((init.headers as Record<string, string>) ?? {}) },
      signal: ctrl.signal,
    });
    const raw = await res.text();
    if (raw.length > 1_000_000) return { status: res.status, body: null };
    try {
      return { status: res.status, body: raw ? JSON.parse(raw) : null };
    } catch {
      return { status: res.status, body: null };
    }
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** null = couldn't reach the desk. */
export async function fetchHoldings(c: Connection): Promise<{ status: number; body: unknown } | null> {
  // The desk's own Solana and price reads take a few seconds.
  return call(c, "/v1/holdings", { method: "GET" }, 25_000);
}

export async function setHoldingsConsent(c: Connection, granted: boolean): Promise<boolean | null> {
  const r = await call(c, "/v1/holdings/consent", { method: "POST", body: JSON.stringify({ granted }), headers: { "content-type": "application/json" } }, 12_000);
  if (!r || r.status !== 200 || !r.body || typeof r.body !== "object") return null;
  const v = (r.body as Record<string, unknown>).holdingsConsent;
  return typeof v === "boolean" ? v : null;
}

/** Server's view of holdings consent for this session; null when unknown. */
export async function fetchHoldingsConsent(c: Connection): Promise<boolean | null> {
  const r = await call(c, "/v1/me", { method: "GET" }, 12_000);
  if (!r || r.status !== 200 || !r.body || typeof r.body !== "object") return null;
  const v = (r.body as Record<string, unknown>).holdingsConsent;
  return typeof v === "boolean" ? v : null;
}

/** The trader review: the desk reads the window's transactions in six batched
 *  RPC calls, so it is given more time than a holdings read. */
export async function fetchReview(c: Connection): Promise<{ status: number; body: unknown } | null> {
  return call(c, "/v1/review", { method: "GET" }, 30_000);
}

/** The app waits this long for one Phoenix read. The desk's aggregate
 *  deadline (iris-desk PHOENIX_SERVICE_DEADLINE_MS, 15 s) is below it; a
 *  contract test pins the relation. */
export const PERPS_TIMEOUT_MS = 20_000;
/** Private perps prototype (Phoenix, schema v2): manual reads, separate
 *  venue-bound consent. The desk reads only this session's wallet. */
export async function fetchPerps(c: Connection): Promise<{ status: number; body: unknown } | null> {
  return call(c, "/v1/perp", { method: "GET" }, PERPS_TIMEOUT_MS);
}
export async function fetchSolHistory(c: Connection): Promise<{ status: number; body: unknown } | null> {
  return call(c, "/v1/history", { method: "GET" }, 20_000);
}
/** The desk's Phoenix consent for this session; null unless the desk names
 *  Phoenix as the venue (a Flash-era boolean never counts). */
export async function fetchPerpsConsent(c: Connection): Promise<boolean | null> {
  const r = await call(c, "/v1/me", { method: "GET" }, 12_000);
  if (!r || r.status !== 200) return null;
  return parsePerpsConsentMe(r.body);
}
/** Grants or withdraws Phoenix read consent. The request names the venue. */
export async function setPerpsConsent(c: Connection, granted: boolean): Promise<boolean | null> {
  const r = await call(c, "/v1/perp/consent", { method: "POST", body: JSON.stringify({ granted, venue: "phoenix" }), headers: { "content-type": "application/json" } }, 12_000);
  if (!r || r.status !== 200) return null;
  return parsePerpsConsentResult(r.body);
}

/** Best effort: ends the session on the desk (and with it holdings and perps consent). */
export async function signOutSeeker(c: Connection): Promise<void> {
  await call(c, "/v1/auth/signout", { method: "POST" }, 8_000);
}

/** Manual session-wallet activity discovery only. No caller-supplied wallet. */
export const fetchDiscovery = (c: Connection) => call(c, '/v1/discovery', {method:'GET'}, 30_000);
export const setDiscoveryConsent = (c: Connection, granted: boolean) => call(c, '/v1/discovery/consent', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({granted,scope:'wallet_activity_v1'})},12_000);
