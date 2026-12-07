// Inline line icons for the Brief chrome, drawn with Views (no SVG runtime is
// installed). Shapes follow the study's own icon symbols; they are labels'
// companions, never the only cue.
import { StyleSheet, Text, View } from "react-native";
import type { PrimaryPage } from "./briefModel";

export type IconName = PrimaryPage | "account" | "info";

export function BriefIcon({ name, color, size = 18 }: { name: IconName; color: string; size?: number }) {
  const k = size / 18;
  const box = { width: size, height: size };
  const line = { backgroundColor: color, position: "absolute" as const };
  if (name === "position") return <View style={box} importantForAccessibility="no-hide-descendants">
    <View style={[line, { left: 0, top: 0, bottom: 0, width: 1.6 * k }]} />
    <View style={[line, { left: 0, right: 0, bottom: 0, height: 1.6 * k }]} />
    <View style={[line, { left: 5 * k, bottom: 3 * k, width: 1.6 * k, height: 6 * k }]} />
    <View style={[line, { left: 9.5 * k, bottom: 3 * k, width: 1.6 * k, height: 11 * k }]} />
    <View style={[line, { left: 14 * k, bottom: 3 * k, width: 1.6 * k, height: 4 * k }]} />
  </View>;
  if (name === "context") return <View style={box} importantForAccessibility="no-hide-descendants">
    <View style={[line, { left: 0, right: 0, top: 1 * k, height: 1.6 * k }]} />
    <View style={[line, { left: 0, right: 0, top: 10.5 * k, height: 1 * k, opacity: 0.6 }]} />
    <View style={[line, { left: 2 * k, top: 6 * k, width: 2.4 * k, height: 4.5 * k }]} />
    <View style={[line, { left: 7.8 * k, top: 11.5 * k, width: 2.4 * k, height: 5.5 * k }]} />
    <View style={[line, { left: 13.6 * k, top: 4 * k, width: 2.4 * k, height: 6.5 * k }]} />
  </View>;
  if (name === "sources") return <View style={box} importantForAccessibility="no-hide-descendants">
    <View style={{ position: "absolute", left: 2 * k, right: 2 * k, top: 0, bottom: 0, borderWidth: 1.6 * k, borderColor: color, borderRadius: 1.5 * k }} />
    <View style={[line, { left: 5 * k, right: 5 * k, top: 7 * k, height: 1.6 * k }]} />
    <View style={[line, { left: 5 * k, right: 7 * k, top: 11 * k, height: 1.6 * k }]} />
  </View>;
  if (name === "account") return <View style={box} importantForAccessibility="no-hide-descendants">
    <View style={{ position: "absolute", left: 5.5 * k, top: 1 * k, width: 7 * k, height: 7 * k, borderRadius: 4 * k, borderWidth: 1.6 * k, borderColor: color }} />
    <View style={{ position: "absolute", left: 2 * k, right: 2 * k, top: 10 * k, bottom: 0, borderTopLeftRadius: 7 * k, borderTopRightRadius: 7 * k, borderWidth: 1.6 * k, borderBottomWidth: 0, borderColor: color }} />
  </View>;
  return <View style={[box, s.info, { borderColor: color, borderRadius: size / 2 }]} importantForAccessibility="no-hide-descendants">
    <Text style={{ color, fontSize: 11 * k, fontWeight: "700", lineHeight: 13 * k }}>i</Text>
  </View>;
}

const s = StyleSheet.create({
  info: { borderWidth: 1.6, alignItems: "center", justifyContent: "center" },
});
