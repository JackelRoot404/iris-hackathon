// Worker entry: the request/cron handler plus the Durable Object class that
// stores board state (SQLite-backed, available on the Workers Free plan).

import { DurableObject } from "cloudflare:workers";

import handler from "./worker.ts";

export class DeskStore extends DurableObject {
  async get(key: string): Promise<string | null> {
    return (await this.ctx.storage.get<string>(key)) ?? null;
  }
  async put(key: string, value: string): Promise<void> {
    await this.ctx.storage.put(key, value);
  }
  /** Atomic: a Durable Object runs one request at a time, and no await
   *  separates the read from the write inside this method's input gate. */
  async putIfAbsent(key: string, value: string): Promise<string> {
    const existing = await this.ctx.storage.get<string>(key);
    if (existing !== undefined) return existing;
    await this.ctx.storage.put(key, value);
    return value;
  }
  /** Atomic for the same reason as putIfAbsent: one request at a time. */
  async increment(key: string): Promise<number> {
    const n = Number((await this.ctx.storage.get<string>(key)) ?? "0") + 1;
    await this.ctx.storage.put(key, String(n));
    return n;
  }
  /** Compare-and-set. The read and the write are one input gate, so no other
   *  request can slip between "is this still the current session?" and the
   *  write that depends on it. */
  async putIfEquals(guard: string, expected: string, key: string, value: string): Promise<boolean> {
    if ((await this.ctx.storage.get<string>(guard)) !== expected) return false;
    await this.ctx.storage.put(key, value);
    return true;
  }
  /** Compare-and-delete, with the same atomicity as putIfEquals. */
  async deleteIfEquals(guard: string, expected: string, keys: string[]): Promise<boolean> {
    if ((await this.ctx.storage.get<string>(guard)) !== expected) return false;
    await this.ctx.storage.delete(keys);
    return true;
  }
  /** Storage rows are text; listing by prefix keeps housekeeping cheap. */
  async list(prefix: string, limit: number): Promise<{ key: string; value: string }[]> {
    const rows = await this.ctx.storage.list<string>({ prefix, limit });
    return [...rows].map(([key, value]) => ({ key, value }));
  }
  async delete(keys: string[]): Promise<void> {
    await this.ctx.storage.delete(keys);
  }
}

export default handler;
