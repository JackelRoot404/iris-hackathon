import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { parseCsv } from "../src/csv.ts";
import { easternToUtcIso } from "../src/time.ts";
import { TOKENS, parseDexScreener } from "../src/sources/dexscreener.ts";
import { parseTreasuryCsv } from "../src/sources/treasury.ts";
import { parseNyFed } from "../src/sources/nyfed.ts";
import { parseEcbCsv } from "../src/sources/ecb.ts";
import { parseBlsApi, parseBlsIcs } from "../src/sources/bls.ts";
import { parseFomc } from "../src/sources/fomc.ts";
import { parsePolymarket } from "../src/sources/polymarket.ts";
import { parseSecAtom } from "../src/sources/sec.ts";

const fx = (name: string): string => readFileSync(`${import.meta.dirname}/fixtures/${name}`, "utf8");
const FETCHED = "2026-11-23T00:10:00Z";
const NOW = Date.parse(FETCHED);

test("csv parser handles quoted commas and CRLF", () => {
  assert.deepEqual(parseCsv('a,"b, c",d\r\n1,"x ""y""",3\r\n'), [
    ["a", "b, c", "d"],
    ["1", 'x "y"', "3"],
  ]);
});

test("US-Eastern wall time converts with daylight saving", () => {
  assert.equal(easternToUtcIso(2026, 12, 10, 8, 30), "2026-12-10T13:30:00Z"); // EST
  assert.equal(easternToUtcIso(2026, 7, 15, 8, 30), "2026-07-15T12:30:00Z"); // EDT
  assert.equal(easternToUtcIso(2026, 3, 8, 3, 0), "2026-03-08T07:00:00Z"); // DST begins 2nd Sunday of March
  assert.equal(easternToUtcIso(2026, 11, 1, 3, 0), "2026-11-01T08:00:00Z"); // DST ends 1st Sunday of November
});

test("dexscreener: one instrument per tracked mint, deepest pool wins, no zeros invented", () => {
  const out = parseDexScreener(JSON.parse(fx("dexscreener.json")), TOKENS, FETCHED);
  const sol = out.find((i) => i.id === "crypto:SOL");
  assert.ok(sol, "SOL present");
  assert.equal(sol.group, "crypto");
  assert.equal(sol.cadence, "realtime");
  assert.equal(sol.unit, "usd");
  assert.equal(sol.source, "dexscreener");
  assert.equal(sol.observedAt, FETCHED);
  assert.ok(sol.value > 0);
  assert.ok(sol.market && sol.market.liquidityUsd !== null && sol.market.liquidityUsd >= 50_000);
  assert.match(sol.sourceUrl, /^https:\/\/dexscreener\.com\/solana\//);
  assert.ok(out.length >= 10, `expected most tracked tokens, got ${out.length}`);
  for (const i of out) {
    assert.ok(Number.isFinite(i.value) && i.value > 0, `${i.id} has a real price`);
    for (const v of [i.change.h1, i.change.h24]) assert.ok(v === null || Number.isFinite(v));
  }
  assert.equal(new Set(out.map((i) => i.id)).size, out.length);
});

test("dexscreener: thin, zero or garbage pools are dropped, not shown as zero", () => {
  const mint = TOKENS[0].mint;
  const pair = (priceUsd: unknown, liq: number) => ({
    chainId: "solana",
    baseToken: { address: mint, symbol: "SOL" },
    priceUsd,
    liquidity: { usd: liq },
    priceChange: { h1: 1 },
    url: "https://dexscreener.com/solana/x",
    txns: {},
    volume: {},
  });
  assert.equal(parseDexScreener([pair("0", 1e7)], TOKENS.slice(0, 1), FETCHED).length, 0);
  assert.equal(parseDexScreener([pair("abc", 1e7)], TOKENS.slice(0, 1), FETCHED).length, 0);
  assert.equal(parseDexScreener([pair("150", 1_000)], TOKENS.slice(0, 1), FETCHED).length, 0);
  assert.equal(parseDexScreener({ not: "an array" }, TOKENS, FETCHED).length, 0);
});

test("treasury: latest curve points with change vs prior day in bp, plus a labelled derived spread", () => {
  const out = parseTreasuryCsv(fx("treasury.csv"), FETCHED);
  const ten = out.find((i) => i.id === "rates:UST10Y")!;
  assert.equal(ten.value, 4.92);
  assert.equal(ten.asOf, "2026-11-20");
  assert.equal(ten.cadence, "daily");
  assert.equal(ten.changeKind, "bp");
  assert.equal(ten.change.prior, -12); // 4.92 vs 5.04
  const spread = out.find((i) => i.id === "rates:US10Y2Y")!;
  assert.equal(spread.derived, true);
  assert.equal(spread.value, 0.29); // 4.92 - 4.63
  assert.deepEqual(out.map((i) => i.id).sort(), ["rates:US10Y2Y", "rates:UST10Y", "rates:UST2Y", "rates:UST30Y", "rates:UST3M"]);
});

test("NY Fed: EFFR/SOFR with the required attribution", () => {
  const effr = parseNyFed(JSON.parse(fx("nyfed_effr.json")), "EFFR", FETCHED)!;
  assert.equal(effr.id, "rates:EFFR");
  assert.equal(effr.value, 3.88);
  assert.equal(effr.asOf, "2026-11-19");
  assert.equal(effr.change.prior, 0);
  const sofr = parseNyFed(JSON.parse(fx("nyfed_sofr.json")), "SOFR", FETCHED)!;
  assert.equal(sofr.value, 3.91);
  assert.equal(sofr.change.prior, 1);
  assert.equal(parseNyFed({ refRates: [] }, "SOFR", FETCHED), null);
});

test("ECB: euro reference rates as published (no invented cross rates)", () => {
  const out = parseEcbCsv(fx("ecb.csv"), FETCHED);
  const usd = out.find((i) => i.id === "fx:EURUSD")!;
  assert.ok(usd.value > 0.5 && usd.value < 2);
  assert.equal(usd.asOf, "2026-11-20");
  assert.equal(usd.symbol, "EUR/USD");
  assert.ok(out.every((i) => i.symbol.startsWith("EUR/")));
  assert.equal(out.length, 6);
});

test("BLS: CPI m/m, unemployment and payroll change; missing 2025 months stay missing", () => {
  const out = parseBlsApi(JSON.parse(fx("bls_api.json")), FETCHED);
  const mom = out.find((i) => i.id === "macro:CPI_MOM")!;
  assert.equal(mom.asOf, "2026-10");
  assert.equal(mom.value, 0.17); // 337.511 / 336.940 - 1
  assert.equal(out.find((i) => i.id === "macro:CPI_YOY"), undefined, "Oct 2025 was never published, so no y/y");
  assert.match(mom.note ?? "", /2025/);
  const u = out.find((i) => i.id === "macro:UNRATE")!;
  assert.equal(u.value, 4.1);
  const nfp = out.find((i) => i.id === "macro:NFP")!;
  assert.equal(nfp.unit, "thousands");
  assert.ok(Number.isFinite(nfp.value));
  assert.match(nfp.note ?? "", /preliminary/i);
});

test("BLS calendar: upcoming market-moving releases in UTC", () => {
  const out = parseBlsIcs(fx("bls.ics"), NOW);
  const cpi = out.find((e) => e.title === "CPI")!;
  assert.equal(cpi.at, "2026-12-10T13:30:00Z");
  assert.ok(out.find((e) => e.title === "Jobs report"));
  assert.ok(out.every((e) => Date.parse(e.at) > NOW));
  assert.ok(out.every((e, idx) => idx === 0 || out[idx - 1].at <= e.at), "sorted");
});

test("FOMC: next decisions at 2 pm ET on the final meeting day", () => {
  const out = parseFomc(fx("fomc.html"), NOW);
  assert.equal(out[0].at, "2026-12-09T19:00:00Z");
  assert.match(out[0].title, /FOMC/);
  assert.match(out[0].note ?? "", /projections/i);
  assert.equal(out[1].at, "2027-01-27T19:00:00Z");
  assert.ok(out.every((e) => Date.parse(e.at) > NOW));
});

test("Polymarket: live, undecided yes/no markets as probabilities", () => {
  const out = parsePolymarket(
    [JSON.parse(fx("polymarket_fed.json")), JSON.parse(fx("polymarket_crypto.json"))],
    FETCHED,
  );
  assert.ok(out.length > 0 && out.length <= 8);
  for (const i of out) {
    assert.equal(i.unit, "probability");
    assert.ok(i.value >= 0.03 && i.value <= 0.97, `${i.name} undecided`);
    assert.match(i.sourceUrl, /^https:\/\/polymarket\.com\/event\//);
  }
  assert.equal(new Set(out.map((i) => i.id)).size, out.length);
});

test("SEC: recent 8-Ks with acceptance time and items", () => {
  const out = parseSecAtom(fx("sec_coin.atom"), "COIN");
  assert.ok(out.length >= 1);
  const f = out[0];
  assert.equal(f.ticker, "COIN");
  assert.equal(f.form, "8-K");
  assert.equal(f.filedAt, "2026-10-29T20:09:03Z");
  assert.match(f.items, /2\.02/);
  assert.match(f.url, /^https:\/\/www\.sec\.gov\/Archives\//);
});

test("BLS: a throttled REQUEST_NOT_PROCESSED reply yields nothing, not zeros", () => {
  const throttled = { status: "REQUEST_NOT_PROCESSED", message: ["daily threshold"], Results: { series: [] } };
  assert.deepEqual(parseBlsApi(throttled, FETCHED), []);
});
