// Seeker holdings screens: the first-connect offer, the holdings list and one
// token's detail. Read-only: nothing here can move, swap or sign anything.

import { useContext, useState } from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import * as Linking from "expo-linking";

import { amountLabel, displayName, flagLabel, usdLabel, type Holding, type HoldingsReport } from "./core/holdings";
import { FocusContext } from "./FocusContext";
import { ago } from "./format";
import { colors, type as t } from "./theme";

const FLOOR = "$50K";

function Btn({ label, onPress, ghost, disabled }: { label: string; onPress: () => void; ghost?: boolean; disabled?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      style={({ pressed }) => [s.button, ghost && s.buttonGhost, disabled && { opacity: 0.45 }, pressed && { opacity: 0.75 }]}
    >
      <Text style={[s.buttonText, ghost && { color: colors.accent }]}>{label}</Text>
    </Pressable>
  );
}

/** Asked once per sign-in, before Iris reads anything. While a request is in
 *  flight the back gesture is ignored: an answer recorded then would disagree
 *  with the request that is already on its way. */
export function HoldingsOffer(props: { visible: boolean; busy: boolean; note: string | null; onAccept: () => void; onDecline: () => void }) {
  const close = () => {
    if (!props.busy) props.onDecline();
  };
  return (
    <Modal visible={props.visible} transparent animationType="fade" onRequestClose={close} statusBarTranslucent>
      <View style={s.scrim}>
        <View style={s.sheet} accessibilityViewIsModal>
          <Text style={t.kicker}>SEEKER EXCLUSIVE</Text>
          <Text style={[t.h2, { marginTop: 8 }]}>See your holdings and trader review?</Text>
          <Text style={[t.body2, { marginTop: 10 }]}>Iris can read the tokens in the wallet you signed in with, and what kind of trader it looks like from its recent trades.</Text>
          <View style={{ marginTop: 12 }}>
            {[
              "Read-only. Iris never asks for a transaction, and nothing can move.",
              "Only the wallet you signed in with. Balances are public on Solana; Iris doesn't store them.",
              "Tokens with no market, or one thinner than " + FLOOR + ", get no price. Scam-style names are hidden.",
              "The trader review counts recent swaps in SOL \u2014 no USD, no advice.",
              "Turn it off any time in Account \u2192 Read-only access. Signing out turns it off too.",
            ].map((line) => (
              <View key={line} style={s.bullet}>
                <Text style={[t.body2, { color: colors.accent, width: 18 }]}>{"\u2022"}</Text>
                <Text style={[t.body2, { flex: 1 }]}>{line}</Text>
              </View>
            ))}
          </View>
          <View style={s.buttonRow}>
            <Btn label={props.busy ? "Turning on\u2026" : "Show my holdings"} onPress={props.onAccept} disabled={props.busy} />
            <Btn label="Not now" onPress={props.onDecline} ghost disabled={props.busy} />
          </View>
          {props.note && <Text style={[t.caption, { color: colors.warn, marginTop: 10 }]}>{props.note}</Text>}
        </View>
      </View>
    </Modal>
  );
}

function Chip({ h, f }: { h: Holding; f: Holding["flags"][number] }) {
  const l = flagLabel(f, h);
  const color = l.tone === "bad" ? colors.bad : colors.warn;
  return (
    <View style={[s.chip, { borderColor: color }]}>
      <Text style={[s.chipText, { color }]}>{l.short}</Text>
    </View>
  );
}

function HoldingRow({ h, onPress }: { h: Holding; onPress: () => void }) {
  const n = displayName(h);
  const ch = h.change24hPct;
  return (
    <Pressable onPress={onPress} style={s.row} accessibilityRole="button" accessibilityLabel={`${n.title}, ${amountLabel(h.amount)}, ${usdLabel(h.valueUsd)}`}>
      <View style={{ flex: 1, paddingRight: 10 }}>
        <Text style={s.sym} numberOfLines={1}>
          {n.title}
        </Text>
        <Text style={s.name} numberOfLines={1}>
          {amountLabel(h.amount)} {"\u00b7"} {n.subtitle}
        </Text>
        {h.flags.length > 0 && (
          <View style={s.chips}>
            {h.flags.slice(0, 3).map((f) => (
              <Chip key={f} h={h} f={f} />
            ))}
            {h.flags.length > 3 && <Text style={[t.caption, { marginTop: 4 }]}>+{h.flags.length - 3}</Text>}
          </View>
        )}
      </View>
      <View style={{ alignItems: "flex-end" }}>
        <Text style={s.val}>{usdLabel(h.valueUsd)}</Text>
        <Text style={[s.chg, { color: ch === null ? colors.muted : ch >= 0 ? colors.good : colors.bad }]}>
          {h.valueUsd === null ? "no price" : ch === null ? "\u2014" : `${ch > 0 ? "+" : ""}${ch.toFixed(2)}% 24h`}
        </Text>
      </View>
    </Pressable>
  );
}

export function HoldingsDetail({ h, now, observedAtMs, onBack }: { h: Holding; now: number; observedAtMs: number; onBack: () => void }) {
  const n = displayName(h);
  const focus = useContext(FocusContext); // presentation only: heading focus target
  return (
    <View>
      <Pressable onPress={onBack} accessibilityRole="button" style={{ minHeight: 44, justifyContent: "center" }}>
        <Text style={[t.body, { color: colors.accent }]}>{"\u2039"} Holdings</Text>
      </Pressable>
      <Text style={t.kicker}>{h.known || h.native ? "TOKEN" : "UNKNOWN TOKEN"}</Text>
      <Text style={[t.h2, { marginTop: 6 }]} accessibilityRole="header" ref={focus.ref("holding")} onLayout={focus.layout("holding")}>{n.title}</Text>
      {n.subtitle ? <Text style={t.caption}>{n.subtitle}</Text> : null}
      <View style={s.card}>
        <Field label="Amount" value={h.amount} mono />
        <Field label="Value" value={h.valueUsd === null ? "No price" : usdLabel(h.valueUsd)} />
        <Field label="Price" value={h.priceUsd === null ? "No price" : `$${h.priceUsd >= 1 ? h.priceUsd.toFixed(2) : h.priceUsd.toPrecision(4)}`} />
        <Field label="Deepest pool" value={h.liquidityUsd === null ? "None found" : `$${Math.round(h.liquidityUsd).toLocaleString("en-US")}${h.liquidityUsd < 50_000 ? ` (below the ${FLOOR} floor)` : ""}`} />
        <Field label="Mint" value={h.native ? "Native SOL" : h.mint} mono />
        <Text style={[t.caption, { marginTop: 12 }]}>Read {ago(observedAtMs, now)} from Solana mainnet. Price from DEX Screener.</Text>
        {h.sourceUrl && (
          <View style={s.buttonRow}>
            <Btn label="Open on DEX Screener" ghost onPress={() => void Linking.openURL(h.sourceUrl!)} />
          </View>
        )}
      </View>
      {h.flags.length > 0 && (
        <>
          <Text style={[t.kicker, { marginTop: 22 }]}>WHAT IRIS NOTICED</Text>
          <View style={s.card}>
            {h.flags.map((f, i) => {
              const l = flagLabel(f, h);
              return (
                <View key={f} style={{ marginTop: i ? 12 : 0 }}>
                  <Text style={[t.body2, { color: l.tone === "bad" ? colors.bad : colors.warn, fontWeight: "700" }]}>{l.short}</Text>
                  <Text style={t.caption}>{l.long}</Text>
                </View>
              );
            })}
          </View>
        </>
      )}
      <Text style={[t.caption, { marginTop: 16 }]}>Checks are automatic and can miss things. Not financial advice.</Text>
    </View>
  );
}

function Field({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <View style={{ marginTop: 10 }}>
      <Text style={t.caption}>{label}</Text>
      <Text style={[t.body2, mono && { fontFamily: "monospace", fontSize: 12 }]} selectable>
        {value}
      </Text>
    </View>
  );
}

export type HoldingsView =
  | { kind: "idle" }
  | { kind: "loading"; last?: HoldingsReport }
  | { kind: "ready"; report: HoldingsReport }
  | { kind: "error"; message: string; last?: HoldingsReport };

/** The report to keep showing while a new read is in flight or has failed. */
export const lastReport = (v: HoldingsView): HoldingsReport | undefined => (v.kind === "ready" ? v.report : v.kind === "idle" ? undefined : v.last);

/** The Desk tab's holdings card: shown only to a Seeker sign-in that turned holdings on. */
export function HoldingsCard(props: { view: HoldingsView; now: number; onRefresh: () => void; onOpen: (h: Holding, observedAtMs: number) => void }) {
  const [all, setAll] = useState(false);
  const v = props.view;
  const report = lastReport(v);
  const rows = report?.holdings ?? [];
  const shown = all ? rows : rows.slice(0, 6);
  return (
    <View style={[s.card, { borderColor: colors.accent, marginTop: 0, marginBottom: 12 }]}>
      <View style={s.between}>
        <Text style={t.kicker}>YOUR HOLDINGS</Text>
        <Pressable onPress={props.onRefresh} accessibilityRole="button" disabled={v.kind === "loading"} hitSlop={10}>
          <Text style={[t.caption, { color: colors.accent, marginTop: 0 }]}>{v.kind === "loading" ? "Reading\u2026" : "Refresh"}</Text>
        </Pressable>
      </View>
      {report ? (
        <>
          <Text style={s.total}>{report.totalValueUsd === null ? "\u2014" : usdLabel(report.totalValueUsd)}</Text>
          <Text style={t.caption}>
            {report.counts.priced} of {report.counts.listed} priced {"\u00b7"} read {ago(report.observedAtMs, props.now)}
            {report.pricesOk ? "" : " \u00b7 prices unavailable"}
          </Text>
          <View style={{ marginTop: 6 }}>
            {shown.map((h) => (
              <HoldingRow key={h.id} h={h} onPress={() => props.onOpen(h, report.observedAtMs)} />
            ))}
          </View>
          {rows.length > 6 && (
            <Pressable onPress={() => setAll(!all)} accessibilityRole="button" style={{ minHeight: 44, justifyContent: "center" }}>
              <Text style={[t.body2, { color: colors.accent }]}>{all ? "Show fewer" : `Show all ${rows.length}`}</Text>
            </Pressable>
          )}
          {(report.counts.collectibles > 0 || report.counts.notAnalyzed > 0) && (
            <Text style={t.caption}>
              {[report.counts.collectibles > 0 ? `${report.counts.collectibles} collectible${report.counts.collectibles === 1 ? "" : "s"} not shown` : null, report.counts.notAnalyzed > 0 ? `${report.counts.notAnalyzed} more tokens not checked` : null]
                .filter(Boolean)
                .join(" \u00b7 ")}
              .
            </Text>
          )}
          {rows.length === 0 && <Text style={[t.body2, { marginTop: 8 }]}>No tokens in this wallet.</Text>}
        </>
      ) : (
        <Text style={[t.body2, { marginTop: 8 }]}>{v.kind === "loading" ? "Reading your wallet from Solana\u2026" : "Tap Refresh to read your wallet."}</Text>
      )}
      {v.kind === "error" && <Text style={[t.caption, { color: colors.warn, marginTop: 8 }]}>{v.message}</Text>}
      <Text style={[t.caption, { marginTop: 8 }]}>Read-only. Only the wallet you signed in with. Not stored by Iris.</Text>
    </View>
  );
}

const s = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: "rgba(9,11,16,0.78)", justifyContent: "flex-end" },
  sheet: { backgroundColor: colors.card, borderColor: colors.accent, borderWidth: 1, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 22, paddingBottom: 40 },
  bullet: { flexDirection: "row", marginTop: 8 },
  buttonRow: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 18 },
  button: { backgroundColor: colors.accent, borderRadius: 10, paddingHorizontal: 16, paddingVertical: 11, minHeight: 44, justifyContent: "center" },
  buttonGhost: { backgroundColor: "transparent", borderWidth: 1, borderColor: colors.border },
  buttonText: { color: "#fff", fontWeight: "700", fontSize: 15 },
  card: { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1, borderRadius: 14, padding: 14, marginTop: 10 },
  between: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  total: { color: colors.text, fontSize: 30, fontWeight: "700", marginTop: 8, fontVariant: ["tabular-nums"] },
  row: { flexDirection: "row", alignItems: "center", minHeight: 56, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  sym: { color: colors.text, fontSize: 15, fontWeight: "700" },
  name: { color: colors.muted, fontSize: 12, marginTop: 2 },
  val: { color: colors.text, fontSize: 15, fontWeight: "600", fontVariant: ["tabular-nums"] },
  chg: { fontSize: 12, fontWeight: "600", marginTop: 2, fontVariant: ["tabular-nums"] },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 6 },
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 1 },
  chipText: { fontSize: 11, fontWeight: "700" },
});
