// Screen-reader destination focus for Brief + Cut I, as a pure controller.
// The selected Brief moves focus to the destination heading after every
// in-content navigation (navigate(next, focusHeading)) and leaves it on the
// tab for tab presses. Here headings register a ref and report layout; App
// reports the visible destination after each commit. Timing and the native
// call are injected (App passes setTimeout and AccessibilityInfo), so this
// module imports no React Native and is tested in Node.
import type { NavState, PrimaryPage, SecondaryScreen } from "./briefModel";

export type FocusKey = `page:${PrimaryPage}` | `screen:${SecondaryScreen}` | "detail" | "evidence" | "holding" | "review";
/** key names the heading; id also names the item (detail/evidence), so a
 *  different item is a new destination. */
export interface FocusTarget { key: FocusKey; id: string }
export interface FocusAdapter { focus(node: object): void; announce(text: string): void }
/** Run later; returns a cancel function. */
export type Schedule = (run: () => void, ms: number) => () => void;
export interface FocusController {
  /** Stable callback ref for the heading of `key` (null on unmount). */
  ref(key: FocusKey): (node: object | null) => void;
  /** Stable onLayout handler for the heading of `key`. */
  layout(key: FocusKey): () => void;
  /** Called after every commit with the visible destination. */
  observe(t: FocusTarget): void;
  /** A tab press: keep focus on the tab, cancel any pending move. */
  tab(t: FocusTarget): void;
  /** Announce `text` once when the next navigation arrives at `key`. */
  announceOnArrival(key: FocusKey, text: string): void;
  dispose(): void;
}

/** Deferral after commit so the native view exists before focus is sent. */
export const FOCUS_DELAY_MS = 80;

/** The destination App renders for a navigation state, innermost first
 *  (same priority as App: holding, review, detail, evidence, secondary, page). */
export function focusTargetOf(n: NavState): FocusTarget {
  if (n.holdingOpen) return { key: "holding", id: "holding" };
  if (n.reviewOpen) return { key: "review", id: "review" };
  if (n.detailId !== null) return { key: "detail", id: `detail:${n.detailId}` };
  if (n.eventId !== null) return { key: "evidence", id: `evidence:${n.eventId}` };
  if (n.secondary !== null) return { key: `screen:${n.secondary}`, id: `screen:${n.secondary}` };
  return { key: `page:${n.page}`, id: `page:${n.page}` };
}

const noop = () => {};
/** Default for components rendered outside App's provider: does nothing. */
export const NO_FOCUS: FocusController = { ref: () => noop, layout: () => noop, observe: noop, tab: noop, announceOnArrival: noop, dispose: noop };

export function createFocusController(adapter: FocusAdapter, schedule: Schedule): FocusController {
  const nodes = new Map<FocusKey, object>();
  const laidOut = new WeakSet<object>();
  const refs = new Map<FocusKey, (node: object | null) => void>();
  const layouts = new Map<FocusKey, () => void>();
  let last: FocusTarget | null = null;
  let suppress: string | null = null;
  let pending: { key: FocusKey; id: string; announce: string | null } | null = null;
  let arrival: { key: FocusKey; text: string } | null = null;
  let cancelScheduled: (() => void) | null = null;
  let disposed = false;

  const cancelPending = () => { pending = null; cancelScheduled?.(); cancelScheduled = null; };
  const attempt = () => {
    if (disposed || !pending || last?.id !== pending.id) return; // only the visible destination
    const node = nodes.get(pending.key);
    if (!node || !laidOut.has(node)) return; // wait for the heading's layout
    const announce = pending.announce;
    pending = null;
    adapter.focus(node);
    if (announce) adapter.announce(announce);
  };
  const scheduleAttempt = () => {
    cancelScheduled?.();
    cancelScheduled = schedule(() => { cancelScheduled = null; attempt(); }, FOCUS_DELAY_MS);
  };

  return {
    ref(key) {
      let r = refs.get(key);
      if (!r) {
        r = (node) => {
          if (disposed) return;
          if (node) nodes.set(key, node);
          else nodes.delete(key);
        };
        refs.set(key, r);
      }
      return r;
    },
    layout(key) {
      let l = layouts.get(key);
      if (!l) {
        l = () => {
          const node = nodes.get(key);
          if (disposed || !node) return;
          laidOut.add(node);
          if (pending?.key === key) scheduleAttempt();
        };
        layouts.set(key, l);
      }
      return l;
    },
    observe(t) {
      if (disposed) return;
      if (last === null) { last = t; arrival = null; return; } // launch: no focus move
      if (t.id === last.id) return;
      last = t;
      const announce = arrival?.key === t.key ? arrival.text : null;
      arrival = null;
      cancelPending();
      if (suppress === t.id) { suppress = null; return; }
      suppress = null;
      pending = { key: t.key, id: t.id, announce };
      scheduleAttempt();
    },
    tab(t) {
      if (disposed) return;
      cancelPending();
      arrival = null;
      suppress = t.id;
    },
    announceOnArrival(key, text) {
      if (disposed) return;
      arrival = last?.key === key ? null : { key, text };
    },
    dispose() {
      cancelPending();
      arrival = null;
      nodes.clear();
      disposed = true;
    },
  };
}
