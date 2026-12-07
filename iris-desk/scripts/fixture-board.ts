// Writes a deterministic board built from the captured real-source fixtures,
// used as the Seeker client's contract fixture.
//   node --import tsx scripts/fixture-board.ts > ../iris-mobile/tests/fixtures/board.json
import { readFileSync } from "node:fs";
import { assembleBoard } from "../src/board.ts";

const fx = (n: string): string => readFileSync(`${import.meta.dirname}/../tests/fixtures/${n}`, "utf8");
const NOW = "2026-11-23T00:10:00Z";
const board = assembleBoard(
  {
    dexscreener: { ok: true, body: fx("dexscreener.json"), at: NOW },
    polymarket: { ok: true, body: JSON.stringify([JSON.parse(fx("polymarket_fed.json")), JSON.parse(fx("polymarket_crypto.json"))]), at: NOW },
    treasury: { ok: true, body: fx("treasury.csv"), at: NOW },
    nyfed: { ok: true, body: JSON.stringify({ EFFR: JSON.parse(fx("nyfed_effr.json")), SOFR: JSON.parse(fx("nyfed_sofr.json")) }), at: NOW },
    ecb: { ok: true, body: fx("ecb.csv"), at: NOW },
    bls: { ok: true, body: fx("bls_api.json"), at: NOW },
    blsCalendar: { ok: true, body: fx("bls.ics"), at: NOW },
    fomc: { ok: true, body: fx("fomc.html"), at: NOW },
    sec: { ok: true, body: JSON.stringify({ COIN: fx("sec_coin.atom"), MSTR: fx("sec_mstr.atom"), HOOD: fx("sec_hood.atom"), CRCL: fx("sec_crcl.atom") }), at: NOW },
  },
  Date.parse(NOW),
  [],
);
process.stdout.write(JSON.stringify(board, null, 1) + "\n");
