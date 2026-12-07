// Per-tester bearer tokens. Only SHA-256 hashes are stored (Worker secret
// TESTER_TOKEN_HASHES, comma-separated hex), so a leaked config reveals no
// usable token. Revoke a tester by removing their hash.

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function sameHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function authorize(header: string | null, hashes: string | undefined): Promise<boolean> {
  if (!header || !hashes) return false;
  const m = /^Bearer ([A-Za-z0-9_-]{24,128})$/.exec(header);
  if (!m) return false;
  const h = await sha256Hex(m[1]);
  let ok = false;
  for (const allowed of hashes.split(",").map((s) => s.trim().toLowerCase())) {
    if (/^[0-9a-f]{64}$/.test(allowed) && sameHex(h, allowed)) ok = true;
  }
  return ok;
}
