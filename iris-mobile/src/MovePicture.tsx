// Brief + Cut I pictures. The mark is the owner-selected Cut I SVG
// (sketches/002-professional/iris-cut-proposal.svg, sha256
// bddd09aaf577f56693186a48d1af365cd2076b1ac66402abee3455b9e6b5862a),
// rasterised unmodified to assets/cut-i-mark.png with rsvg-convert at 192px
// and tinted to ink here. The rail and bars draw briefModel values only:
// a picture of the chosen move and of listed history. Nothing animates.
import { Image, StyleSheet, Text, View } from "react-native";
import type { HistoryBar, Rail } from "./briefModel";
import { colors, type as t } from "./theme";

const mark = require("../assets/cut-i-mark.png");

export function IrisMark() {
  return <Image source={mark} accessibilityLabel="Iris" style={s.mark} />;
}

/** Labelled adaptive scale: both ends, zero at the centre, the chosen move. */
export function AdaptiveRail({ rail }: { rail: Rail }) {
  const tone = rail.direction === "down" ? colors.bad : rail.direction === "up" ? colors.good : colors.text;
  return <View accessible accessibilityRole="image" accessibilityLabel={rail.accessibilityLabel} style={s.rail}>
    <View style={s.track}>
      <View style={s.line} />
      <View style={s.center} />
      <View style={[s.range, { left: `${rail.rangeStart * 100}%`, width: `${rail.rangeWidth * 100}%`, backgroundColor: tone }]} />
      <View style={[s.dot, { left: `${rail.dot * 100}%`, backgroundColor: tone }]} />
    </View>
    <View style={s.labels}>
      <Text style={s.end}>{rail.left}</Text>
      <Text style={s.zero}>{rail.center}</Text>
      <Text style={[s.end, { textAlign: "right" }]}>{rail.right}</Text>
    </View>
    <Text style={s.caption}>{rail.caption}</Text>
  </View>;
}

/** Listed daily changes, signed around a zero line. Not a forecast. */
export function HistoryBars({ bars }: { bars: HistoryBar[] }) {
  const label = `Listed daily moves: ${bars.map((b) => b.label).join(", ")}. Above zero is a rise, below zero a fall. Not a forecast.`;
  return <View accessible accessibilityRole="image" accessibilityLabel={label} style={s.plot}>
    <View style={s.zeroLine} />
    {bars.map((b) => <View key={b.key} style={s.column}>
      {b.direction !== "flat" && <View style={[s.bar, { height: Math.max(1, b.magnitude * 42), backgroundColor: b.direction === "down" ? colors.bad : colors.good }, b.direction === "down" ? { top: "50%" } : { bottom: "50%" }]} />}
    </View>)}
  </View>;
}

const s = StyleSheet.create({
  mark: { width: 26, height: 26, resizeMode: "contain", tintColor: colors.text },
  rail: { paddingTop: 10 },
  track: { height: 32, marginHorizontal: 6 },
  line: { position: "absolute", left: 0, right: 0, top: 15, height: 1, backgroundColor: colors.border },
  center: { position: "absolute", left: "50%", top: 7, height: 17, borderLeftWidth: 1, borderColor: colors.muted },
  range: { position: "absolute", top: 14, height: 3 },
  dot: { position: "absolute", top: 10, width: 11, height: 11, marginLeft: -5.5, borderRadius: 6, borderWidth: 2, borderColor: colors.accentSoft },
  labels: { flexDirection: "row", alignItems: "center" },
  end: { flex: 1, color: colors.muted, fontSize: 12, fontVariant: ["tabular-nums"] },
  zero: { color: colors.muted, fontSize: 12, fontVariant: ["tabular-nums"] },
  caption: { ...t.caption, fontSize: 12, textAlign: "center" },
  plot: { height: 94, flexDirection: "row", gap: 12, paddingHorizontal: 16, marginTop: 14 },
  zeroLine: { position: "absolute", left: 0, right: 0, top: 47, height: 1, backgroundColor: colors.border },
  column: { flex: 1, alignItems: "center" },
  bar: { position: "absolute", width: "100%", maxWidth: 32, borderRadius: 2 },
});
