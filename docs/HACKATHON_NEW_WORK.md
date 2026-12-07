# What existed before the event and what was built during it

Iris builds on an existing Seeker app. This page separates that foundation from the work done during
the hackathon. Iris has no language model and no trading capability.

## How to measure it

- **Before the event:** `22c23d0808d19245aa94f66fc713157d6c52697f`
- **Entry commit:** `c7a914551ecdfdeb6fce4e9536489b8821d938cf`

```sh
git diff --stat 22c23d0808d1..c7a914551ecd -- iris-mobile iris-desk
```

In the private repository, that diff is **92 files changed, 12276 insertions(+), 334 deletions(-)**, including 3 binary files. It measures
the change between the two commits, not code written from scratch or cleared rights. The `git diff`
command needs the private repository's history; this export contains only the entry commit's files.

## Already there before the event

The mobile app, the deterministic market board, moves and calendar, foreground alerts with a
notification simulation, Seeker sign-in (Sign in with Solana and the Genesis Token check), opt-in
holdings and the wallet review.

## Built during the event

- **Perps position workflow:** a Phoenix-shaped reader and parser, venue-specific consent, a
  default-off gate, and explicit states for an empty, missing or partial account.
- **Price-move scenarios:** exact arithmetic from a chosen mark. Position profit and loss and
  leverage are shown as unavailable.
- **CoinGecko SOL history:** daily moves you can apply deliberately as a scenario, with attribution,
  plus `npm run history:live` so the data path can be checked from the repository.
- **Wallet-activity recognition (0.6.8):** separate consent, a bounded read of the signed-in wallet's
  successful transactions, a protocol registry with activity-only status, and a finite session
  lifetime.
- **Design:** the Position / Context / Sources layout, accessibility labels and safe-area layout.
- **Quality:** lockfile security fixes and CI for both packages.

## Not proved by this work

Live Phoenix positions, real-wallet recognition on a physical phone, and a hosted 0.6.9 backend. See
[LIMITATIONS.md](LIMITATIONS.md).
