// Presentation-only native layout policy (native QA NQA-01..03). No data,
// reads, consent, storage or arithmetic: layout numbers and accessibility
// text derived from values the screens already have.
import type { BriefResult } from "./briefModel";

/** Device system-bar/cutout insets in dp, as reported by
 *  react-native-safe-area-context for the current window. */
export interface EdgeInsets { top: number; right: number; bottom: number; left: number }

/** Fixed breathing room INSIDE the safe area. System-bar space is never a
 *  constant here: it comes from safeChrome(actual insets) on the App root. */
export const CHROME = { headerTop: 8, headerBottom: 8, navTop: 6, navBottom: 6, navItemMin: 48, accountTarget: 44 } as const;

const edge = (v: number) => (Number.isFinite(v) && v > 0 ? v : 0);
/** Root padding equal to the actual insets on every edge (status bar, three-
 *  button or gesture navigation bar, side bars in landscape, cutouts). */
export function safeChrome(i: EdgeInsets): { paddingTop: number; paddingRight: number; paddingBottom: number; paddingLeft: number } {
  return { paddingTop: edge(i.top), paddingRight: edge(i.right), paddingBottom: edge(i.bottom), paddingLeft: edge(i.left) };
}

/** Position facts (NQA-02). The label sits above its value, and a cell's
 *  minimum width grows with the user's font scale and the longest value, so
 *  flex wrap gives every value one full line on narrow, large-font screens
 *  instead of splitting a number. Text keeps its size and is never cut. */
export const FACT_GAP = 18;
export const FACT_FONT = 12;
const FACT_BASIS = 120;
const GLYPH_EM = 0.62; // conservative per-character width for tabular figures
export function factCell(fontScale: number, values: readonly string[]): { flexDirection: "row" | "column"; flexGrow: number; flexBasis: number } {
  const scale = Number.isFinite(fontScale) && fontScale > 1 ? fontScale : 1;
  const longest = values.reduce((n, v) => Math.max(n, v.length), 0);
  return { flexDirection: "column", flexGrow: 1, flexBasis: Math.ceil(Math.max(FACT_BASIS, longest * FACT_FONT * GLYPH_EM) * scale) };
}

/** Result region accessibility (NQA-03). Each outcome kind renders its own
 *  keyed host, and every host sets an explicit label for the CURRENT outcome,
 *  so a reused or recycled native view can never keep an earlier numeric
 *  description. Without a result the label carries no figure, only the
 *  visible title and reason. */
export function resultHost(o: BriefResult): { key: BriefResult["kind"]; label: string } {
  if (o.kind === "result") return { key: "result", label: o.accessibilityLabel };
  if (o.kind === "invalid") return { key: "invalid", label: `Check the percent. No result for this entry. ${o.reason}` };
  return { key: "unavailable", label: `${o.title}. ${o.reason}` };
}
