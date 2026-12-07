// Palette tokens, pure (no React Native) so they can be tested in Node.
// The selected Brief study's light ("compact") tokens: warm paper, ink and a
// deep teal brand. Sign and scope never rely on colour alone (see briefModel).
export const BRIEF_TOKENS = {
  bg: "#f4f3ef", panel: "#ebeae5", raised: "#e8e7e1", ink: "#18282d", muted: "#56666d", line: "#c9ceca",
  brand: "#225954", brandTint: "#dce7df", red: "#a03e39", green: "#216452", amber: "#785516", amberTint: "#eee7d7",
} as const;

export const colors = {
  bg: BRIEF_TOKENS.bg,
  card: BRIEF_TOKENS.panel,
  raised: BRIEF_TOKENS.raised,
  border: BRIEF_TOKENS.line,
  text: BRIEF_TOKENS.ink,
  muted: BRIEF_TOKENS.muted,
  accent: BRIEF_TOKENS.brand,
  accentSoft: BRIEF_TOKENS.brandTint,
  onAccent: "#ffffff",
  good: BRIEF_TOKENS.green,
  warn: BRIEF_TOKENS.amber,
  warnSoft: BRIEF_TOKENS.amberTint,
  bad: BRIEF_TOKENS.red,
};

const channel = (v: number) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const luminance = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
};
/** WCAG 2 contrast ratio between two #rrggbb colours. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
