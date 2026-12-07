// Seeker trader-review screens: the Desk card and the full review. Read-only:
// nothing here can move, swap or sign anything.

import { useContext } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { holdLabel, NOTE_TEXT, solLabel, swapCount, verdictCopy, windowLabel, type ReviewReport } from "./core/review";
import { FocusContext } from "./FocusContext";
import { ago } from "./format";
import { colors, type as t } from "./theme";

export type ReviewView =
  | { kind: "idle" }
  | { kind: "loading"; last?: ReviewReport }
  | { kind: "ready"; report: ReviewReport }
  | { kind: "error"; message: string; last?: ReviewReport };

/** The report to show: the fresh one, or the last good one while a read runs or
 *  fails — never a mix of the two. */
export const shownReview = (v: ReviewView): ReviewReport | undefined => (v.kind === "ready" ? v.report : v.kind === "idle" ? undefined : v.last);

const netTone = (v: string) => {
  const n = Number(v);
  return n > 0 ? colors.good : n < 0 ? colors.warn : colors.muted;
};

function Btn({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      style={({ pressed }) => [s.button, disabled && { opacity: 0.45 }, pressed && { opacity: 0.75 }]}
    >
      <Text style={s.buttonText}>{label}</Text>
    </Pressable>
  );
}

function Row({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <View style={s.row}>
      <Text style={[t.caption, { marginTop: 0 }]}>{label}</Text>
      <Text style={[t.body2, tone ? { color: tone } : null]}>{value}</Text>
    </View>
  );
}

/** The Desk card. One review at a time; a read in flight leaves the last one on
 *  screen rather than blanking it. When read-only access is off the card stays
 *  and says so, with the way back, rather than disappearing mid-tap. */
export function ReviewCard({ view, now, onRun, onOpen, consent }: { view: ReviewView; now: number; onRun: () => void; onOpen: () => void; consent: boolean | null }) {
  const r = shownReview(view);
  const busy = view.kind === "loading";
  if (consent === false) {
    return (
      <View style={s.card}>
        <Text style={t.kicker}>TRADER REVIEW</Text>
        <Text style={[t.body2, { marginTop: 8 }]}>Read-only access is off, so there is nothing to review yet.</Text>
        <Text style={[t.caption, { marginTop: 6 }]}>Turn it back on in Account {"\u2192"} Read-only access. Iris only reads when you ask it to, and never stores the result.</Text>
      </View>
    );
  }
  return (
    <View style={s.card}>
      <View style={s.between}>
        <Text style={t.kicker}>TRADER REVIEW</Text>
        <Pressable onPress={onRun} disabled={busy} hitSlop={10} accessibilityRole="button">
          <Text style={[t.caption, { marginTop: 0, color: busy ? colors.muted : colors.accent }]}>{busy ? "Reading\u2026" : r ? "Run again" : "Run review"}</Text>
        </Pressable>
      </View>
      {r ? (
        <>
          <Text style={[t.h3, { marginTop: 8 }]}>{verdictCopy(r).label}</Text>
          <Text style={[t.caption, { marginTop: 4 }]}>{verdictCopy(r).blurb}</Text>
          <Text style={[t.caption, { marginTop: 6 }]}>
            {swapCount(r)} swaps · net {solLabel(r.activity.netSol, true)} · read {ago(r.observedAtMs, now)}
          </Text>
          <View style={[s.buttonRow, { marginTop: 10 }]}>
            <Btn label="Full review" onPress={onOpen} />
          </View>
        </>
      ) : (
        <>
          <Text style={[t.body2, { marginTop: 8 }]}>{"See what kind of trader this wallet is, from its recent swaps \u2014 counted in SOL, nothing moved."}</Text>
          {view.kind === "error" && <Text style={[t.caption, { color: colors.warn, marginTop: 8 }]}>{view.message}</Text>}
          <View style={[s.buttonRow, { marginTop: 10 }]}>
            <Btn label={busy ? "Reading your transactions\u2026" : "Run my review"} onPress={onRun} disabled={busy} />
          </View>
        </>
      )}
      <Text style={[t.caption, { marginTop: 8 }]}>Read-only · amounts in SOL · not advice</Text>
    </View>
  );
}

/** The full review, inside the Desk tab. */
export function ReviewScreen({ report, now, busy, onRun, onBack }: { report: ReviewReport; now: number; busy: boolean; onRun: () => void; onBack: () => void }) {
  const v = verdictCopy(report);
  const a = report.activity;
  const skipped = report.window.failed + report.window.unreadable + report.window.undated;
  const focus = useContext(FocusContext); // presentation only: heading focus target
  return (
    <View>
      <Pressable onPress={onBack} hitSlop={12} accessibilityRole="button">
        <Text style={[t.caption, { marginTop: 0, color: colors.accent }]}>{"\u2039"} Desk</Text>
      </Pressable>
      <Text style={[t.kicker, { marginTop: 14 }]}>TRADER REVIEW</Text>
      <Text style={[t.h2, { marginTop: 8 }]} accessibilityRole="header" ref={focus.ref("review")} onLayout={focus.layout("review")}>{v.label}</Text>
      <Text style={[t.body2, { marginTop: 8 }]}>{v.blurb}</Text>
      <Text style={[t.caption, { marginTop: 6 }]}>
        Read {ago(report.observedAtMs, now)} · {windowLabel(report)}
      </Text>

      <Text style={[t.kicker, s.section]}>THE NUMBERS</Text>
      <View style={s.card}>
        <Row label="Swaps" value={`${swapCount(report)} · ${a.buys} buys · ${a.sells} sells${a.tokenToToken ? ` · ${a.tokenToToken} token-to-token` : ""}`} />
        <Row label="Tokens traded" value={String(a.tokensTraded)} />
        <Row label="Spent" value={solLabel(a.solSpent)} />
        <Row label="Received" value={solLabel(a.solReceived)} />
        <Row label="Net (after fees)" value={solLabel(a.netSol, true)} tone={netTone(a.netSol)} />
        <Row label="Fees (all txs)" value={solLabel(a.feesSol)} />
        <Row label="Round trips" value={`${report.counts.roundTrips} · ${report.counts.winners} up · ${report.counts.losers} down`} />
        {report.counts.medianHoldSecs !== null && <Row label="Typical hold" value={holdLabel(report.counts.medianHoldSecs)} />}
        {skipped > 0 && <Row label="Skipped" value={`${report.window.failed} failed · ${report.window.unreadable} unreadable · ${report.window.undated} undated`} />}
      </View>

      <Text style={[t.kicker, s.section]}>TOP MOVES</Text>
      <View style={s.card}>
        {report.positions.length === 0 ? (
          <Text style={t.body2}>No priced swaps to show yet.</Text>
        ) : (
          report.positions.map((p, i) => (
            <View key={`${p.firstAtMs}-${i}`} style={[s.posRow, i > 0 && s.posRowTop]}>
              <View style={s.between}>
                <Text style={t.body2}>{p.symbol ?? "Unnamed token"}</Text>
                <Text style={[t.body2, { color: p.held ? colors.muted : netTone(p.netSol) }]}>{solLabel(p.netSol, true)}</Text>
              </View>
              <Text style={[t.caption, { marginTop: 2 }]}>
                bought {solLabel(p.spentSol)} · sold {solLabel(p.receivedSol)}
                {p.holdSecs === null
                  ? p.held
                    ? " · no sell in this window"
                    : " · left in a token swap"
                  : ` · held ${holdLabel(p.holdSecs)}${p.held ? " · some still open" : ""}`}
              </Text>
            </View>
          ))
        )}
        {report.counts.positions > report.positions.length && (
          <Text style={[t.caption, { marginTop: 8 }]}>
            Showing the {report.positions.length} largest of {report.counts.positions}.
          </Text>
        )}
        {report.positions.some((p) => p.symbol === null) && (
          <Text style={[t.caption, { marginTop: 8 }]}>Names Iris couldn't verify are left out on purpose.</Text>
        )}
        {!report.namesOk && <Text style={[t.caption, { marginTop: 8 }]}>Token names were unavailable for this read.</Text>}
      </View>

      <Text style={[t.kicker, s.section]}>WHAT THIS ISN'T</Text>
      <View style={s.card}>
        {report.notes.map((n, i) => (
          <View key={n} style={[s.bullet, i > 0 && { marginTop: 6 }]}>
            <Text style={[t.body2, { color: colors.accent, width: 16 }]}>{"\u2022"}</Text>
            <Text style={[t.body2, { flex: 1 }]}>{NOTE_TEXT[n]}</Text>
          </View>
        ))}
      </View>

      <View style={[s.buttonRow, { marginBottom: 4 }]}>
        <Btn label={busy ? "Reading\u2026" : "Run again"} onPress={onRun} disabled={busy} />
      </View>
      <Text style={t.caption}>Trades smaller than {solLabel(a.minTradeSol)} count as rent or fees, not trades.</Text>
    </View>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1, borderRadius: 14, padding: 14, marginBottom: 12 },
  section: { marginTop: 18, marginBottom: 8 },
  between: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: 10 },
  row: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: 12, paddingVertical: 4 },
  buttonRow: { flexDirection: "row", gap: 10 },
  button: { backgroundColor: colors.accentSoft, borderColor: colors.accent, borderWidth: 1, borderRadius: 10, paddingVertical: 9, paddingHorizontal: 14 },
  buttonText: { color: colors.text, fontSize: 14, fontWeight: "700" },
  bullet: { flexDirection: "row", gap: 8 },
  posRow: { paddingVertical: 6 },
  posRowTop: { borderTopColor: colors.border, borderTopWidth: 1 },
});
