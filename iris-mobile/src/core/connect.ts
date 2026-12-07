// Tester connect links: iris://connect?t=<token>[&api=<https origin>]
//
// Only the allow-listed staging origin is accepted, so a crafted link cannot
// point the app (and its token) at another server.

export const STAGING_API = "https://iris-desk-staging.twigzzz28.workers.dev";
const ALLOWED_APIS = [STAGING_API];

export interface Connection {
  token: string;
  api: string;
  /** Present when access came from a Seeker wallet sign-in rather than a tester code. */
  seeker?: SeekerAccess;
}

export interface SeekerAccess {
  wallet: string;
  skr: string | null;
  memberNumber: string;
  trialEndsAt: string;
  sessionExpiresAt: string;
  /** When this sign-in happened (the desk's own clock). Two sign-ins of one
   *  wallet share a trial end, so this is what tells them apart. Optional so a
   *  connection stored before it existed still loads. */
  signedInAt?: string;
}

export function parseConnectUrl(url: string): Connection | null {
  const m = /^iris:\/\/connect\?(.*)$/.exec(url.trim());
  if (!m) return null;
  const params = new Map<string, string>();
  for (const part of m[1].split("&")) {
    const [k, v = ""] = part.split("=");
    try {
      params.set(decodeURIComponent(k), decodeURIComponent(v));
    } catch {
      return null;
    }
  }
  const token = params.get("t") ?? "";
  if (!/^[A-Za-z0-9_-]{24,128}$/.test(token)) return null;
  const api = params.get("api") ?? STAGING_API;
  if (!ALLOWED_APIS.includes(api)) return null;
  return { token, api };
}
