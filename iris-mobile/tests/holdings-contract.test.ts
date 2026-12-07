import { test } from "node:test";
import assert from "node:assert/strict";

import { HOLDING_FLAGS, parseHoldings } from "../src/core/holdings";
// The desk's real assembler and flag list, so app and desk can't drift apart.
import { assembleHoldings, HOLDING_FLAGS as DESK_FLAGS, KNOWN_TOKENS, WSOL_MINT } from "../../iris-desk/src/holdings.ts";

const NOW = Date.parse("2026-11-23T22:00:00Z");

test("the app and the desk share one flag list", () => {
  assert.deepEqual([...HOLDING_FLAGS].sort(), [...DESK_FLAGS].sort());
});

test("a report built by the desk's own assembler parses in the app without losing a row", () => {
  const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const ODD = "Lure1111111111111111111111111111111111111111";
  const pool = (priceUsd: number, liquidityUsd: number, url: string | null) => ({ priceUsd, liquidityUsd, change24hPct: 1.25, url, symbol: "x", name: "x" });
  const desk = assembleHoldings(
    { lamports: 2_500_000_000n, slot: 400_000_000 },
    {
      analyzed: [
        { mint: USDC, raw: 125_500_000n, decimals: 6, ui: "125.5", frozen: false },
        { mint: ODD, raw: 5n, decimals: 6, ui: "0.000005", frozen: true },
      ],
      notAnalyzed: 2,
      collectibles: 1,
    },
    new Map([[ODD, { mintAuthority: true, freezeAuthority: false, permanentDelegate: false, transferFeeBps: 0, transferHook: false, nonTransferable: false, paused: false, metaSymbol: "CLAIM", metaName: "Claim at evil.example" }]]),
    {
      pools: new Map([
        [WSOL_MINT, pool(140, 17_000_000, "https://dexscreener.com/solana/sol")],
        [USDC, pool(1, 2_000_000, "https://dexscreener.com/solana/usdc")],
      ]),
      checked: new Set([WSOL_MINT, USDC, ODD]),
      complete: true,
      ok: true,
    },
    NOW,
  );
  const wire = JSON.parse(JSON.stringify(desk));
  const app = parseHoldings(wire, NOW)!;
  assert.ok(app, "parsed");
  assert.equal(app.holdings.length, desk.holdings.length);
  assert.equal(app.totalValueUsd, desk.totalValueUsd);
  assert.deepEqual(app.counts, desk.counts);
  for (const h of desk.holdings) assert.deepEqual(app.holdings.find((x) => x.id === h.id), h, h.id);
  const lure = app.holdings.find((h) => h.id === ODD)!;
  assert.deepEqual(lure.flags, ["no_price", "unsafe_name", "mint_authority", "frozen"]);
  assert.equal(lure.name, null);
  assert.equal(KNOWN_TOKENS[USDC].symbol, "USDC");
});
