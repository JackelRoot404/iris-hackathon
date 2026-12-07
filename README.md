# Iris — know your position before the next market move

Iris is a read-only companion for Solana perps traders on the **Solana Seeker** phone. Pick a price
move and see exactly what it does to your position, see the next scheduled macro event, and see
where every number came from. It never places a trade, never holds a private key and never
forecasts. Every figure is a deterministic calculation from a labelled source, and anything missing
is shown as missing.

> **Hackathon prototype, version 0.6.9.** The walkthrough uses a labelled synthetic position,
> history and calendar. Read [what is real and what is demo](docs/LIMITATIONS.md) before judging.

## The 30-second flow

| Tab | You do | You see |
|---|---|---|
| **Position** | Pick a price move, e.g. −5% | The exact change on the position (demo: 10 SOL long at a $150 mark → −$75) |
| **Context** | Apply a past daily SOL move | The scenario from that move, plus the next scheduled macro event |
| **Sources** | Open any number | Its source, when it was observed, and what is unknown |

## Run it

Node 22 or newer. Install `iris-desk` **first**: the mobile app's contract tests import its source.

```sh
cd iris-desk
npm ci
npm test
npm run typecheck
npm run history:live      # one live, keyless CoinGecko read through Iris's history pipeline

cd ../iris-mobile
npm ci
npm test
npm run typecheck
```

`npm run history:live` makes exactly one public request to CoinGecko and prints the completed daily
SOL moves the app can use as scenarios, with attribution and a receipt line. It retries nothing,
stores nothing and needs no key.

Android build steps are in [iris-mobile/README.md](iris-mobile/README.md).

## What is in this repository

- [`iris-desk/`](iris-desk/README.md): the backend, a Cloudflare Worker in TypeScript. It serves the
  market board, Seeker sign-in, opt-in holdings and wallet review, wallet-activity recognition and
  CoinGecko SOL history.
- [`iris-mobile/`](iris-mobile/README.md): the Android app for the Solana Seeker, built with Expo and
  React Native.
- [`docs/`](docs/JUDGE_GUIDE.md): the judge guide, submission text, new-work disclosure, demo script
  and limitations.
- `sketches/002-professional/iris-cut-proposal.svg`: logo source checked by a regression test.

This is the public hackathon export; the wider private working history is not included. Exactly what was included, excluded and
changed is recorded in [SOURCE_EXPORT_SCOPE.md](SOURCE_EXPORT_SCOPE.md).

## For judges

Start with the [judge guide](docs/JUDGE_GUIDE.md). What was built during the event is listed in the
[new-work disclosure](docs/HACKATHON_NEW_WORK.md).

## Data and attribution

Data provided by CoinGecko — https://www.coingecko.com/en/api

Third-party software and data terms are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Licence

The code in this repository is MIT licensed: anyone may use, copy, modify and redistribute it, including commercially, if the copyright notice and permission notice are kept. See [LICENSE](LICENSE). The Iris name and logo are not licensed by MIT; copyright in them stays with the project.
