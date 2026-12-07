import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Alert, AppState, BackHandler, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type HostInstance, type ScrollViewInstance } from "react-native";
import { StatusBar } from "expo-status-bar";
import * as Linking from "expo-linking";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { evaluateRule, type AlertRule, type RuleState } from "./src/core/alerts";
import { addToInbox, type InboxEvent } from "./src/core/inbox";
import {
  boardFreshness,
  instrumentFreshness,
  observationOf,
  parseBoard,
  type Board,
  type Group,
  type Instrument,
  type MoveCard,
} from "./src/core/board";
import { parseConnectUrl, type Connection } from "./src/core/connect";
import { FAILURE_TEXT, daysLeft, shortWallet } from "./src/core/seeker";
import { signInWithSeeker } from "./src/wallet";
import { buildDemoCross } from "./src/core/demo";
import { demoBoard } from "./src/core/demoBoard";
import { searchInstruments } from "./src/core/search";
import { fetchBoard, fetchHoldings, fetchHoldingsConsent, fetchReview, setHoldingsConsent, signOutSeeker } from "./src/api";
import { HOLDINGS_FAILURE_TEXT, holdingsFailure, offerKey, parseHoldings, shouldOfferHoldings, type Holding } from "./src/core/holdings";
import { parseReview } from "./src/core/review";
import { HoldingsCard, HoldingsDetail, HoldingsOffer, lastReport, type HoldingsView } from "./src/HoldingsViews";
import { ReviewCard, ReviewScreen, shownReview, type ReviewView } from "./src/ReviewViews";
import { PerpsPanel } from "./src/PerpsPanel";
import { IrisMark } from "./src/MovePicture";
import { BriefIcon } from "./src/BriefIcons";
import { createFocusController, focusTargetOf, type FocusController } from "./src/a11yFocus";
import { FocusContext } from "./src/FocusContext";
import { CHROME, safeChrome } from "./src/nativeLayout";
import {
  ACCOUNT_LINKS,
  CONTEXT_LINKS,
  ROOT_NAV,
  SECONDARY_TITLES,
  backStep,
  goPrimary,
  openNotification,
  openSecondary,
  primaryNav,
  type NavState,
  type PrimaryPage,
  type SecondaryScreen,
} from "./src/briefModel";
import {
  Notifications,
  currentPermission,
  ensureChannel,
  eventIdFrom,
  notifyEvent,
  requestPermission,
  type Permission,
} from "./src/notify";
import {
  EMPTY_STATE,
  clearConnection,
  loadCachedBoard,
  loadConnection,
  loadHoldingsAsked,
  loadState,
  saveCachedBoard,
  saveConnection,
  saveHoldingsAsked,
  saveState,
  type PersistedState,
} from "./src/storage";
import {
  DASH,
  SOURCE_NAMES,
  ago,
  asOfLabel,
  compactUsd,
  easternLabel,
  headlineChange,
  price,
  signed,
  until,
  utc,
  value,
} from "./src/format";
import { colors, type as t } from "./src/theme";

const POLL_MS = 60_000;
const PAGE_LABEL: Record<PrimaryPage, string> = { position: "Position", context: "Context", sources: "Sources" };
const GROUPS: { id: Group; title: string }[] = [
  { id: "crypto", title: "CRYPTO · SOLANA PRICES" },
  { id: "rates", title: "RATES" },
  { id: "fx", title: "FX · ECB REFERENCE" },
  { id: "macro", title: "MACRO · BLS" },
  { id: "odds", title: "PREDICTION MARKETS" },
];

export default function App() {
  // Actual system-bar insets for this window (three-button or gesture navigation).
  const insets = useSafeAreaInsets();
  const [ready, setReady] = useState(false);
  const [state, setState] = useState<PersistedState>(EMPTY_STATE);
  const [conn, setConn] = useState<Connection | null>(null);
  const [board, setBoard] = useState<Board | null>(null);
  const [fetchNote, setFetchNote] = useState<string | null>(null);
  // Brief + Cut I navigation: a primary page, optionally one secondary
  // (market or account) screen over it. See src/briefModel.ts.
  const [page, setPage] = useState<PrimaryPage>("position");
  const [secondary, setSecondary] = useState<SecondaryScreen | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [openEventId, setOpenEventId] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [permission, setPermission] = useState<Permission>("undetermined");
  const pendingOpen = useRef<string | null>(null);
  /** The visible navigation state, refreshed every render, so listeners
   *  registered once (back, notification taps) never act on a stale view. */
  const navRef = useRef<NavState>(ROOT_NAV);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const stateRef = useRef<PersistedState>(EMPTY_STATE);
  const connRef = useRef<Connection | null>(null);

  // Seeker holdings: opt-in, read-only, kept in memory only.
  const [holdingsConsent, setConsentState] = useState<boolean | null>(null);
  const [holdingsAsked, setHoldingsAsked] = useState<string | null>(null);
  const [holdings, setHoldings] = useState<HoldingsView>({ kind: "idle" });
  const [holding, setHolding] = useState<{ h: Holding; at: number } | null>(null);
  const [consentBusy, setConsentBusy] = useState(false);
  const [consentNote, setConsentNote] = useState<string | null>(null);
  /** Which connection a read is in flight for, so a stale one cannot block the
   *  next session (or land in its state). */
  const holdingsInFlight = useRef<Connection | null>(null);
  const holdingsAt = useRef(0);
  const consentRef = useRef<boolean | null>(null);
  const setConsent = useCallback((v: boolean | null) => {
    consentRef.current = v;
    setConsentState(v);
  }, []);

  // Seeker trader review: the same opt-in as holdings, read-only, in memory
  // only, and never shown while consent is off.
  const [review, setReview] = useState<ReviewView>({ kind: "idle" });
  const [reviewOpen, setReviewOpen] = useState(false);
  /** Which connection a review read is in flight for, so a stale one cannot
   *  block the next session (or land in its state). */
  const reviewInFlight = useRef<Connection | null>(null);

  // Screen-reader destination focus (src/a11yFocus.ts). Created on mount and
  // disposed on unmount, so no focus or announcement outlives the app.
  // Created with the first render, so every heading's first layout reaches it.
  const [focus] = useState<FocusController>(() => createFocusController(
    { focus: (node) => AccessibilityInfo.sendAccessibilityEvent(node as HostInstance, "focus"), announce: (text) => AccessibilityInfo.announceForAccessibility(text) },
    (run, ms) => { const id = setTimeout(run, ms); return () => clearTimeout(id); },
  ));
  useEffect(() => () => focus.dispose(), [focus]);

  /** Apply a navigation state from the pure model. Uses state setters only,
   *  so it is safe from listeners registered on the first render. */
  const applyNav = (n: NavState) => {
    setPage(n.page);
    setSecondary(n.secondary);
    setDetailId(n.detailId);
    setOpenEventId(n.eventId);
    if (!n.holdingOpen) setHolding(null);
    if (!n.reviewOpen) setReviewOpen(false);
    setNow(Date.now());
  };

  const commit = useCallback((next: PersistedState) => {
    stateRef.current = next;
    setState(next);
    void saveState(next);
  }, []);

  // Run every armed rule against a board's observations, file and notify.
  const evaluateBoard = useCallback(
    async (b: Board) => {
      const s = stateRef.current;
      if (!s.rules.length) return;
      const nowMs = Date.now();
      let inbox = s.inbox;
      const ruleStates = { ...s.ruleStates };
      const fire: InboxEvent[] = [];
      for (const rule of s.rules) {
        const inst = b.instruments.find((i) => i.id === rule.instrumentId);
        if (!inst || inst.source === "fixture") continue;
        const r = evaluateRule(rule, ruleStates[rule.id] ?? {}, observationOf(inst), nowMs);
        ruleStates[rule.id] = r.state;
        if (r.event) {
          const added = addToInbox(inbox, r.event, nowMs);
          inbox = added.inbox;
          if (added.notify) fire.push(r.event);
        }
      }
      commit({ ...s, inbox, ruleStates });
      if (fire.length && (await currentPermission()) === "granted") for (const e of fire) await notifyEvent(e);
    },
    [commit],
  );

  const refresh = useCallback(async () => {
    const c = connRef.current;
    setNow(Date.now());
    if (!c) {
      setBoard(parseBoard(demoBoard(Date.now()), Date.now()));
      return;
    }
    const r = await fetchBoard(c);
    if (!r.ok) {
      setFetchNote(
        r.reason === "unauthorized"
          ? connRef.current?.seeker
            ? "Your Seeker session has ended. Sign in again from Account."
            : "This access code is no longer valid. Ask for a new link."
          : r.reason === "warming_up"
            ? "The desk is warming up. Try again in two minutes."
            : r.reason === "offline"
              ? "Can't reach the Iris desk. Showing the last board you received."
              : "The desk sent something Iris couldn't read. Showing the last good board.",
      );
      return;
    }
    const b = parseBoard(r.json, Date.now());
    if (!b) {
      setFetchNote("The desk sent something Iris couldn't read. Showing the last good board.");
      return;
    }
    setFetchNote(null);
    setBoard(b);
    void saveCachedBoard(r.raw);
    await evaluateBoard(b);
  }, [evaluateBoard]);

  const loadHoldings = useCallback(async () => {
    const c = connRef.current;
    if (!c?.seeker || holdingsInFlight.current === c) return;
    holdingsInFlight.current = c;
    setHoldings((v) => ({ kind: "loading", last: lastReport(v) }));
    try {
      const r = await fetchHoldings(c);
      if (connRef.current !== c) return; // signed out or switched meanwhile
      if (!r) {
        setHoldings((v) => ({ kind: "error", message: HOLDINGS_FAILURE_TEXT.offline, last: lastReport(v) }));
        return;
      }
      const report = r.status === 200 ? parseHoldings(r.body, Date.now()) : null;
      if (report) {
        // Consent was turned off (or the session ended) while the read ran:
        // the balances are dropped rather than shown.
        if (consentRef.current !== true) return;
        holdingsAt.current = Date.now();
        setHoldings({ kind: "ready", report });
        return;
      }
      const why = r.status === 200 ? "bad_response" : holdingsFailure(r.status, r.body);
      if (why === "consent_required" || why === "unauthorized") {
        // The desk no longer honours this session or this consent: nothing of
        // the last report stays on screen, and the open detail is closed.
        setConsent(false);
        setHoldings({ kind: "idle" });
        setHolding(null);
        return;
      }
      setHoldings((v) => ({ kind: "error", message: HOLDINGS_FAILURE_TEXT[why], last: lastReport(v) }));
    } finally {
      if (holdingsInFlight.current === c) holdingsInFlight.current = null;
    }
  }, [setConsent]);

  /** Ask the desk whether holdings are on for this session, and load them if so. */
  const syncHoldings = useCallback(async () => {
    const c = connRef.current;
    if (!c?.seeker) return;
    const consent = await fetchHoldingsConsent(c);
    if (connRef.current !== c || consent === null) return;
    setConsent(consent);
    // Coming back to the app re-reads at most every two minutes; each read
    // costs the desk Solana and price lookups. Refresh always reads.
    if (consent && Date.now() - holdingsAt.current > 120_000) await loadHoldings();
  }, [loadHoldings, setConsent]);

  /** One review at a time per connection. Same consent as holdings: a 401 or a
   *  consent refusal turns the whole opt-in off, exactly like a holdings read. */
  const runReview = useCallback(async () => {
    const c = connRef.current;
    if (!c?.seeker || reviewInFlight.current === c) return;
    reviewInFlight.current = c;
    setReview((v) => ({ kind: "loading", last: shownReview(v) }));
    try {
      const r = await fetchReview(c);
      if (connRef.current !== c) return; // signed out or switched meanwhile
      if (!r) {
        setReview((v) => ({ kind: "error", message: HOLDINGS_FAILURE_TEXT.offline, last: shownReview(v) }));
        return;
      }
      const report = r.status === 200 ? parseReview(r.body, Date.now()) : null;
      if (report) {
        // Consent was turned off (or the session ended) while the read ran:
        // the report is dropped rather than shown.
        if (consentRef.current !== true) return;
        setReview({ kind: "ready", report });
        return;
      }
      const why = r.status === 200 ? "bad_response" : holdingsFailure(r.status, r.body);
      if (why === "consent_required" || why === "unauthorized") {
        // The desk no longer honours this session or this consent: nothing of
        // the last report stays on screen, and the open views close.
        setConsent(false);
        setReview({ kind: "idle" });
        setReviewOpen(false);
        setHoldings({ kind: "idle" });
        setHolding(null);
        return;
      }
      setReview((v) => ({ kind: "error", message: HOLDINGS_FAILURE_TEXT[why], last: shownReview(v) }));
    } finally {
      if (reviewInFlight.current === c) reviewInFlight.current = null;
    }
  }, [setConsent]);

  const resetHoldings = useCallback(() => {
    holdingsAt.current = 0;
    holdingsInFlight.current = null;
    setConsent(null);
    setHoldings({ kind: "idle" });
    setHolding(null);
    setConsentNote(null);
    reviewInFlight.current = null;
    setReview({ kind: "idle" });
    setReviewOpen(false);
  }, [setConsent]);

  const answerOffer = useCallback(
    async (accept: boolean) => {
      const c = connRef.current;
      if (!c?.seeker) return;
      const key = offerKey(c.seeker);
      if (!accept) {
        setHoldingsAsked(key);
        void saveHoldingsAsked(key);
        return;
      }
      setConsentBusy(true);
      setConsentNote(null);
      try {
        const v = await setHoldingsConsent(c, true);
        // The answer belongs to the session that asked: if the user signed out
        // or in again meanwhile, it is dropped (including the asked-key, which
        // would otherwise silence the new session's own offer).
        if (connRef.current !== c) return;
        if (v !== true) {
          setConsentNote("Iris couldn't turn holdings on right now. Try again, or choose Not now.");
          return;
        }
        setConsent(true);
        setHoldingsAsked(key);
        void saveHoldingsAsked(key);
        await loadHoldings();
      } finally {
        setConsentBusy(false);
      }
    },
    [loadHoldings, setConsent],
  );

  const turnHoldings = useCallback(
    async (on: boolean) => {
      const c = connRef.current;
      if (!c?.seeker) return;
      setConsentBusy(true);
      setConsentNote(null);
      try {
        const v = await setHoldingsConsent(c, on);
        if (connRef.current !== c) return; // the session this applies to is gone
        if (v === null) {
          setConsentNote(on ? "Iris couldn't turn holdings on right now." : "Iris couldn't reach the desk to turn holdings off. Try again, or sign out (which also turns them off).");
          return;
        }
        setConsent(v);
        const key = offerKey(c.seeker);
        setHoldingsAsked(key);
        void saveHoldingsAsked(key);
        if (v) await loadHoldings();
        else {
          setHoldings({ kind: "idle" });
          setHolding(null);
        }
      } finally {
        setConsentBusy(false);
      }
    },
    [loadHoldings, setConsent],
  );

  const applyConnection = useCallback(
    async (c: Connection) => {
      const previous = connRef.current;
      // Switching to a tester code ends the Seeker session on the desk too,
      // so holdings consent doesn't outlive it.
      if (previous?.seeker) void signOutSeeker(previous);
      resetHoldings();
      await saveConnection(c);
      connRef.current = c;
      setConn(c);
      applyNav(ROOT_NAV);
      await refresh();
      return true;
    },
    [refresh, resetHoldings],
  );

  const connect = useCallback(
    async (url: string | null, opts: { confirmed?: boolean } = {}) => {
      const c = url ? parseConnectUrl(url) : null;
      if (!c) return false;
      // A link can arrive from anywhere, and it used to replace whatever was
      // connected — which now means silently throwing away a wallet-backed
      // Seeker session. Ask first.
      const current = connRef.current;
      if (current?.seeker && !opts.confirmed) {
        return await new Promise<boolean>((resolve) => {
          Alert.alert("Replace your Seeker session?", "This link switches the app to a tester access code and signs out your Seeker wallet session. You can sign in with Seeker again afterwards.", [
            { text: "Keep Seeker session", style: "cancel", onPress: () => resolve(false) },
            { text: "Replace", style: "destructive", onPress: () => void applyConnection(c).then(resolve) },
          ]);
        });
      }
      return applyConnection(c);
    },
    [applyConnection],
  );

  const [signingIn, setSigningIn] = useState(false);
  const [signInNote, setSignInNote] = useState<string | null>(null);
  const seekerSignIn = useCallback(async () => {
    setSigningIn(true);
    setSignInNote(null);
    try {
      const r = await signInWithSeeker();
      if (!r.ok) {
        if (r.reason !== "cancelled") setSignInNote(FAILURE_TEXT[r.reason]);
        return;
      }
      const s = r.session;
      const c: Connection = {
        token: s.token,
        api: s.api,
        seeker: { wallet: s.wallet, skr: s.skr, memberNumber: s.memberNumber, trialEndsAt: s.trialEndsAt, sessionExpiresAt: s.sessionExpiresAt, signedInAt: s.signedInAt },
      };
      // A fresh sign-in starts with holdings off (the desk withdraws consent
      // on every sign-in), and the offer is asked again.
      resetHoldings();
      setHoldingsAsked(null);
      await saveHoldingsAsked("");
      await saveConnection(c);
      connRef.current = c;
      setConn(c);
      applyNav(ROOT_NAV);
      await refresh();
      void syncHoldings();
    } finally {
      setSigningIn(false);
    }
  }, [refresh, resetHoldings, syncHoldings]);

  useEffect(() => {
    (async () => {
      const loaded = await loadState();
      stateRef.current = loaded;
      setState(loaded);
      const c = await loadConnection();
      connRef.current = c;
      setConn(c);
      setHoldingsAsked((await loadHoldingsAsked()) || null);
      if (c) {
        const cached = parseBoard(await loadCachedBoard(), Date.now());
        if (cached && cached.environment === "staging") setBoard(cached);
      }
      setPermission(await currentPermission());
      await ensureChannel();
      const launchId = eventIdFrom(Notifications.getLastNotificationResponse());
      if (launchId) {
        pendingOpen.current = launchId;
        Notifications.clearLastNotificationResponse();
      }
      const initial = await Linking.getInitialURL();
      if (initial && parseConnectUrl(initial)) await connect(initial);
      else await refresh();
      setReady(true);
      void syncHoldings();
    })();
    const notif = Notifications.addNotificationResponseReceivedListener((response) => {
      const id = eventIdFrom(response);
      if (id) applyNav(openNotification(navRef.current, id));
    });
    const link = Linking.addEventListener("url", ({ url }) => void connect(url));
    const appSub = AppState.addEventListener("change", (s) => {
      if (s === "active") {
        void refresh();
        void syncHoldings();
      }
    });
    return () => {
      notif.remove();
      link.remove();
      appSub.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!ready) return;
    const id = setInterval(() => {
      if (AppState.currentState === "active") void refresh();
      else setNow(Date.now());
    }, POLL_MS);
    const tick = setInterval(() => setNow(Date.now()), 15_000);
    return () => {
      clearInterval(id);
      clearInterval(tick);
    };
  }, [ready, refresh]);

  useEffect(() => {
    if (ready && pendingOpen.current) {
      applyNav(openNotification(navRef.current, pendingOpen.current));
      pendingOpen.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  // Android back closes the innermost view first; only the root Position
  // page lets the system handle it. Modals (the holdings offer) handle their
  // own onRequestClose before this runs.
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      const next = backStep(navRef.current);
      if (!next) return false;
      applyNav(next);
      return true;
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [page, secondary, detailId, openEventId, holding, reviewOpen]);

  // After every commit, report the visible destination. A changed destination
  // that did not come from a tab press gets its heading focused once laid out.
  useEffect(() => {
    if (ready) focus.observe(focusTargetOf(navRef.current));
  });

  const watching = useCallback((id: string) => state.watchlist.some((w) => w.instrumentId === id), [state.watchlist]);
  const toggleWatch = (i: Instrument) => {
    const s = stateRef.current;
    commit(
      s.watchlist.some((w) => w.instrumentId === i.id)
        ? { ...s, watchlist: s.watchlist.filter((w) => w.instrumentId !== i.id) }
        : { ...s, watchlist: [...s.watchlist, { instrumentId: i.id, symbol: i.symbol, addedAt: new Date().toISOString() }] },
    );
  };

  const armRule = async (i: Instrument, direction: "above" | "below", threshold: number) => {
    const rule: AlertRule = {
      id: `r${Date.now().toString(36)}`,
      instrumentId: i.id,
      symbol: i.symbol,
      direction,
      threshold,
      createdAt: new Date().toISOString(),
    };
    const s = stateRef.current;
    const watchlist = s.watchlist.some((w) => w.instrumentId === i.id)
      ? s.watchlist
      : [...s.watchlist, { instrumentId: i.id, symbol: i.symbol, addedAt: rule.createdAt }];
    commit({ ...s, watchlist, rules: [rule, ...s.rules] });
    setPermission(await requestPermission());
  };

  const removeRule = (id: string) => {
    const s = stateRef.current;
    const ruleStates = { ...s.ruleStates };
    delete ruleStates[id];
    commit({ ...s, rules: s.rules.filter((r) => r.id !== id), ruleStates });
  };

  const simulate = async (rule: AlertRule) => {
    const nowMs = Date.now();
    let ruleState: RuleState = {};
    const s = stateRef.current;
    let inbox = s.inbox;
    const fired: InboxEvent[] = [];
    for (const o of buildDemoCross(rule, nowMs)) {
      const evalNow = Math.max(nowMs, o.observedAtMs);
      const r = evaluateRule(rule, ruleState, o, evalNow);
      ruleState = r.state;
      if (r.event) {
        const added = addToInbox(inbox, r.event, evalNow);
        inbox = added.inbox;
        if (added.notify) fired.push(r.event);
      }
    }
    // Simulated samples never replace the rule's live baseline.
    commit({ ...s, inbox });
    const perm = await currentPermission();
    setPermission(perm);
    if (perm === "granted") for (const e of fired) await notifyEvent(e);
  };

  const disconnect = async () => {
    const c = connRef.current;
    // Ends the session on the desk, which also turns holdings off there. Not
    // awaited: the phone forgets the session at once, even offline.
    if (c?.seeker) void signOutSeeker(c);
    await clearConnection();
    connRef.current = null;
    setConn(null);
    setFetchNote(null);
    resetHoldings();
    setHoldingsAsked(null);
    setBoard(parseBoard(demoBoard(Date.now()), Date.now()));
  };

  const detail = useMemo(() => board?.instruments.find((i) => i.id === detailId) ?? null, [board, detailId]);
  const openEvent = useMemo(() => state.inbox.find((e) => e.id === openEventId) ?? null, [state.inbox, openEventId]);
  const reviewShown = reviewOpen && !!shownReview(review);
  navRef.current = { page, secondary, detailId: detail ? detail.id : null, eventId: secondary === "alerts" && openEvent ? openEvent.id : null, holdingOpen: !!holding, reviewOpen: reviewShown };

  if (!ready) {
    return (
      <View style={[styles.root, safeChrome(insets)]}>
        <Text style={[t.label, { margin: 24, marginTop: 64 }]}>Loading…</Text>
      </View>
    );
  }

  const live = !!conn && board?.environment === "staging";
  const stale = live && board ? boardFreshness(board, now) === "stale" : false;
  const pill = !live
    ? { text: "DEMO DATA · NOT CONNECTED", color: colors.warn }
    : stale
      ? { text: `STAGING · BOARD ${ago(board!.generatedAtMs, now).toUpperCase()}`, color: colors.warn }
      : conn?.seeker
        ? { text: `SEEKER ACCESS · ${daysLeft(conn.seeker.trialEndsAt, now)}D LEFT`, color: colors.good }
        : { text: "STAGING · LIVE SOURCES", color: colors.good };

  const onPrimary = secondary === null && !holding && !reviewShown && !detail;
  const open = (screen: SecondaryScreen) => applyNav(openSecondary(navRef.current, screen));
  /** Tab presses keep screen-reader focus on the tab, as in the Brief. */
  const selectTab = (p: PrimaryPage) => {
    const next = goPrimary(navRef.current, p);
    focus.tab(focusTargetOf(next));
    applyNav(next);
  };
  const counts = { moves: board?.moves.length ?? 0, alerts: state.inbox.length };

  return (
    <FocusContext.Provider value={focus}>
      <View style={[styles.root, safeChrome(insets)]}>
        <StatusBar style="dark" />
        <View style={styles.header}>
          <View style={styles.brandRow}>
            <IrisMark />
            <Text style={styles.brand} accessibilityRole="header">
              IRIS
            </Text>
          </View>
          <View style={styles.headerRight}>
            <View style={[styles.pill, { borderColor: pill.color }]}>
              <Text style={[styles.pillText, { color: pill.color }]}>{pill.text}</Text>
            </View>
            <Pressable onPress={() => open("account")} accessibilityRole="button" accessibilityLabel="Account and access" accessibilityState={{ selected: secondary === "account" }} style={styles.accountButton}>
              <BriefIcon name="account" color={secondary === "account" ? colors.accent : colors.text} size={20} />
            </Pressable>
          </View>
        </View>
        {fetchNote && (
          <View style={styles.banner}>
            <Text style={[t.caption, { color: colors.warn, marginTop: 0 }]}>{fetchNote}</Text>
          </View>
        )}

        <HoldingsOffer
          visible={ready && !!conn?.seeker && shouldOfferHoldings(conn.seeker, holdingsConsent, holdingsAsked)}
          busy={consentBusy}
          note={consentNote}
          onAccept={() => void answerOffer(true)}
          onDecline={() => void answerOffer(false)}
        />

        <ScrollView ref={scrollRef} style={styles.scroll} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          {/* One persistent mount: switching pages or opening a secondary screen
              hides the panel instead of unmounting it, so the scenario, history
              selection and snapshot state survive. */}
          <View style={onPrimary ? null : styles.hidden}>
            <PerpsPanel key={conn?.token ?? "offline-demo"} connection={conn} board={board} now={now} page={page} onNavigate={(p) => applyNav(goPrimary(navRef.current, p))} onAccount={() => applyNav(openSecondary(navRef.current, "account"))} links={<MarketLinks screens={CONTEXT_LINKS} counts={counts} onOpen={open} />} />
          </View>
          {onPrimary ? null : holding ? (
            <HoldingsDetail h={holding.h} now={now} observedAtMs={holding.at} onBack={() => setHolding(null)} />
          ) : reviewShown ? (
            <ReviewScreen report={shownReview(review)!} now={now} busy={review.kind === "loading"} onRun={() => void runReview()} onBack={() => setReviewOpen(false)} />
          ) : detail ? (
            <DetailScreen
              inst={detail}
              board={board!}
              now={now}
              watching={watching(detail.id)}
              rules={state.rules.filter((r) => r.instrumentId === detail.id)}
              permission={permission}
              onBack={() => setDetailId(null)}
              onWatch={() => toggleWatch(detail)}
              onArm={(d, n) => armRule(detail, d, n)}
              onRemoveRule={removeRule}
              onSimulate={simulate}
            />
          ) : secondary ? (
            <View>
              <SecondaryHeader screen={secondary} title={SECONDARY_TITLES[secondary]} back={PAGE_LABEL[page]} onBack={() => applyNav(goPrimary(navRef.current, navRef.current.page))} />
              {secondary === "desk" ? (
                <>
                  {!conn && <SeekerCard busy={signingIn} note={signInNote} onSignIn={seekerSignIn} />}
                  {conn?.seeker && holdingsConsent === true && (
                    <HoldingsCard view={holdings} now={now} onRefresh={() => void loadHoldings()} onOpen={(h, at) => setHolding({ h, at })} />
                  )}
                  {conn?.seeker && (
                    // The card stays when read-only access is off: it says so, and
                    // where to turn it back on, instead of vanishing under the tap.
                    <ReviewCard view={review} now={now} consent={holdingsConsent} onRun={() => void runReview()} onOpen={() => setReviewOpen(true)} />
                  )}
                  <DeskScreen board={board} now={now} live={live} watchIds={state.watchlist.map((w) => w.instrumentId)} onOpen={setDetailId} onMoves={() => open("moves")} />
                </>
              ) : secondary === "moves" ? (
                <MovesScreen board={board} now={now} onOpen={setDetailId} />
              ) : secondary === "calendar" ? (
                <CalendarScreen board={board} now={now} />
              ) : secondary === "alerts" ? (
                openEvent ? (
                  <EvidenceScreen event={openEvent} now={now} onBack={() => setOpenEventId(null)} />
                ) : (
                  <AlertsScreen state={state} board={board} now={now} onOpenEvent={setOpenEventId} onOpen={setDetailId} onRemoveRule={removeRule} onSimulate={simulate} />
                )
              ) : (
                <>
                  <Text style={[t.caption, { marginBottom: 6 }]}>Connection, sign-in, refresh and read-only access (formerly the More tab).</Text>
                  {!conn && <SeekerCard busy={signingIn} note={signInNote} onSignIn={seekerSignIn} />}
                  <MoreScreen
                    conn={conn}
                    board={board}
                    now={now}
                    onConnect={connect}
                    onDisconnect={disconnect}
                    onRefresh={refresh}
                    signingIn={signingIn}
                    signInNote={signInNote}
                    onSeekerSignIn={seekerSignIn}
                    holdingsConsent={holdingsConsent}
                    consentBusy={consentBusy}
                    consentNote={consentNote}
                    onHoldings={(on) => void turnHoldings(on)}
                  />
                  <Text style={[t.kicker, styles.section]}>MARKET & ALERTS</Text>
                  <MarketLinks screens={ACCOUNT_LINKS} counts={counts} onOpen={open} />
                </>
              )}
            </View>
          ) : null}
        </ScrollView>

        <View style={styles.nav} accessibilityRole="tablist">
          {primaryNav(page, secondary).map((item) => (
            <Pressable
              key={item.id}
              accessibilityRole="tab"
              accessibilityLabel={item.accessibilityLabel}
              accessibilityState={{ selected: item.selected }}
              onPress={() => selectTab(item.id)}
              style={styles.navItem}
            >
              <BriefIcon name={item.icon} color={item.selected ? colors.accent : colors.muted} size={17} />
              <Text numberOfLines={1} style={[styles.navText, item.selected && styles.navTextOn]}>
                {item.label}
              </Text>
              {item.selected && <View style={styles.navDot} />}
            </Pressable>
          ))}
        </View>
      </View>
    </FocusContext.Provider>
  );
}

// ---------------------------------------------------------------- Brief chrome

const LINK_DETAIL: Record<SecondaryScreen, string> = {
  desk: "Search, watchlist, holdings and trader review",
  moves: "Why did it move? Context for outsized moves",
  calendar: "Release schedule and recent filings",
  alerts: "Armed alerts, inbox and notification evidence",
  account: "Connection, sign-in and read-only access",
};

function MarketLinks({ screens, counts, onOpen }: { screens: readonly SecondaryScreen[]; counts: { moves: number; alerts: number }; onOpen: (s: SecondaryScreen) => void }) {
  return (
    <View>
      {screens.map((sc) => {
        const n = sc === "moves" ? counts.moves : sc === "alerts" ? counts.alerts : 0;
        const title = `${SECONDARY_TITLES[sc]}${n ? ` · ${n}` : ""}`;
        return (
          <Pressable key={sc} onPress={() => onOpen(sc)} accessibilityRole="button" accessibilityLabel={`${title}. ${LINK_DETAIL[sc]}`} style={styles.marketLink}>
            <View style={{ flex: 1, paddingRight: 8 }}>
              <Text style={styles.sym}>{title}</Text>
              <Text style={styles.name}>{LINK_DETAIL[sc]}</Text>
            </View>
            <Text style={{ color: colors.muted, fontSize: 18 }}>→</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function SecondaryHeader({ screen, title, back, onBack }: { screen: SecondaryScreen; title: string; back: string; onBack: () => void }) {
  const focus = useContext(FocusContext);
  return (
    <View style={{ marginBottom: 6 }}>
      <Back label={`← ${back}`} onPress={onBack} />
      <Text style={styles.screenTitle} accessibilityRole="header" ref={focus.ref(`screen:${screen}`)} onLayout={focus.layout(`screen:${screen}`)}>
        {title}
      </Text>
    </View>
  );
}

// ---------------------------------------------------------------- Desk

function DeskScreen(props: { board: Board | null; now: number; live: boolean; watchIds: string[]; onOpen: (id: string) => void; onMoves: () => void }) {
  const { board, now } = props;
  const [q, setQ] = useState("");
  if (!board) return <Empty text="No board yet. Pull a fresh one from Account." />;
  const results = q ? searchInstruments(board.instruments, q) : [];
  const watch = props.watchIds.map((id) => board.instruments.find((i) => i.id === id)).filter((i): i is Instrument => !!i);
  const top = board.moves[0];
  return (
    <View>
      <TextInput
        value={q}
        onChangeText={setQ}
        placeholder="Search: SOL, 10Y, EUR, CPI, Fed…"
        placeholderTextColor={colors.muted}
        style={styles.search}
        autoCapitalize="characters"
        autoCorrect={false}
        accessibilityLabel="Search the desk"
      />
      {q ? (
        <View style={styles.card}>
          {results.length === 0 ? <Text style={t.body}>Nothing on the desk matches “{q}”.</Text> : results.map((i) => <Row key={i.id} i={i} now={now} onPress={() => props.onOpen(i.id)} />)}
        </View>
      ) : (
        <>
          <Text style={[t.caption, { marginTop: 10 }]}>
            {props.live ? `Board assembled ${ago(board.generatedAtMs, now)} from ${board.sources.filter((s) => s.ok).length} of ${board.sources.length} sources.` : "Demo board generated on this phone. Connect a tester link in Account for live sources."}
          </Text>
          {top && (
            <Pressable onPress={props.onMoves} style={[styles.card, styles.moveTeaser]} accessibilityRole="button">
              <Text style={t.kicker}>WHY DID IT MOVE?</Text>
              <Text style={[t.h3, { marginTop: 6 }]}>{top.headline}</Text>
              <Text style={t.caption}>{top.context[0]?.text}</Text>
              <Text style={[t.caption, { color: colors.accent, marginTop: 8 }]}>
                {props.board!.moves.length > 1 ? `See all ${props.board!.moves.length} moves ›` : "See the context ›"}
              </Text>
            </Pressable>
          )}
          {watch.length > 0 && (
            <>
              <Text style={[t.kicker, styles.section]}>YOUR WATCHLIST</Text>
              <View style={styles.card}>{watch.map((i) => <Row key={i.id} i={i} now={now} onPress={() => props.onOpen(i.id)} />)}</View>
            </>
          )}
          {GROUPS.map(({ id, title }) => {
            const rows = board.instruments.filter((i) => i.group === id);
            if (!rows.length) return null;
            return (
              <View key={id}>
                <Text style={[t.kicker, styles.section]}>{title}</Text>
                <View style={styles.card}>{rows.map((i) => <Row key={i.id} i={i} now={now} onPress={() => props.onOpen(i.id)} />)}</View>
              </View>
            );
          })}
          <Text style={[t.caption, { marginTop: 14 }]}>Stocks, futures and real-time FX arrive when Iris licenses that data. Not financial advice.</Text>
        </>
      )}
    </View>
  );
}

function Row({ i, now, onPress }: { i: Instrument; now: number; onPress: () => void }) {
  const ch = headlineChange(i);
  const f = instrumentFreshness(i, now);
  const color = ch.n === null || ch.n === 0 ? colors.muted : ch.n > 0 ? colors.good : colors.bad;
  return (
    <Pressable onPress={onPress} style={styles.row} accessibilityRole="button" accessibilityLabel={`${i.symbol} ${value(i)} ${ch.text}`}>
      <View style={{ flex: 1, paddingRight: 8 }}>
        <Text style={styles.sym} numberOfLines={1}>
          {i.symbol}
          {f === "stale" ? <Text style={{ color: colors.warn }}> · stale</Text> : null}
        </Text>
        <Text style={styles.name} numberOfLines={1}>
          {i.group === "odds" ? i.note ?? i.name : i.name}
        </Text>
      </View>
      <View style={{ alignItems: "flex-end" }}>
        <Text style={styles.val}>{value(i)}</Text>
        <Text style={[styles.chg, { color }]}>
          {ch.text} <Text style={{ color: colors.muted }}>{ch.label}</Text>
        </Text>
      </View>
    </Pressable>
  );
}

// ---------------------------------------------------------------- Detail

function DetailScreen(props: {
  inst: Instrument;
  board: Board;
  now: number;
  watching: boolean;
  rules: AlertRule[];
  permission: Permission;
  onBack: () => void;
  onWatch: () => void;
  onArm: (d: "above" | "below", n: number) => void;
  onRemoveRule: (id: string) => void;
  onSimulate: (r: AlertRule) => void;
}) {
  const { inst: i, now } = props;
  const f = instrumentFreshness(i, now);
  const canAlert = i.unit === "usd";
  const [direction, setDirection] = useState<"above" | "below">("above");
  const [text, setText] = useState(canAlert ? suggest(i.value) : "");
  const threshold = Number(text);
  const valid = text.trim() !== "" && Number.isFinite(threshold) && threshold > 0;
  const move = props.board.moves.find((m) => m.instrumentId === i.id);
  const focus = useContext(FocusContext);
  return (
    <View>
      <Back label="← Back" onPress={props.onBack} />
      <View style={styles.card}>
        <View style={styles.rowBetween}>
          <Text style={t.h2} accessibilityRole="header" ref={focus.ref("detail")} onLayout={focus.layout("detail")}>{i.symbol}</Text>
          <Badge f={f} />
        </View>
        <Text style={t.caption}>{i.name}</Text>
        <Text style={styles.bigValue}>{value(i)}</Text>
        <View style={styles.statRow}>
          {i.cadence === "realtime" ? (
            <>
              <Stat label="1h" value={i.changeKind === "pts" ? signed(i.change.h1, 1, " pts") : signed(i.change.h1, 2, "%")} />
              <Stat label="24h" value={i.changeKind === "pts" ? signed(i.change.h24, 1, " pts") : signed(i.change.h24, 2, "%")} />
              {i.market && <Stat label={i.group === "odds" ? "24h volume" : "Liquidity"} value={compactUsd(i.group === "odds" ? i.market.volume24hUsd : i.market.liquidityUsd)} />}
            </>
          ) : (
            <Stat label={headlineChange(i).label} value={headlineChange(i).text} />
          )}
        </View>
        {i.market && i.group === "crypto" && (
          <View style={styles.statRow}>
            <Stat label="24h volume" value={compactUsd(i.market.volume24hUsd)} />
            <Stat label="Buys / sells 1h" value={i.market.buys1h === null || i.market.sells1h === null ? DASH : `${i.market.buys1h} / ${i.market.sells1h}`} />
          </View>
        )}
        <Field label={i.cadence === "realtime" ? "Observed" : "Value for"} value={asOfLabel(i)} />
        <Field label="Source" value={`${SOURCE_NAMES[i.source] ?? i.source}${i.derived ? " · derived by Iris" : ""}`} />
        {i.note && <Text style={[t.caption, { marginTop: 8 }]}>{i.note}</Text>}
        <View style={styles.buttonRow}>
          <Button label={props.watching ? "On your watchlist" : "Add to watchlist"} onPress={props.onWatch} kind={props.watching ? "ghost" : "primary"} />
          {i.source !== "fixture" && <Button label="Open source" onPress={() => void Linking.openURL(i.sourceUrl)} kind="ghost" />}
        </View>
      </View>

      {move && <MoveCardView m={move} now={now} />}

      {canAlert ? (
        <>
          <Text style={[t.kicker, styles.section]}>PRICE ALERT</Text>
          <View style={styles.card}>
            <View style={styles.segment} accessibilityRole="radiogroup">
              {(["above", "below"] as const).map((d) => (
                <Pressable key={d} onPress={() => setDirection(d)} accessibilityRole="radio" accessibilityState={{ checked: direction === d }} style={[styles.segmentItem, direction === d && styles.segmentActive]}>
                  <Text style={[styles.segmentText, direction === d && styles.segmentTextActive]}>Crosses {d}</Text>
                </Pressable>
              ))}
            </View>
            <TextInput value={text} onChangeText={setText} keyboardType="decimal-pad" accessibilityLabel="Alert price in US dollars" style={styles.input} placeholder="Price in USD" placeholderTextColor={colors.muted} />
            <View style={styles.buttonRow}>
              <Button label="Set alert" onPress={() => valid && props.onArm(direction, threshold)} disabled={!valid} />
            </View>
            {props.permission === "denied" && <Text style={[t.caption, { color: colors.warn, marginTop: 8 }]}>Notifications are off for Iris. Alerts still land in the Alerts inbox.</Text>}
            <Text style={[t.caption, { marginTop: 8 }]}>Checked each time the app pulls a new board while open. Background alerts need the Iris alert server, which comes later.</Text>
          </View>
          {props.rules.map((r) => (
            <RuleCard key={r.id} r={r} onRemove={() => props.onRemoveRule(r.id)} onSimulate={() => props.onSimulate(r)} />
          ))}
        </>
      ) : null}
    </View>
  );
}

function suggest(v: number): string {
  const up = v * 1.02;
  if (up >= 100) return String(Math.round(up));
  if (up >= 1) return up.toFixed(2);
  return up.toPrecision(3);
}

// ---------------------------------------------------------------- Moves

function MovesScreen({ board, now, onOpen }: { board: Board | null; now: number; onOpen: (id: string) => void }) {
  return (
    <View>
      <Text style={t.kicker}>WHY DID IT MOVE?</Text>
      <Text style={[t.caption, { marginTop: 6 }]}>
        When a tracked token moves more than 3% in an hour or 8% in a day, Iris lists what it could see in the same window. Rules, not AI. Context, not causes.
      </Text>
      {!board?.moves.length ? (
        <Empty text="No outsized moves on the board right now." />
      ) : (
        board.moves.map((m) => (
          <View key={m.id}>
            <MoveCardView m={m} now={now} />
            <Pressable onPress={() => onOpen(m.instrumentId)} style={{ minHeight: 40, justifyContent: "center" }}>
              <Text style={[t.caption, { color: colors.accent }]}>Open {m.symbol} ›</Text>
            </Pressable>
          </View>
        ))
      )}
    </View>
  );
}

function MoveCardView({ m, now }: { m: MoveCard; now: number }) {
  const up = m.movePct > 0;
  return (
    <View style={[styles.card, { borderLeftWidth: 3, borderLeftColor: up ? colors.good : colors.bad }]}>
      <Text style={t.h3}>{m.headline}</Text>
      <Text style={t.caption}>Observed {ago(Date.parse(m.observedAt), now)} · {m.window} window</Text>
      {m.context.map((c, idx) => (
        <View key={idx} style={styles.ctx}>
          <Text style={styles.ctxKind}>{c.kind.toUpperCase()}</Text>
          <Text style={t.body2}>{c.text}</Text>
          <Text style={t.caption}>
            {SOURCE_NAMES[c.source] ?? c.source}
            {c.at ? ` · ${utc(c.at)}` : ""}
            {c.sourceUrl ? (
              <Text style={{ color: colors.accent }} onPress={() => void Linking.openURL(c.sourceUrl!)}>
                {"  "}source ›
              </Text>
            ) : null}
          </Text>
        </View>
      ))}
      <Text style={[t.caption, { color: colors.warn, marginTop: 10 }]}>{m.caveat}</Text>
    </View>
  );
}

// ---------------------------------------------------------------- Calendar

function CalendarScreen({ board, now }: { board: Board | null; now: number }) {
  const events = board?.calendar ?? [];
  const filings = board?.filings ?? [];
  return (
    <View>
      <Text style={t.kicker}>MARKET CALENDAR</Text>
      {events.length === 0 ? (
        <Empty text="No upcoming releases on the board." />
      ) : (
        <View style={styles.card}>
          {events.map((e) => (
            <View key={e.id} style={styles.row}>
              <View style={{ flex: 1, paddingRight: 8 }}>
                <Text style={styles.sym}>{e.title}</Text>
                <Text style={styles.name}>{easternLabel(e.at)}</Text>
              </View>
              <Text style={[styles.chg, { color: Date.parse(e.at) - now < 86400_000 ? colors.warn : colors.text }]}>{until(Date.parse(e.at), now)}</Text>
            </View>
          ))}
        </View>
      )}
      <Text style={[t.caption, { marginTop: 6 }]}>Release times from the BLS schedule and the Federal Reserve FOMC calendar.</Text>

      <Text style={[t.kicker, styles.section]}>RECENT FILINGS · CRYPTO-EXPOSED COMPANIES</Text>
      {filings.length === 0 ? (
        <Empty text="No recent 8-K filings from tracked companies." />
      ) : (
        <View style={styles.card}>
          {filings.slice(0, 8).map((f) => (
            <Pressable key={f.id} style={styles.row} onPress={() => void Linking.openURL(f.url)} accessibilityRole="link">
              <View style={{ flex: 1, paddingRight: 8 }}>
                <Text style={styles.sym}>
                  {f.ticker} · {f.form}
                </Text>
                <Text style={styles.name} numberOfLines={1}>
                  {f.items || f.company}
                </Text>
              </View>
              <Text style={[styles.chg, { color: colors.muted }]}>{ago(Date.parse(f.filedAt), now)}</Text>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

// ---------------------------------------------------------------- Alerts

function AlertsScreen(props: {
  state: PersistedState;
  board: Board | null;
  now: number;
  onOpenEvent: (id: string) => void;
  onOpen: (id: string) => void;
  onRemoveRule: (id: string) => void;
  onSimulate: (r: AlertRule) => void;
}) {
  const { state, now } = props;
  return (
    <View>
      <Text style={t.kicker}>ARMED ALERTS</Text>
      {state.rules.length === 0 ? (
        <Empty text="No alerts yet. Open any crypto price on the Desk to set one." />
      ) : (
        state.rules.map((r) => <RuleCard key={r.id} r={r} onRemove={() => props.onRemoveRule(r.id)} onSimulate={() => props.onSimulate(r)} onOpen={() => props.onOpen(r.instrumentId)} />)
      )}
      <Text style={[t.kicker, styles.section]}>INBOX</Text>
      {state.inbox.length === 0 ? (
        <Empty text="Every alert lands here with its evidence." />
      ) : (
        state.inbox.map((e) => (
          <Pressable key={e.id} onPress={() => props.onOpenEvent(e.id)} accessibilityRole="button" style={styles.card}>
            <Text style={t.body}>
              {e.symbol} crossed {e.direction} {price(e.threshold)}
            </Text>
            <Text style={t.caption}>
              {price(e.observedValue)} · {ago(Date.parse(e.observedAt), now)} · {e.source === "fixture" ? "demo data" : SOURCE_NAMES[e.source] ?? e.source} · tap for evidence
            </Text>
          </Pressable>
        ))
      )}
    </View>
  );
}

function RuleCard({ r, onRemove, onSimulate, onOpen }: { r: AlertRule; onRemove: () => void; onSimulate: () => void; onOpen?: () => void }) {
  return (
    <View style={styles.card}>
      <Text style={t.body}>
        {r.symbol} crosses {r.direction} {price(r.threshold)}
      </Text>
      <Text style={t.caption}>Set {utc(r.createdAt)}</Text>
      <View style={styles.buttonRow}>
        <Button label="Simulate a cross" onPress={onSimulate} kind="ghost" />
        {onOpen && <Button label="Open" onPress={onOpen} kind="ghost" />}
        <Button label="Delete" onPress={onRemove} kind="ghost" />
      </View>
    </View>
  );
}

function EvidenceScreen({ event, now, onBack }: { event: InboxEvent; now: number; onBack: () => void }) {
  const focus = useContext(FocusContext);
  return (
    <View>
      <Back label="← All alerts" onPress={onBack} />
      <Text style={t.kicker}>EVIDENCE</Text>
      <View style={styles.card}>
        <Text style={t.h2} accessibilityRole="header" ref={focus.ref("evidence")} onLayout={focus.layout("evidence")}>
          {event.symbol} crossed {event.direction} {price(event.threshold)}
        </Text>
        {event.source === "fixture" && <Text style={[t.caption, { color: colors.warn, marginTop: 6 }]}>Simulated with demo data. Not a market event.</Text>}
        <Field label="Your threshold" value={`${event.direction} ${price(event.threshold)}`} />
        <Field label="Before" value={`${price(event.previousValue)} at ${utc(event.previousObservedAt)}`} />
        <Field label="Crossing observation" value={`${price(event.observedValue)} at ${utc(event.observedAt)}`} />
        <Field label="Age" value={ago(Date.parse(event.observedAt), now)} />
        <Field label="Source" value={event.source === "fixture" ? "Demo fixture" : SOURCE_NAMES[event.source] ?? event.source} />
        <Field label="Observation ID" value={event.observationId} mono />
        <Field label="Alert ID" value={event.id} mono />
      </View>
      <Text style={[t.caption, { marginTop: 8 }]}>Iris fires only when two ordered, fresh samples taken after you set the alert straddle your threshold.</Text>
    </View>
  );
}

// ---------------------------------------------------------------- Seeker

function SeekerCard(props: { busy: boolean; note: string | null; onSignIn: () => void }) {
  return (
    <View style={[styles.card, styles.seekerCard]}>
      <Text style={[t.kicker, { color: colors.accent }]}>SEEKER EXCLUSIVE</Text>
      <Text style={[t.body, { marginTop: 6 }]}>Seeker owners get the full Iris desk free during early access. Sign in with the wallet that came with your phone.</Text>
      <Text style={[t.caption, { marginTop: 6 }]}>Your wallet signs a one-time message to prove it holds a Seeker Genesis Token. It is not a transaction, moves nothing and costs nothing.</Text>
      <View style={styles.buttonRow}>
        <Button label={props.busy ? "Waiting for wallet…" : "Sign in with Seeker"} disabled={props.busy} onPress={props.onSignIn} />
      </View>
      {props.note && <Text style={[t.caption, { color: colors.warn }]}>{props.note}</Text>}
    </View>
  );
}

// ---------------------------------------------------------------- More

function MoreScreen(props: {
  conn: Connection | null;
  board: Board | null;
  now: number;
  onConnect: (url: string) => Promise<boolean>;
  onDisconnect: () => void;
  onRefresh: () => void;
  signingIn: boolean;
  signInNote: string | null;
  onSeekerSignIn: () => void;
  holdingsConsent: boolean | null;
  consentBusy: boolean;
  consentNote: string | null;
  onHoldings: (on: boolean) => void;
}) {
  const [link, setLink] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const { board, now } = props;
  return (
    <View>
      <Text style={t.kicker}>CONNECTION</Text>
      <View style={styles.card}>
        {props.conn?.seeker ? (
          <>
            <Text style={t.body}>Signed in with Seeker{props.conn.seeker.skr ? ` as ${props.conn.seeker.skr}` : ""}.</Text>
            <Field label="Wallet" value={shortWallet(props.conn.seeker.wallet)} mono />
            {props.conn.seeker.memberNumber ? <Field label="Seeker Genesis member" value={`#${props.conn.seeker.memberNumber}`} /> : null}
            <Field label="Free access" value={`${daysLeft(props.conn.seeker.trialEndsAt, now)} days left · ends ${utc(props.conn.seeker.trialEndsAt)}`} />
            <Text style={t.caption}>Your session key is stored in Android Keystore on this phone. Iris never asked for a transaction.</Text>
            <View style={styles.buttonRow}>
              <Button label="Refresh now" onPress={props.onRefresh} />
              <Button label="Sign out" onPress={props.onDisconnect} kind="ghost" />
            </View>
            <Field
              label="Read-only access"
              value={props.holdingsConsent === true ? "On · holdings + review" : props.holdingsConsent === false ? "Off" : "Checking…"}
            />
            <Text style={t.caption}>
              {props.holdingsConsent === true
                ? "Iris reads this wallet's public token balances and recent trades when you ask it to, and never stores them. Signing out turns both off."
                : "When on, Iris shows the tokens in this wallet and what kind of trader it is. Read-only; nothing can move."}
            </Text>
            {props.holdingsConsent !== null && (
              <View style={styles.buttonRow}>
                <Button
                  label={props.consentBusy ? "Saving…" : props.holdingsConsent ? "Turn off read-only" : "Turn on read-only"}
                  disabled={props.consentBusy}
                  kind={props.holdingsConsent ? "ghost" : "primary"}
                  onPress={() => props.onHoldings(!props.holdingsConsent)}
                />
              </View>
            )}
            {props.consentNote && <Text style={[t.caption, { color: colors.warn }]}>{props.consentNote}</Text>}
          </>
        ) : props.conn ? (
          <>
            <Text style={t.body}>Connected to the Iris staging desk with a tester code.</Text>
            <Text style={t.caption}>Your tester access code is stored in Android Keystore on this phone.</Text>
            <View style={styles.buttonRow}>
              <Button label="Refresh now" onPress={props.onRefresh} />
              <Button label="Disconnect" onPress={props.onDisconnect} kind="ghost" />
            </View>
            <Text style={[t.body, { marginTop: 14 }]}>Have your Seeker with you? Switch to Seeker access — it lasts longer than a tester code.</Text>
            <View style={styles.buttonRow}>
              <Button label={props.signingIn ? "Waiting for wallet…" : "Sign in with Seeker"} disabled={props.signingIn} onPress={props.onSeekerSignIn} />
            </View>
            {props.signInNote && <Text style={[t.caption, { color: colors.warn }]}>{props.signInNote}</Text>}
          </>
        ) : (
          <>
            <Text style={t.body}>Seeker owner? Sign in with your Seeker wallet for free early access.</Text>
            <View style={styles.buttonRow}>
              <Button label={props.signingIn ? "Waiting for wallet…" : "Sign in with Seeker"} disabled={props.signingIn} onPress={props.onSeekerSignIn} />
            </View>
            {props.signInNote && <Text style={[t.caption, { color: colors.warn }]}>{props.signInNote}</Text>}
            <Text style={[t.body, { marginTop: 14 }]}>Tester? Open your tester link on this phone, or paste it here.</Text>
            <TextInput value={link} onChangeText={setLink} placeholder="iris://connect?t=…" placeholderTextColor={colors.muted} style={styles.input} autoCapitalize="none" autoCorrect={false} />
            <View style={styles.buttonRow}>
              <Button
                label="Connect"
                disabled={!link.trim()}
                onPress={async () => {
                  setErr((await props.onConnect(link.trim())) ? null : "That isn't a valid Iris tester link.");
                }}
              />
            </View>
            {err && <Text style={[t.caption, { color: colors.warn }]}>{err}</Text>}
          </>
        )}
      </View>

      {board && board.environment === "staging" && (
        <>
          <Text style={[t.kicker, styles.section]}>SOURCE HEALTH</Text>
          <View style={styles.card}>
            {board.sources.map((s) => (
              <View key={s.source} style={styles.row}>
                <Text style={[styles.sym, { flex: 1 }]}>{SOURCE_NAMES[s.source] ?? s.source}</Text>
                <Text style={[styles.chg, { color: s.ok ? colors.good : colors.warn }]}>{s.ok ? (s.observedAt ? `ok · ${ago(Date.parse(s.observedAt), now)}` : "ok") : `retrying · ${s.error ?? "error"}`}</Text>
              </View>
            ))}
          </View>
        </>
      )}

      <Text style={[t.kicker, styles.section]}>ABOUT THIS BUILD</Text>
      <View style={styles.card}>
        <Text style={t.body}>Private Iris staging build for Solana Mobile Seeker. It talks only to the Iris staging desk. Seeker sign-in asks your wallet to sign a message, never a transaction. No trading, no tokens.</Text>
        <Text style={[t.caption, { marginTop: 8 }]}>Watchlist, alerts and inbox stay on this phone. Not financial advice. Not for distribution.</Text>
      </View>
      <Text style={[t.kicker, styles.section]}>DATA SOURCES</Text>
      <View style={styles.card}>
        {(board?.attribution ?? []).map((a, idx) => (
          <Text key={idx} style={[t.caption, { marginTop: idx ? 6 : 0 }]}>
            {a}
          </Text>
        ))}
        <Text style={[t.caption, { marginTop: 8 }]}>FRED® API terms do not apply: Iris does not use FRED.</Text>
      </View>
      <Text style={[t.kicker, styles.section]}>COMING LATER</Text>
      <View style={styles.card}>
        <Text style={t.body}>USD profit and loss, licensed stocks and real-time FX, background alerts from the Iris alert server, and Iris Garden Petals.</Text>
      </View>
    </View>
  );
}

// ---------------------------------------------------------------- bits

function Badge({ f }: { f: "fresh" | "published" | "stale" }) {
  const color = f === "fresh" ? colors.good : f === "published" ? colors.accent : colors.warn;
  const label = f === "fresh" ? "Fresh" : f === "published" ? "Latest published" : "Stale";
  return (
    <View style={[styles.badge, { borderColor: color }]}>
      <Text style={[styles.badgeText, { color }]}>{label}</Text>
    </View>
  );
}

function Empty({ text }: { text: string }) {
  return (
    <View style={styles.card}>
      <Text style={t.body}>{text}</Text>
    </View>
  );
}

function Back({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={{ minHeight: 44, justifyContent: "center" }}>
      <Text style={[t.body, { color: colors.accent }]}>{label}</Text>
    </Pressable>
  );
}

function Stat({ label, value: v }: { label: string; value: string }) {
  return (
    <View style={styles.stat}>
      <Text style={t.caption}>{label}</Text>
      <Text style={t.body}>{v}</Text>
    </View>
  );
}

function Field({ label, value: v, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <View style={styles.field}>
      <Text style={t.caption}>{label}</Text>
      <Text style={[t.body, mono && styles.mono]} selectable>
        {v}
      </Text>
    </View>
  );
}

function Button({ label, onPress, disabled, kind = "primary" }: { label: string; onPress: () => void; disabled?: boolean; kind?: "primary" | "ghost" }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      style={({ pressed }) => [styles.button, kind === "ghost" && styles.buttonGhost, disabled && styles.buttonDisabled, pressed && { opacity: 0.75 }]}
    >
      <Text style={[styles.buttonText, kind === "ghost" && { color: colors.accent }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  seekerCard: { borderColor: colors.accent, marginTop: 0, marginBottom: 12 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, paddingHorizontal: 16, paddingTop: CHROME.headerTop, paddingBottom: CHROME.headerBottom, borderBottomWidth: 1, borderBottomColor: colors.border },
  brandRow: { flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0 },
  brand: { color: colors.text, fontSize: 20, fontWeight: "700", letterSpacing: 1.5 },
  headerRight: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 6, flexShrink: 1 },
  pill: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 3, flexShrink: 1 },
  pillText: { fontSize: 10, fontWeight: "700", letterSpacing: 0.6 },
  accountButton: { width: CHROME.accountTarget, height: CHROME.accountTarget, alignItems: "center", justifyContent: "center" },
  banner: { marginHorizontal: 16, marginTop: 8, padding: 10, borderRadius: 6, borderWidth: 1, borderColor: colors.warn, backgroundColor: colors.warnSoft },
  scroll: { flex: 1 },
  body: { paddingHorizontal: 16, paddingTop: 0, paddingBottom: 32 },
  hidden: { display: "none" },
  screenTitle: { fontFamily: "serif", color: colors.text, fontSize: 28, lineHeight: 34, fontWeight: "500", letterSpacing: -0.8, marginTop: 2 },
  marketLink: { flexDirection: "row", alignItems: "center", minHeight: 56, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  search: { borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, borderRadius: 12, color: colors.text, fontSize: 16, paddingHorizontal: 14, minHeight: 48 },
  section: { marginTop: 22 },
  card: { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1, borderRadius: 14, padding: 14, marginTop: 10 },
  moveTeaser: { borderColor: colors.accent },
  row: { flexDirection: "row", alignItems: "center", minHeight: 52, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  rowBetween: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  sym: { color: colors.text, fontSize: 15, fontWeight: "700" },
  name: { color: colors.muted, fontSize: 12, marginTop: 2 },
  val: { color: colors.text, fontSize: 15, fontWeight: "600", fontVariant: ["tabular-nums"] },
  chg: { fontSize: 12, fontWeight: "600", marginTop: 2, fontVariant: ["tabular-nums"] },
  bigValue: { color: colors.text, fontSize: 38, fontWeight: "700", marginTop: 6, marginBottom: 8, fontVariant: ["tabular-nums"] },
  statRow: { flexDirection: "row", marginBottom: 8 },
  stat: { flex: 1 },
  badge: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 2 },
  badgeText: { fontSize: 12, fontWeight: "600" },
  ctx: { marginTop: 12, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  ctxKind: { color: colors.accent, fontSize: 10, fontWeight: "800", letterSpacing: 1.5, marginBottom: 3 },
  buttonRow: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 14 },
  button: { backgroundColor: colors.accent, borderRadius: 10, paddingHorizontal: 16, paddingVertical: 11, minHeight: 44, justifyContent: "center" },
  buttonGhost: { backgroundColor: "transparent", borderWidth: 1, borderColor: colors.border },
  buttonDisabled: { opacity: 0.45 },
  buttonText: { color: colors.onAccent, fontWeight: "700", fontSize: 15 },
  segment: { flexDirection: "row", borderWidth: 1, borderColor: colors.border, borderRadius: 10, overflow: "hidden" },
  segmentItem: { flex: 1, paddingVertical: 11, alignItems: "center", minHeight: 44, justifyContent: "center" },
  segmentActive: { backgroundColor: colors.accentSoft },
  segmentText: { color: colors.muted, fontWeight: "600" },
  segmentTextActive: { color: colors.text },
  input: { marginTop: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 10, color: colors.text, fontSize: 17, paddingHorizontal: 14, paddingVertical: 10, minHeight: 48 },
  field: { marginTop: 12 },
  mono: { fontFamily: "monospace", fontSize: 12 },
  nav: { flexDirection: "row", borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.bg, paddingHorizontal: 8, paddingTop: CHROME.navTop, paddingBottom: CHROME.navBottom },
  navItem: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, minHeight: CHROME.navItemMin },
  navText: { color: colors.muted, fontSize: 12, fontWeight: "600" },
  navTextOn: { color: colors.accent },
  navDot: { position: "absolute", bottom: 2, width: 6, height: 6, borderRadius: 3, backgroundColor: colors.accent },
});
