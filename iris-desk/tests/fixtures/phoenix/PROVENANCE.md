# Phoenix SDK test fixture — provenance

`trader_state_snapshot.json` is a byte-for-byte copy of a test fixture from the
public Phoenix SDK repository. It is third-party material under the MIT licence
reproduced in `LICENSE` (Copyright (c) 2026 Ellipsis Labs).

| Field | Value |
|---|---|
| Repository | https://github.com/Ellipsis-Labs/rise-public |
| Commit | `930d60041906c64eb388d74dfdccb1fe70138db6` |
| Source path | `rust/sdk/tests/fixtures/rest/trader_state_snapshot.json` |
| sha256 | `81586d83efe48b418a46baf4c1d1dbca381d8d9cf5b6a14a815119833be8159e` |
| Bytes | 4892 |
| Licence path | `LICENSE` at the same commit |
| Licence sha256 | `34787e5f94d99aae36da3d769a4d55f69b7610be8ffd22f51394151bf6761864` |

What it is: the SDK's own REST serialization example. Margin values use the
SDK `Decimal`/TokenAmount object `{value, decimals, ui}` and empty
`positions`/`orders`/`splines`/`triggers` arrays are omitted, as the pinned
Rust serializer does (`skip_serializing_if = "Vec::is_empty"`).

What it is not: a live Phoenix response, a capture of any account, or evidence
that perp-api.phoenix.trade serves this wire shape today. Its `authority` is the
placeholder `"AUTHORITY"`; tests substitute a synthetic base58 wallet in memory
and never modify this file. The fixture is expected to parse and still classify
as not supported (it omits always-serialized `escrowRequests` and carries a
per-market margin entry with no position row).

`tests/perps-phoenix.test.ts` checks the sha256 above before using the file.
