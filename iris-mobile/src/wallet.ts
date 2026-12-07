// Mobile Wallet Adapter bridge. The only wallet request Iris ever makes is
// Sign-in-with-Solana: authorize + sign_in_payload. No transaction is built,
// requested or signed anywhere in this app.

import { transact, SolanaMobileWalletAdapterError, SolanaMobileWalletAdapterProtocolError } from "@solana-mobile/mobile-wallet-adapter-protocol";

import { STAGING_API } from "./core/connect";
import {
  checkIssuedPayload,
  failureFromServer,
  sessionFromServer,
  signInBody,
  type SeekerSession,
  type SignInFailure,
  type WalletSignInResult,
} from "./core/seeker";

const IDENTITY = { name: "Iris", uri: "https://irisdata.tech", icon: "favicon.ico" };

export type SignInOutcome = { ok: true; session: SeekerSession } | { ok: false; reason: SignInFailure };

async function postJson(path: string, body?: unknown): Promise<{ status: number; json: unknown } | null> {
  try {
    const res = await fetch(`${STAGING_API}${path}`, {
      method: "POST",
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    return { status: res.status, json };
  } catch {
    return null;
  }
}

function walletFailure(e: unknown): SignInFailure {
  if (e instanceof SolanaMobileWalletAdapterError) {
    return e.code === "ERROR_WALLET_NOT_FOUND" ? "no_wallet" : "cancelled";
  }
  if (e instanceof SolanaMobileWalletAdapterProtocolError) {
    // -1 = user declined, -3 = not signed; both are the user's choice
    return "cancelled";
  }
  return "cancelled";
}

export async function signInWithSeeker(): Promise<SignInOutcome> {
  const n = await postJson("/v1/auth/nonce");
  if (!n) return { ok: false, reason: "offline" };
  if (n.status !== 200) return { ok: false, reason: failureFromServer(n.status, n.json) };
  const issued = checkIssuedPayload(n.json, Date.now());
  if (!issued) return { ok: false, reason: "bad_response" };

  let result: WalletSignInResult | undefined;
  try {
    const auth = await transact(async (wallet) =>
      wallet.authorize({
        chain: "solana:mainnet",
        identity: IDENTITY,
        sign_in_payload: {
          domain: issued.domain,
          uri: issued.uri,
          statement: issued.statement,
          version: issued.version,
          chainId: issued.chainId,
          nonce: issued.nonce,
          issuedAt: issued.issuedAt,
          expirationTime: issued.expirationTime,
        },
      }),
    );
    result = auth.sign_in_result as WalletSignInResult | undefined;
  } catch (e) {
    return { ok: false, reason: walletFailure(e) };
  }
  if (!result) return { ok: false, reason: "no_wallet" };

  const body = signInBody(issued, result);
  if (!body) return { ok: false, reason: "bad_response" };
  const r = await postJson("/v1/auth/seeker", body);
  if (!r) return { ok: false, reason: "offline" };
  if (r.status !== 200) return { ok: false, reason: failureFromServer(r.status, r.json) };
  const session = sessionFromServer(r.json, STAGING_API, Date.now());
  return session ? { ok: true, session } : { ok: false, reason: "bad_response" };
}
