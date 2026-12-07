// Shared test doubles for the holdings review tests. Not a test file itself
// (the runner only picks up *.test.ts).

import { webcrypto } from "node:crypto";

import { createSignInMessage } from "@solana/wallet-standard-util";
import { getBase58Decoder } from "@solana/kit";

import { sha256Hex } from "../src/auth.ts";
import type { SeekerStore, Session, SiwsPayload } from "../src/seeker.ts";

/** A real ed25519 wallet that signs SIWS payloads the way a phone wallet does. */
export async function wallet() {
  const kp = (await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as unknown as CryptoKeyPair;
  const address = getBase58Decoder().decode(new Uint8Array(await webcrypto.subtle.exportKey("raw", kp.publicKey)));
  return {
    address,
    async sign(issued: SiwsPayload) {
      const signedMessage = createSignInMessage({ ...issued, address });
      const signature = new Uint8Array(await webcrypto.subtle.sign("Ed25519", kp.privateKey, signedMessage as Uint8Array<ArrayBuffer>));
      return { address, nonce: issued.nonce, signature: [...signature], signedMessage: [...signedMessage] };
    },
  };
}

export const NOW = Date.parse("2026-11-23T22:00:00Z");
export const SGT = "5mXbkqKz883aufhAsx3p5Z1NcvD2ppZbdTTznM6oUKLj";
export const SGT_B = "7nYcRrLz994bvgiBtx4q6A2PdwE3qqAceUUaoN7pVLMk";
export const HOLDER = "Ho1derWa11etAddress1111111111111111111111111";
export const ORIGIN = "https://iris-desk-staging.twigzzz28.workers.dev";

export type Op = "get" | "put" | "putIfAbsent" | "putIfEquals" | "deleteIfEquals" | "increment" | "list" | "delete";
export type MemStore = SeekerStore & { m: Map<string, string>; hook?: (op: Op, key: string) => void };

/** In-memory store with the Durable Object's atomicity: each method body runs
 *  without interleaving. `hook` runs at the start of every call, so a test can
 *  land another request between two of the caller's store calls. */
export function mem(): MemStore {
  const m = new Map<string, string>();
  const s = {
    m,
    hook: undefined as MemStore["hook"],
    get: async (k: string) => {
      s.hook?.("get", k);
      return m.get(k) ?? null;
    },
    put: async (k: string, v: string) => {
      s.hook?.("put", k);
      m.set(k, v);
    },
    putIfAbsent: async (k: string, v: string) => {
      s.hook?.("putIfAbsent", k);
      if (!m.has(k)) m.set(k, v);
      return m.get(k)!;
    },
    putIfEquals: async (guard: string, expected: string, k: string, v: string) => {
      s.hook?.("putIfEquals", k);
      if (m.get(guard) !== expected) return false;
      m.set(k, v);
      return true;
    },
    deleteIfEquals: async (guard: string, expected: string, keys: string[]) => {
      s.hook?.("deleteIfEquals", keys[0] ?? guard);
      if (m.get(guard) !== expected) return false;
      for (const k of keys) m.delete(k);
      return true;
    },
    increment: async (k: string) => {
      s.hook?.("increment", k);
      const n = Number(m.get(k) ?? "0") + 1;
      m.set(k, String(n));
      return n;
    },
    list: async (prefix: string, limit: number) => {
      s.hook?.("list", prefix);
      return [...m.keys()].filter((k) => k.startsWith(prefix)).sort().slice(0, limit).map((k) => ({ key: k, value: m.get(k)! }));
    },
    delete: async (keys: string[]) => {
      s.hook?.("delete", keys[0] ?? "");
      for (const k of keys) m.delete(k);
    },
  };
  return s as unknown as MemStore;
}

export interface Prepared {
  token: string;
  id: string;
  /** The session as a request sees it: the stored row plus its id. */
  s: Session & { id: string };
  row: Session;
  auth: { authorization: string };
}

export async function prepareSession(wallet = HOLDER, mint = SGT, tag = "a"): Promise<Prepared> {
  const token = `tok_${tag}_${wallet.slice(0, 6)}_${mint.slice(0, 6)}_abcdefghijklmnopqrstuvwxyz`;
  const id = await sha256Hex(token);
  const row: Session = { wallet, mint, expiresAt: new Date(NOW + 86_400_000 * 20).toISOString(), trialEndsAt: new Date(NOW + 86_400_000 * 20).toISOString() };
  return { token, id, row, s: { ...row, id }, auth: { authorization: `Bearer ${token}` } };
}

/** What a sign-in leaves behind, applied synchronously (safe inside a hook):
 *  the device's previous session retired, this one current. It also removes
 *  the per-token consent row the pre-review sign-in used to clear. */
export function landSignIn(store: MemStore, p: Prepared) {
  const prev = store.m.get(`current:${p.row.mint}`);
  if (prev) store.m.delete(`session:${prev}`);
  store.m.delete(`consent:holdings:${p.row.mint}`);
  store.m.set(`current:${p.row.mint}`, p.id);
  store.m.set(`session:${p.id}`, JSON.stringify(p.row));
}

export async function seedSession(store: MemStore, wallet = HOLDER, mint = SGT, tag = "a"): Promise<Prepared> {
  const p = await prepareSession(wallet, mint, tag);
  landSignIn(store, p);
  return p;
}

// ---------------------------------------------------------------- mint bytes

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** A deterministic non-zero 32-byte key (only zero / non-zero ever matters). */
const key = (seed: number) => Array.from({ length: 32 }, (_, i) => ((seed * 31 + i * 7) % 255) + 1);
const zero32 = () => new Array<number>(32).fill(0);
const u16 = (n: number) => [n & 0xff, (n >> 8) & 0xff];
const u32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];
const u64 = (n: number) => [...u32(n % 2 ** 32), ...u32(Math.floor(n / 2 ** 32))];

export interface MintSpec {
  program?: "spl-token" | "spl-token-2022";
  mintAuthority?: boolean;
  freezeAuthority?: boolean;
  decimals?: number;
  /** Token-2022 TLVs as [extension type, value bytes]. */
  tlv?: [number, number[]][];
}

/** Token-2022 extension TLVs, laid out as the token program stores them. */
export const ext = {
  transferFee: (olderBps: number, newerBps: number): [number, number[]] => [1, [...key(1), ...key(2), ...u64(0), ...u64(1), ...u64(0), ...u16(olderBps), ...u64(2), ...u64(10 ** 12), ...u16(newerBps)]],
  nonTransferable: (): [number, number[]] => [9, []],
  interestBearing: (): [number, number[]] => [10, new Array<number>(52).fill(1)],
  permanentDelegate: (set = true): [number, number[]] => [12, set ? key(3) : zero32()],
  transferHook: (program: boolean): [number, number[]] => [14, [...key(4), ...(program ? key(5) : zero32())]],
  scaledUi: (): [number, number[]] => [25, new Array<number>(56).fill(1)],
  pausable: (paused: boolean): [number, number[]] => [26, [...key(6), paused ? 1 : 0]],
  metadata: (name: string, symbol: string): [number, number[]] => {
    const n = [...new TextEncoder().encode(name)];
    const sy = [...new TextEncoder().encode(symbol)];
    const value = [...key(7), ...key(8), ...u32(n.length)];
    pushAll(value, n);
    value.push(...u32(sy.length));
    pushAll(value, sy);
    value.push(...u32(0), ...u32(0));
    return [19, value];
  },
};

/** `out.push(...big)` blows the argument limit on a metadata name measured in
 *  megabytes, which is exactly the input the review uses. */
const pushAll = (out: number[], xs: ArrayLike<number>) => {
  for (let i = 0; i < xs.length; i += 1) out.push(xs[i]);
  return out;
};

export function mintBytes(spec: MintSpec): Uint8Array {
  const out: number[] = [];
  out.push(...u32(spec.mintAuthority ? 1 : 0), ...(spec.mintAuthority ? key(9) : zero32()));
  out.push(...u64(1_000_000_000), spec.decimals ?? 6, 1);
  out.push(...u32(spec.freezeAuthority ? 1 : 0), ...(spec.freezeAuthority ? key(10) : zero32()));
  if (spec.tlv && spec.tlv.length) {
    while (out.length < 165) out.push(0);
    out.push(1); // AccountType::Mint
    for (const [t, v] of spec.tlv) {
      out.push(...u16(t), ...u16(v.length));
      pushAll(out, v);
    }
  }
  return Uint8Array.from(out);
}

export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

/** One `getMultipleAccounts` base64 entry, cut the way the RPC's dataSlice cuts it. */
export function mintAccount(spec: MintSpec, slice?: { offset: number; length: number }) {
  const bytes = mintBytes(spec);
  const cut = slice ? bytes.slice(slice.offset, slice.offset + slice.length) : bytes;
  const program = spec.program ?? (spec.tlv ? "spl-token-2022" : "spl-token");
  return {
    data: [Buffer.from(cut).toString("base64"), "base64"],
    executable: false,
    lamports: 1461600,
    owner: program === "spl-token" ? TOKEN_PROGRAM : TOKEN_2022_PROGRAM,
    space: bytes.length,
  };
}

/** A valid, unique base58 mint from a base58 prefix and an index. */
export const fakeMint = (prefix: string, i: number) => `${prefix}${B58[Math.floor(i / 58) % 58]}${B58[i % 58]}`.padEnd(44, "1");

/** A jsonParsed token account row, as `getTokenAccountsByOwner` returns it. */
export function tokenAccount(owner: string, mint: string, amount: string, decimals: number, ui?: string | null, program: "spl-token" | "spl-token-2022" = "spl-token") {
  const tokenAmount: Record<string, unknown> = { amount, decimals, uiAmount: null };
  if (ui !== null) tokenAmount.uiAmountString = ui ?? amount;
  return {
    pubkey: "Acct111111111111111111111111111111111111111",
    account: {
      data: { program, parsed: { type: "account", info: { isNative: false, mint, owner, state: "initialized", tokenAmount } }, space: 165 },
      executable: false,
      lamports: 2039280,
      owner: program === "spl-token" ? TOKEN_PROGRAM : TOKEN_2022_PROGRAM,
      space: 165,
    },
  };
}
