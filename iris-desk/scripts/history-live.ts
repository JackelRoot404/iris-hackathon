// Judge command: one live CoinGecko read through Iris's own history pipeline.
//   npm run history:live           human-readable rows + receipt
//   npm run history:live -- --json the exact report the app would receive

import { runHistoryLive } from "../src/history-live.ts";

const json = process.argv.includes("--json");
const run = await runHistoryLive();
if (json) {
  console.log(JSON.stringify({ receipt: run.receipt, report: run.report ?? null }, null, 2));
} else {
  for (const line of run.lines) console.log(line);
  const r = run.receipt;
  console.log(`\n  Receipt: ${r.request} · HTTP ${r.httpStatus ?? "none"} · ${r.outboundCalls} call · ${r.outcome} · ${r.observedAt}`);
}
process.exitCode = run.exitCode;
