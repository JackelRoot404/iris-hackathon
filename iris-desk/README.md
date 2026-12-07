# iris-desk

The Iris backend: a Cloudflare Worker in TypeScript with one SQLite-backed Durable Object
(`DeskStore`). It serves the Seeker app. Every external read is opt-in, bounded and rate-limited, and
a failed source is reported as failed rather than filled in.

## Commands

```sh
npm ci
npm test              # node:test, fixture-backed; no network
npm run typecheck
npm run history:live  # one live, keyless CoinGecko read through the /v1/history pipeline
```

To run the Worker locally, copy `wrangler.example.jsonc` to `wrangler.jsonc` and `.env.example` to
`.dev.vars`, then run `npx wrangler dev --test-scheduled`. The example is deliberately disabled and
is not a tested deployment recipe. With npm 11 or newer, `workerd`'s install script is blocked by
default and has to be allowed before `wrangler dev` will start; the tests do not need it.

## Routes

| Route | Access | What it returns |
|---|---|---|
| `GET /v1/health` | public | Per-source status only, no market data |
| `GET /v1/board` | tester token | Multi-asset market board and deterministic "why did it move" cards |
| `POST /v1/auth/nonce`, `POST /v1/auth/seeker`, `POST /v1/auth/signout` | public | Sign in with Solana plus a Seeker Genesis Token check; the wallet signs a message, never a transaction |
| `GET /v1/me` | tester token or Seeker session | Who is signed in and, for a Seeker session, which consents are active |
| `GET /v1/holdings`, `POST /v1/holdings/consent` | Seeker session + opt-in | The signed-in wallet's balances, priced under a liquidity floor; never stored |
| `GET /v1/review` | Seeker session + opt-in | A bounded review of the wallet's newest 60 transactions, counted in SOL |
| `GET /v1/discovery`, `POST /v1/discovery/consent` | Seeker session + separate opt-in | Protocols the wallet invoked in recent successful transactions; off unless `DISCOVERY_ENABLED=true` |
| `GET /v1/perp`, `POST /v1/perp/consent` | Seeker session + venue opt-in | Phoenix position reader; off unless `PERPS_ENABLED=true`, and no live transport is bound |
| `GET /v1/history` | tester or Seeker session | SOL daily history from CoinGecko, cached as derived rows only |

## Honesty rules

- **Missing stays missing.** A missing number is shown as missing, never as zero.
- **Ages are honest.** An age comes from the value's own observation or publication time.
- **Nothing is generated.** Move cards are fixed rules with the caveat "not proof of cause", and no
  generated text is used.
- **Recognition is not a position.** It is past activity only: not a trade, an open position, an
  approval or a partnership.

## Data sources

The market board reads DEX Screener, Polymarket, US Treasury, NY Fed, ECB, BLS, the FOMC calendar
and SEC filings. History comes from CoinGecko. Their terms were reviewed for private staging display
only; recheck them before any public product. See [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).
