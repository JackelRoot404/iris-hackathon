# What is real and what is demo

Iris 0.6.8 is a hackathon prototype. This page lists every limit in one place, in plain language.

## Real and checkable from this repository

- **The arithmetic.** Position changes, price-move scenarios and history moves are exact,
  deterministic and covered by tests.
- **Live CoinGecko history.** `npm run history:live` in `iris-desk` makes one public request and runs
  it through the same code the app's history endpoint uses.
- **Wallet-activity recognition (new in 0.6.8).** After Seeker sign-in and a separate opt-in, Iris
  reads only the signed-in wallet's recent successful transactions and names the protocols it invoked
  (Raydium CPMM, AMM v4 and CLMM; Jupiter v6).

## Demo, and labelled as demo in the app

- The **position** in the walkthrough is synthetic and shaped like a Phoenix perps account.
- The **history rows** and **event calendar** in the walkthrough are synthetic.

## Not built, or not verified

- **Live Phoenix positions.** Phoenix is the chosen venue. Read-only API and data-display permission
  for Canadian users is unresolved; we asked Phoenix and are awaiting a reply. Until then the Phoenix
  reader stays switched off.
- **Real-wallet phone validation.** 0.6.8 is installed and its synthetic demo was recorded on a
  physical Seeker. Wallet-activity recognition has not yet been run with a real Seeker sign-in and
  wallet scan on the phone.
- **A hosted 0.6.8 backend.** None is claimed for this entry.

## What Iris never does

- **Recognition is not a position.** Recognising a protocol shows past activity only. It is not a
  trade, an open position, an approval or a partnership.
- **Scenarios are not forecasts.** A scenario shows the change from the chosen mark. It is not total
  profit and loss, equity, a forecast or a liquidation warning, and it leaves out fees, funding and
  slippage.
- **No trades, keys or model.** Iris places no trades, holds no private keys and uses no language
  model.
