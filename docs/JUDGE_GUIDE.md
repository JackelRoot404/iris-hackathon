# Iris — know your position before the next market move

Solana perps traders keep their position in one app, the SOL price in another and the macro
calendar somewhere else, and usually learn what a 5% move does to them after it happens. Iris puts
that on one Solana Seeker screen: pick a price move, see exactly what it does to your position, see
what's scheduled next, and see where every number came from.

Iris never places a trade, never holds a private key and never forecasts. Every number is a
deterministic calculation from a labelled source, and anything missing is shown as missing.

## Try it in three minutes

1. **Watch the walkthrough:** https://gofile.io/d/XTlNKIn4 (2m25s, captioned, recorded from the
   actual app on a physical Seeker on 0.6.8; the 0.6.9 UI is unchanged).
2. **Install the APK:** https://github.com/JackelRoot404/iris-hackathon/releases/download/prototype-0.6.9/iris-seeker-desk-0.6.9-demo.apk (version 0.6.9, build 15; SHA-256
   `81b79d383156593cfa9bd36361f51144f5e99c39e8bcbaea744a6d79f0259219`). It opens wallet-first. Tap
   **Explore synthetic demo** for the labelled demo — no wallet, funds, network or real account is
   used.
3. **Follow the three tabs:**

| Tab | What to do | What you should see |
|---|---|---|
| **Position** | Pick −5%, then +3%, on the demo 10 SOL long (mark $150, entry $145) | −5% → $142.5, −$75 · +3% → $154.5, +$45 |
| **Context** | Apply a past daily SOL move, e.g. −2.5974% | $146.1039, −$38.961, plus the next scheduled macro event |
| **Sources** | Open any number | Where it came from, when it was observed, and what is unknown |

Screenshots: https://gofile.io/d/KWzuZaGX

The changes are measured from the chosen mark. They are not total profit and loss, equity, a
forecast or a liquidation warning, and they leave out fees, funding and slippage.

On a fresh install, Iris opens wallet-first. Tap **Explore synthetic demo** to open the labelled
demo; this walkthrough does so. The demo needs no wallet, funds, network or real account.

## What is real and what is demo

**Real and verifiable from the repo today**
- The position, scenario and history arithmetic: exact, deterministic and covered by tests.
- Live CoinGecko SOL history through Iris's own pipeline: run `npm run history:live` in
  `iris-desk` (one public request, no key). It prints the completed daily moves the app can use,
  with attribution.
- Wallet-activity recognition, new in 0.6.8: after Seeker sign-in and a separate opt-in, Iris reads
  only the signed-in wallet's recent successful transactions and names the protocols it invoked
  (Raydium CPMM, AMM v4 and CLMM; Jupiter v6). This code has been exercised with synthetic sessions
  and wallets on an Android emulator.
- Seeker sign-in (Sign in with Solana + Seeker Genesis Token) and opt-in holdings: existing features
  from before the hackathon.

**Demo, and labelled as demo in the app**
- The walkthrough was recorded on a physical Seeker, from the app's synthetic demo.
- The position in the walkthrough is synthetic and shaped like a Phoenix perps account.
- The history rows and the event calendar in the walkthrough are synthetic too, and labelled so.
  Real CoinGecko history is what `npm run history:live` shows.

**Not built or not verified yet**
- Live Phoenix positions. Phoenix is the chosen venue. Read-only API and data-display permission for
  Canadian users is unresolved; we asked Phoenix and are awaiting a reply. Until then the Phoenix
  reader stays switched off.
- 0.6.9 is installed and its synthetic demo was recorded on a physical Seeker. A real Seeker sign-in
  and wallet scan, and a hosted backend, remain unverified.
- Recognising a protocol shows past activity only: not a trade, an open position, an approval or a
  partnership.

## Run the source

Node 22 or newer. Install `iris-desk` first: the mobile tests import its source.

```sh
cd iris-desk && npm ci && npm test && npm run typecheck
npm run history:live        # one live CoinGecko read, no key
cd ../iris-mobile && npm ci && npm test && npm run typecheck
```

At the entry commit `74609fd` both suites pass with clean typechecks: desk 298/298 and mobile
315/315, locally and on GitHub Actions (Quality workflow). Android build steps are in
`iris-mobile/README.md`.

## What was built during the hackathon

Iris started from an existing Seeker app (market board, calendar, alerts, Seeker sign-in, holdings).
During the event we added the perps position workflow, exact price-move scenarios, the CoinGecko
history input, wallet-activity recognition, and the Position / Context / Sources design. The full
list, with the exact before/after commits, is in [HACKATHON_NEW_WORK.md](HACKATHON_NEW_WORK.md).

Data provided by CoinGecko — https://www.coingecko.com/en/api
