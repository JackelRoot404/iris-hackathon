# Iris — position before the event

**Name:** Iris — position before the event

**One line:** A read-only Solana Seeker companion that shows what a price move does to your perps
position, what's scheduled next, and where every number came from.

**Problem.** Perps traders on Solana juggle a venue app, a price chart and a macro calendar, and
find out what a sharp move costs them only after it happens. CoinGecko's daily data shows SOL down
16.4% between the Dec 4 and Dec 5 UTC midnights. Iris is built for the minute before a move like that.

**What it does.**
- **Position:** pick a price move and see the exact change on your position.
- **Context:** apply a past daily SOL move (synthetic in the demo) and see the next scheduled macro
  event.
- **Sources:** every number shows its source and observation time, and anything unknown stays
  unknown.
- **Wallet-first:** a fresh install asks for the Seeker wallet; **Explore synthetic demo** opens the
  labelled demo with no wallet, funds, network or real account.

No trades, no private keys, no forecasts and no language model. Every figure is a deterministic
calculation.

**Solana.** Built for the Seeker: Sign in with Solana plus a Seeker Genesis Token check, and
opt-in reads of your own wallet. New in 0.6.8: after a separate opt-in, Iris recognises which
Solana protocols the signed-in wallet has invoked (Raydium CPMM, AMM v4 and CLMM; Jupiter v6) from
successful, wallet-signed transactions. That is past activity only: not a trade, position, approval
or partnership, and it has been exercised with synthetic sessions and wallets on an emulator. The
position reader targets Phoenix; read-only API and data-display permission for Canadian users is
unresolved, we asked Phoenix and are awaiting a reply, and the reader stays off until then.

**CoinGecko.** Iris's backend turns CoinGecko's SOL daily market chart into completed daily moves
and serves them to the app, with attribution. Judges can see it work from the repo with one
command, `npm run history:live`: one public request, no key. The walkthrough's history rows are
synthetic and labelled so; the command shows the real data path.

**What's real vs demo.** The arithmetic, the CoinGecko pipeline and wallet-activity recognition are
built and tested; recognition has been exercised with synthetic sessions and wallets on an
emulator. The walkthrough was recorded on 0.6.8 on a physical Seeker from the synthetic demo (0.6.9 UI unchanged), and its
position, history and calendar are labelled synthetic. Live Phoenix positions, a real-wallet
sign-in and scan, and a hosted backend are not part of this entry.

**Built during the event.** The perps position workflow, exact price-move scenarios, the CoinGecko
history input, wallet-activity recognition and the Position / Context / Sources design, on top of an
existing Seeker app. Diff and commits: HACKATHON_NEW_WORK.md.

**Build:** 0.6.9, build 15. 298 desk and 315 mobile tests pass with clean typechecks at `74609fd`,
locally and on GitHub Actions (PR #97 merged 00:43:29Z).

**Links:** Video https://gofile.io/d/XTlNKIn4 · Screenshots https://gofile.io/d/KWzuZaGX ·
APK https://github.com/JackelRoot404/iris-hackathon/releases/download/prototype-0.6.9/iris-seeker-desk-0.6.9-demo.apk (SHA-256 `81b79d383156593cfa9bd36361f51144f5e99c39e8bcbaea744a6d79f0259219`)

Data provided by CoinGecko — https://www.coingecko.com/en/api
