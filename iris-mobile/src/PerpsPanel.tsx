import { WalletDiscoveryPanel } from "./WalletDiscoveryPanel";
// Self-contained, memory-only Phoenix perps workflow (schema v2). Deliberate
// reads, never polling. No transaction, signing, alert or position storage.
// Brief + Cut I composition: one persistent mount renders the Position,
// Context or Sources page, so switching pages keeps scenario, history
// selection and snapshot state. Reads and consent below are unchanged.
import { Fragment, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Linking, Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions } from "react-native";
import type { Board } from "./core/board";
import type { Connection } from "./core/connect";
import { demoHistory, nearestEvent, parseHistory, type HistoryReport } from "./core/perps";
import { DEMO_SCENARIO_ASSUMPTIONS, demoPhoenixPerps, demoPhoenixScenario, phoenixScenarioGate, type PhoenixPerpsReport } from "./core/perpsPhoenix";
import { exactUsd, phoenixView } from "./core/perpsPhoenixView";
import { fetchSolHistory } from "./api";
import { ago, until } from "./format";
import { colors, type as t } from "./theme";
import { AdaptiveRail, HistoryBars } from "./MovePicture";
import { BriefIcon } from "./BriefIcons";
import { FocusContext } from "./FocusContext";
import { FACT_GAP, factCell, resultHost } from "./nativeLayout";
import { briefPosition, briefResult, displayPct, historyAnnouncement, historyBars, historyChoice, modeStrip, normalizePct, positionLayout, type HistoryChoice, type PositionAction, type PrimaryPage } from "./briefModel";

function Button({ label, onPress, disabled = false, a11y }: { label: string; onPress: () => void; disabled?: boolean; a11y?: string }) {
  return <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={a11y} accessibilityState={{ disabled }} style={({ pressed }) => [s.button, { opacity: disabled ? 0.4 : pressed ? 0.65 : 1 }]}><Text style={s.buttonText}>{label}</Text></Pressable>;
}
function LinkRow({ title, detail, onPress, icon }: { title: string; detail: string; onPress: () => void; icon?: "context" }) {
  return <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${title}. ${detail}`} style={({ pressed }) => [s.linkRow, pressed && { opacity: 0.65 }]}>
    {icon && <BriefIcon name={icon} color={colors.accent} size={22} />}
    <View style={{ flex: 1 }}><Text style={s.linkTitle}>{title}</Text><Text style={[t.caption, { fontSize: 12 }]}>{detail}</Text></View>
    <Text style={s.linkArrow}>→</Text>
  </Pressable>;
}
function Row({ label, value }: { label: string; value: string }) {
  return <View style={s.row}><Text style={[t.caption, s.rowLabel]}>{label}</Text><Text style={[t.body2, s.rowValue]}>{value}</Text></View>;
}
const date = (v: string) => v.slice(0, 10);

function errorMessage(status: number | undefined, body: unknown): string {
  const code = body && typeof body === "object" ? (body as { error?: unknown }).error : null;
  if (code === "PERPS_DISABLED") return "Phoenix reads are not activated: data-use and real-position validation are still pending. Try the labelled synthetic demo.";
  if (code === "PERPS_SOURCE_NOT_CONFIGURED") return "The desk has no Phoenix source configured. Nothing was read; no position has been assumed.";
  if (code === "PHOENIX_BAD_REQUEST") return "The desk's Phoenix configuration was refused. Nothing was read.";
  if (code === "PERPS_VENUE_REQUIRED") return "The desk did not accept a Phoenix-specific consent. Nothing was read.";
  if (status === 401) return "This Seeker session has ended. Sign in again from Account.";
  if (status === 429) return "Read budget reached. Wait a minute before trying again.";
  if (code === "PERPS_CONSENT_REQUIRED") return "Phoenix read-only access is off for this session. Grant it explicitly to read this session's wallet.";
  if (code === "PHOENIX_DEADLINE") return "Phoenix did not answer in time. This does not mean you have no positions.";
  if (status === undefined) return "Can't reach the Iris desk. No position has been assumed or replaced with a sample.";
  return "Phoenix did not return a usable snapshot. This does not mean you have no positions.";
}

export function PerpsPanel({ connection: c, board, now, page, onNavigate, onAccount, links }: { connection: Connection | null; board: Board | null; now: number; page: PrimaryPage; onNavigate: (p: PrimaryPage) => void; onAccount: () => void; links: ReactNode }) {
  const [sample, setSample] = useState(false);
  const [report, setReport] = useState<PhoenixPerpsReport | null>(() => null);
  const [history, setHistory] = useState<HistoryReport | null>(() => null);
  const consent = null;
  const busy = false;
  const [historyBusy, setHistoryBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [historyNote, setHistoryNote] = useState<string | null>(null);
  const [pct, setPct] = useState("-3");
  const [selection, setSelection] = useState<string | null>(null);
  const alive = useRef(true);
  const epoch = useRef(0);
  const sampleRef = useRef(!c);
  const historyInFlight = useRef(false);
  // Presentation only: destination headings register for screen-reader focus.
  const focus = useContext(FocusContext);
  // Presentation only: the user's font scale sizes the stacked fact cells.
  const { fontScale } = useWindowDimensions();

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; epoch.current++; };
  }, [c]);

  function switchSample(on: boolean) {
    epoch.current++;
    sampleRef.current = on;
    setSample(on);
    setSelection(null);
    setNote(null);
    setHistoryNote(null);
    setPct("-3");
    setReport(on ? demoPhoenixPerps(Date.now()) : null);
    setHistory(on ? demoHistory(Date.now()) : null);
  }
  async function readHistory() {
    if (!c || historyInFlight.current) return;
    historyInFlight.current = true; const generation = epoch.current;
    setHistoryBusy(true); setHistoryNote(null);
    try {
      const result = await fetchSolHistory(c);
      if (!alive.current || generation !== epoch.current) return;
      const h = result?.status === 200 ? parseHistory(result.body, Date.now()) : null;
      if (h?.mode === "live") { setHistory(h); setSelection(null); return; }
      setHistory(null);
      setHistoryNote(result?.status === 429 ? "History request budget reached. Try again in a minute." : "CoinGecko history unavailable. Sample history has not been substituted.");
    } finally { historyInFlight.current = false; if (alive.current) setHistoryBusy(false); }
  }

  /** Applying history is the user's explicit act. It only sets the move and
   *  returns to Position when a scenario can use it; it never resets to, or
   *  substitutes, a demo. */
  function applyHistory(choice: HistoryChoice) {
    if (!choice.enabled) return;
    setPct(choice.pctText);
    setSelection(choice.selection);
    onNavigate("position");
    focus.announceOnArrival("page:position", historyAnnouncement(choice));
  }
  /** A state-card action is always the user's explicit press. It reuses the
   *  unchanged demo, consent and read handlers (and their guards). */
  function runPositionAction(a: PositionAction) {
    if (a.disabled) return;
    if (a.id === "demo") switchSample(true);
    else onAccount();
  }
  const view = report ? phoenixView(report) : null;
  const gate = report ? phoenixScenarioGate(report) : "Position adapters are unavailable. Historical activity is not a position. Open the labelled synthetic demo for a scenario.";
  const input = normalizePct(pct);
  const scenario = report && input.ok ? demoPhoenixScenario(report, input.value) : null;
  const outcome = briefResult({ gate, input, scenario });
  // Presentation only: one keyed host per outcome kind, always labelled now.
  const resultAx = resultHost(outcome);
  const summary = briefPosition(report, view);
  const strip = modeStrip(sample, report);
  const layout = positionLayout({ report, gate, note, sample, connected: !!c, seeker: !!c?.seeker, consent, busy, historyBusy });
  const event = board ? nearestEvent(board.calendar, now) : null;
  const historyExpired = !!history && now > Date.parse(history.cacheExpiresAt);
  const shownDays = history ? history.days.slice(-6) : [];
  const choices = history ? shownDays.map(d => historyChoice(d, { scenarioAvailable: !!report && gate === null, expired: historyExpired, mode: history.mode })) : [];
  const toneColor = (tone: "down" | "up" | "flat") => tone === "down" ? colors.bad : tone === "up" ? colors.good : colors.text;
  const choose = (v: string) => { setPct(v); setSelection(null); };

  return <View style={s.shell}>
    <View style={page === "context" ? { display: "none" } : undefined}><WalletDiscoveryPanel key={`${c?.token ?? "offline"}:${c?.seeker?.wallet ?? ""}`} connection={c} /></View>
    <View style={[s.strip, strip.tone === "warn" && s.stripWarn]} accessible accessibilityLabel={`${strip.title}. ${strip.detail}`}>
      <Text style={[s.stripTitle, { color: strip.tone === "warn" ? colors.warn : colors.accent }]}>{strip.title}</Text>
      <Text style={[s.stripDetail, { color: strip.tone === "warn" ? colors.warn : colors.muted }]}>{strip.detail}</Text>
    </View>

    {page === "position" && <View>
      <View style={s.heading}>
        <View style={{ flex: 1 }}>
          <Text style={s.eyebrow}>THE POSITION BRIEF</Text>
          <Text style={s.display} accessibilityRole="header" ref={focus.ref("page:position")} onLayout={focus.layout("page:position")}>Start with your wallet.</Text>
        </View>
        <Pressable onPress={() => onNavigate("sources")} accessibilityRole="button" accessibilityLabel="Inspect position sources" style={s.iconButton}>
          <BriefIcon name="info" color={colors.muted} />
        </Pressable>
      </View>
      {note && layout.kind !== "none" && <Text style={[t.caption, s.warning]}>{note}</Text>}

      {summary.kind === "single" ? <View style={s.instrument}>
        <View style={s.instrumentHead}>
          <Text style={s.instrumentTitle}>{summary.symbol}</Text>
          <View style={s.tag}><Text style={s.tagText}>{summary.side}</Text></View>
        </View>
        <Text style={[t.caption, { marginTop: 6 }]}>{summary.subline}</Text>
        <View style={s.facts}>
          {summary.facts.map(([label, value]) => <View key={label} style={factCell(fontScale, summary.facts.map(([, v]) => v))}>
            <Text style={s.factLabel}>{label}</Text>
            <Text style={s.factValue}>{value}</Text>
          </View>)}
        </View>
        {!summary.supported && <Text style={[t.caption, s.warning]}>Not a supported shape for a scenario. Figures shown as reported.{summary.mainReason ? ` Main reason: ${summary.mainReason}` : ""}</Text>}
        {summary.others.map(x => <Text key={x} style={[t.caption, { fontSize: 12 }]}>Also in this account: {x}. Every subaccount is in Sources.</Text>)}
      </View> : summary.kind === "multiple" ? <View style={s.instrument}>
        <Text style={s.instrumentTitle}>{summary.title}</Text>
        {summary.rows.map(x => <Text key={x} style={[t.body2, { marginTop: 6 }]}>{x}</Text>)}
        <Text style={[t.caption, s.warning]}>{summary.body}</Text>
      </View> : null}

      {layout.card && <View style={s.stateCard}>
        <Text style={s.stateTitle} accessibilityRole="header">{layout.card.title}</Text>
        <Text style={t.body2}>{layout.card.body}</Text>
        {layout.card.reason && <Text style={[t.caption, s.warning]}>{layout.card.reason}</Text>}
        <View style={s.buttons}>
          {layout.card.actions.filter(a => a.id === "demo").map((a) => <Button key={a.id} label={a.label} a11y={a.accessibilityLabel} disabled={a.disabled} onPress={() => runPositionAction(a)} />)}
        </View>
        <Text style={[t.caption, { marginTop: 10, fontSize: 12 }]}>No scenario is shown for this state. Sources lists what was reported.</Text>
      </View>}

      {layout.showResult && <View style={s.result} accessibilityLiveRegion="polite">
        {outcome.kind === "result" ? <Fragment key={resultAx.key}>
          <View accessible accessibilityLabel={resultAx.label}>
            <Text style={s.eyebrow}>{outcome.heading}</Text>
            <Text style={[s.resultValue, { color: toneColor(outcome.tone) }]}>{outcome.change}</Text>
            <View style={s.resultRow}>
              <Text style={[t.caption, { flex: 1 }]}>Synthetic scenario price</Text>
              <Text style={s.resultPrice}>{outcome.price}</Text>
            </View>
          </View>
          <AdaptiveRail rail={outcome.rail} />
        </Fragment> : <View key={resultAx.key} accessible accessibilityLabel={resultAx.label}>
          <Text style={s.eyebrow}>{outcome.kind === "invalid" ? "CHECK THE PERCENT" : "SCENARIO"}</Text>
          <Text style={s.stateTitle}>{outcome.kind === "invalid" ? "No result for this entry" : outcome.title}</Text>
          <Text style={[t.caption, { color: colors.warn }]}>{outcome.reason}</Text>
        </View>}
      </View>}

      {layout.showControls && <View style={s.scenario}>
        <Text style={s.h2} accessibilityRole="header">Choose a price move</Text>
        <View style={s.presets} accessibilityRole="radiogroup" accessibilityLabel="Choose a price change">
          {[-5, -3, -1, 1, 3, 5].map(n => {
            const on = input.ok && input.text === String(n);
            return <Pressable key={n} onPress={() => choose(String(n))} accessibilityRole="radio" accessibilityLabel={`${n < 0 ? "minus" : "plus"} ${Math.abs(n)} percent`} accessibilityState={{ selected: on, checked: on }} style={[s.preset, on && s.presetOn]}>
              <Text style={[s.presetText, on && s.presetTextOn]}>{displayPct(String(n))}</Text>
            </Pressable>;
          })}
        </View>
        <View style={s.customRow}>
          <Text style={[t.label, { color: colors.text }]}>Custom</Text>
          <TextInput value={pct} onChangeText={choose} keyboardType="numbers-and-punctuation" accessibilityLabel="Custom scenario price change percent" accessibilityHint="Minus or plus, up to four decimal places, from minus 50 to plus 50" placeholder="−3" placeholderTextColor={colors.muted} style={s.input} maxLength={8} />
        </View>
        <Text style={[t.caption, { fontSize: 12 }]}>Percent change from the synthetic demo mark · −50% to +50% · up to four decimal places · type − or +</Text>
        <View style={s.chosenRow}>
          <Text style={[t.caption, { flex: 1 }]}>{selection ? `Selected history · ${selection}` : "Chosen move"}</Text>
          <Text style={s.chosenValue}>{input.ok ? displayPct(input.text) : "Not valid"}</Text>
        </View>
        {selection && <Text style={[t.caption, { color: colors.accent }]}>Explicitly selected historical move: {selection}. Not a forecast.</Text>}
        {outcome.kind === "result" && <>
          <Text style={[t.caption, { color: colors.warn, marginTop: 10 }]}>DEMO-ONLY SCENARIO · {DEMO_SCENARIO_ASSUMPTIONS}</Text>
          <Text style={[t.caption, { marginTop: 8 }]}>{outcome.crossing}</Text>
        </>}
        <Text style={[t.caption, { marginTop: 8 }]}>Change only, not total PnL, equity or return. Excludes funding, fees, slippage, collateral revaluation and changing orders. No advice, prediction or protection. Not a forecast.</Text>
      </View>}

      <LinkRow title="Inspect source & assumptions" detail="Account and mark clocks unavailable · every subaccount and limit" onPress={() => onNavigate("sources")} />
      {layout.showHistoryTeaser && <LinkRow icon="context" title="Try a historical-sized move" detail={history?.mode === "live" ? "CoinGecko daily history · explicitly selected by you" : "Synthetic or loaded history · explicitly selected by you"} onPress={() => onNavigate("context")} />}

      <View style={s.section}>
        <Button label="Explore synthetic scenario" onPress={() => switchSample(true)} />
        <Text style={t.caption}>Declared synthetic fixture. No wallet position or scan result. No live position adapter is enabled here.</Text>
      </View>
    </View>}

    {page === "context" && <View>
      <View style={s.heading}>
        <View style={{ flex: 1 }}>
          <Text style={s.eyebrow}>CONTEXT, NOT A PREDICTION</Text>
          <Text style={s.display} accessibilityRole="header" ref={focus.ref("page:context")} onLayout={focus.layout("page:context")}>History & events.</Text>
        </View>
      </View>
      <Text style={s.h2}>Daily SOL moves</Text>
      <Text style={[t.caption, { marginTop: 6 }]}>Choose one observed daily SOL move; applying it is always your action and returns you to Position. History is not an event-impact estimate.</Text>
      {c && <View style={s.buttons}><Button label={historyBusy ? "Reading CoinGecko…" : "Load CoinGecko SOL history"} onPress={() => void readHistory()} disabled={historyBusy || busy} /></View>}
      {historyNote && <Text style={[t.caption, s.warning]}>{historyNote}</Text>}
      {history && <>
        <Text style={[s.historyLabel, { color: history.mode === "demo" ? colors.warn : colors.accent }]}>{history.mode === "demo" ? "DEMO HISTORY · SYNTHETIC · NOT FROM COINGECKO" : `CoinGecko daily observations · through ${date(history.asOf)}`}</Text>
        <HistoryBars bars={historyBars(shownDays)} />
        <Text style={[t.caption, { fontSize: 12 }]}>Above zero = rise · below zero = fall. Exact values are listed below. Not a market feed.</Text>
        {historyExpired && <Text style={[t.caption, s.warning]}>History cache expired. Read again before selecting a move.</Text>}
        {choices[0]?.reason && choices.every(x => x.reason === choices[0].reason) && <Text style={[t.caption, s.warning]}>{choices[0].reason}</Text>}
        {shownDays.map((d, i) => <View key={d.endAt} style={s.historyRow}>
          <View style={{ flex: 1 }}><Text style={t.body2}>{date(d.startAt)} → {date(d.endAt)} UTC</Text><Text style={t.caption}>{exactUsd(d.startPriceUsd)} → {exactUsd(d.endPriceUsd)}</Text></View>
          <Button label={choices[i].label} a11y={choices[i].accessibilityLabel} disabled={!choices[i].enabled} onPress={() => applyHistory(choices[i])} />
        </View>)}
        <Text style={t.caption}>Daily observations, not intraday extremes. Values can be revised as data settles.</Text>
        {history.mode === "live" && <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(history.sourceUrl)} style={s.link}><Text style={[t.caption, { color: colors.accent }]}>{history.attribution} ↗</Text></Pressable>}
      </>}
      {!history && <Text style={t.caption}>{c ? "Not loaded. Requests happen only when you tap, never in the background." : "Connect Iris to load real history. The demo remains available offline."}</Text>}
      <View style={s.section}>
        <Text style={t.kicker}>NEXT SOURCED EVENT</Text>
        {event ? <>
          <Text style={[t.h3, { marginTop: 6 }]}>{event.title}</Text>
          <Text style={t.caption}>{event.at.replace("T", " ")} · {until(Date.parse(event.at), now)}</Text>
          <Text style={t.caption}>{board?.environment === "demo" ? "DEMO CALENDAR · synthetic schedule" : "Calendar context only. No direction or event-impact prediction."}</Text>
          <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(event.sourceUrl)} style={s.link}><Text style={[t.caption, { color: colors.accent }]}>Source schedule ↗</Text></Pressable>
        </> : <Text style={t.caption}>No future BLS or Federal Reserve event in the current board. No event has been invented.</Text>}
      </View>
      <View style={s.section}>
        <Text style={t.kicker}>MARKET & ALERTS</Text>
        <Text style={[t.caption, { marginBottom: 4 }]}>The broader desk, moves, calendar and alerts are kept here and in Account.</Text>
        {links}
      </View>
      <Text style={[t.caption, { marginTop: 18, fontSize: 12 }]}>Permitted CoinGecko history and sourced event schedules stay separate from the synthetic scenario. No background monitoring.</Text>
    </View>}

    {page === "sources" && <View>
      <View style={s.heading}>
        <View style={{ flex: 1 }}>
          <Text style={s.eyebrow}>TRACE EVERY NUMBER</Text>
          <Text style={s.display} accessibilityRole="header" ref={focus.ref("page:sources")} onLayout={focus.layout("page:sources")}>Sources & limits.</Text>
        </View>
      </View>
      {note && <Text style={[t.caption, s.warning]}>{note}</Text>}
      {!report && <Text style={[t.caption, s.banner]}>Position adapters are unavailable. Discovery evidence describes historical signing-wallet invocations only; it does not establish a current position. No demo evidence is substituted.</Text>}
      {report && view && <View style={s.section}>
        <Text style={t.kicker}>{sample ? "SYNTHETIC PHOENIX-SHAPED ACCOUNT" : "PHOENIX SNAPSHOT"}</Text>
        <Text style={[t.caption, { color: sample ? colors.warn : colors.accent }]}>{view.badge}</Text>
        <Text style={t.caption}>{sample ? "Demo assembled" : "Desk read"} {ago(Date.parse(report.observedAt), now)} (when Iris collected it, not account time)</Text>
        {view.provenance.map(x => <Text key={x} style={t.caption}>{x}</Text>)}
        <Text style={t.caption}>{view.orders}</Text>
        {view.sources.map(x => <Text key={x} style={t.caption}>{x}</Text>)}
        {view.gaps.map(x => <Text key={x} style={[t.caption, s.warning]}>{x}</Text>)}
        {view.stateText && <Text style={[t.body2, { marginTop: 10 }]}>{view.stateText}</Text>}
        {view.subaccounts.map(sub => <View key={sub.key} style={s.position}>
          <Text style={s.sourceTitle}>{sub.title}</Text>
          {sub.rows.map(([label, value]) => <Row key={label} label={label} value={value} />)}
          {sub.empty && <Text style={t.caption}>{sub.empty}</Text>}
          {sub.positions.map(p => <View key={p.key} style={s.subPosition}>
            <Text style={t.body2}>{p.title}</Text>
            {p.rows.map(([label, value]) => <Row key={label} label={label} value={value} />)}
            {!p.supported && <Text style={[t.caption, s.warning]}>Not a supported shape for a scenario. Figures shown as reported.</Text>}
            {p.reasons.map((x, i) => <Text key={x} style={[t.caption, i === 0 ? s.warning : null]}>{i === 0 ? "Main reason: " : "Also: "}{x}</Text>)}
          </View>)}
        </View>)}
        <Text style={t.caption}>{sample ? "Every number above is a declared synthetic input, not an observed Phoenix account." : "Venue values are not an Iris margin calculation. Position value is the venue's absolute figure, not price × size. Collateral and unrealized PnL belong to the whole subaccount."}</Text>
        {sample && <Text style={t.caption}>Collateral and unrealized PnL belong to the whole subaccount, not to one position's PnL.</Text>}
      </View>}
      <View style={s.section}>
        <Text style={t.kicker}>SCENARIO ASSUMPTIONS</Text>
        <Text style={t.caption}>{DEMO_SCENARIO_ASSUMPTIONS}</Text>
        <Text style={t.caption}>Change only, not total PnL, equity, return, a forecast or a stop-loss execution estimate. A crossing comparison is not a liquidation calculation or a safety guarantee.</Text>
      </View>
      <View style={s.section}>
        <Text style={t.kicker}>EVIDENCE & LIMITS</Text>
        <Text style={t.caption}>Private prototype · wallet activity recognition and an explicitly synthetic scenario · no background perps monitoring · no trade building or signing · position results stay in memory only.</Text>
        <Text style={t.caption}>Position adapters are unavailable. Historical activity provides no current position, margin or PnL. Live scenarios and proximity warnings stay off.</Text>
        <Text style={t.caption}>Discovery uses separate session consent. No open-position adapter in this slice. Opening this page reads nothing.</Text>
      </View>
      <View style={s.buttons}><Button label="Account & access" onPress={onAccount} /></View>
    </View>}
  </View>;
}
const s = StyleSheet.create({
  shell: { marginBottom: 20 },
  strip: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8, paddingVertical: 9, borderBottomWidth: 1, borderColor: colors.border },
  stripWarn: { backgroundColor: colors.warnSoft, marginHorizontal: -16, paddingHorizontal: 16 },
  stripTitle: { fontSize: 11, fontWeight: "700", letterSpacing: 0.6 },
  stripDetail: { fontSize: 11, flexShrink: 1 },
  heading: { flexDirection: "row", alignItems: "flex-start", gap: 8, marginTop: 22, marginBottom: 16 },
  eyebrow: { color: colors.muted, fontSize: 11, fontWeight: "700", letterSpacing: 1.3, marginBottom: 6 },
  display: { fontFamily: "serif", color: colors.text, fontSize: 32, lineHeight: 38, fontWeight: "500", letterSpacing: -1 },
  iconButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  instrument: { borderTopWidth: 2, borderColor: colors.text, paddingTop: 16 },
  instrumentHead: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 },
  instrumentTitle: { color: colors.text, fontSize: 21, fontWeight: "700", letterSpacing: -0.5 },
  tag: { backgroundColor: colors.accentSoft, borderRadius: 4, paddingHorizontal: 7, paddingVertical: 3 },
  tagText: { color: colors.accent, fontSize: 11, fontWeight: "700", letterSpacing: 0.4 },
  facts: { flexDirection: "row", flexWrap: "wrap", marginTop: 14, paddingVertical: 10, borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.border, rowGap: 10, columnGap: FACT_GAP },
  factLabel: { color: colors.muted, fontSize: 12 },
  factValue: { color: colors.text, fontSize: 12, fontWeight: "500", fontVariant: ["tabular-nums"], marginTop: 2 },
  stateCard: { backgroundColor: colors.card, borderTopWidth: 2, borderColor: colors.text, padding: 16, marginTop: 16 },
  stateTitle: { color: colors.text, fontSize: 18, fontWeight: "700", marginBottom: 6 },
  result: { backgroundColor: colors.accentSoft, marginHorizontal: -16, paddingHorizontal: 16, paddingTop: 20, paddingBottom: 14, marginTop: 20 },
  resultValue: { fontFamily: "monospace", fontVariant: ["tabular-nums"], fontSize: 40, lineHeight: 48, fontWeight: "500", letterSpacing: -1.5, marginTop: 4 },
  resultRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", gap: 8, marginTop: 4 },
  resultPrice: { fontFamily: "monospace", fontVariant: ["tabular-nums"], fontSize: 16, color: colors.text },
  scenario: { marginTop: 22 },
  h2: { color: colors.text, fontSize: 18, fontWeight: "700", letterSpacing: -0.3 },
  presets: { flexDirection: "row", flexWrap: "wrap", gap: 4, marginTop: 12 },
  preset: { flexGrow: 1, flexBasis: 44, minWidth: 44, minHeight: 44, borderWidth: 1, borderColor: colors.border, borderRadius: 3, alignItems: "center", justifyContent: "center" },
  presetOn: { backgroundColor: colors.text, borderColor: colors.text },
  presetText: { color: colors.text, fontSize: 13, fontWeight: "600", fontVariant: ["tabular-nums"] },
  presetTextOn: { color: colors.bg },
  customRow: { flexDirection: "row", alignItems: "center", gap: 12, marginTop: 12 },
  input: { flex: 1, color: colors.text, borderWidth: 1, borderColor: colors.border, borderRadius: 4, paddingHorizontal: 12, minHeight: 48, fontSize: 18, fontFamily: "monospace", backgroundColor: colors.bg },
  chosenRow: { flexDirection: "row", alignItems: "baseline", gap: 8, marginTop: 14 },
  chosenValue: { fontFamily: "monospace", fontVariant: ["tabular-nums"], fontSize: 17, color: colors.text },
  linkRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 54, paddingVertical: 14, borderTopWidth: 1, borderColor: colors.border, marginTop: 18 },
  linkTitle: { color: colors.text, fontSize: 14, fontWeight: "600" },
  linkArrow: { color: colors.muted, fontSize: 18 },
  disclosure: { flexDirection: "row", alignItems: "center", minHeight: 48 },
  banner: { backgroundColor: colors.warnSoft, color: colors.warn, padding: 14, borderRadius: 6, marginTop: 6 },
  historyLabel: { fontSize: 11, marginTop: 10, letterSpacing: 0.4 },
  link: { minHeight: 44, justifyContent: "center" },
  sourceTitle: { fontFamily: "serif", color: colors.text, fontSize: 18 },
  section: { borderTopWidth: 1, borderColor: colors.border, paddingTop: 14, marginTop: 18 },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 },
  button: { borderWidth: 1, borderColor: colors.border, borderRadius: 5, paddingHorizontal: 12, paddingVertical: 11, minHeight: 44, justifyContent: "center", backgroundColor: colors.accentSoft },
  buttonText: { color: colors.text, fontSize: 13, fontWeight: "600" },
  warning: { color: colors.warn, marginTop: 10 },
  position: { marginTop: 12, marginBottom: 10 },
  subPosition: { marginTop: 10, paddingLeft: 10, borderLeftWidth: 1, borderColor: colors.border },
  row: { flexDirection: "row", justifyContent: "space-between", gap: 10, marginTop: 8 },
  rowLabel: { flex: 1 }, rowValue: { flex: 1, textAlign: "right" },
  historyRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 10, borderBottomWidth: 1, borderColor: colors.border },
});
