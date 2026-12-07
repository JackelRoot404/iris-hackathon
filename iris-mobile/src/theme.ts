import { StyleSheet } from "react-native";
import { colors } from "./palette";

export { colors };

export const type = StyleSheet.create({
  kicker: { color: colors.accent, fontSize: 11, fontWeight: "800", letterSpacing: 2 },
  h2: { color: colors.text, fontSize: 20, fontWeight: "700" },
  h3: { color: colors.text, fontSize: 17, fontWeight: "700", lineHeight: 23 },
  body2: { color: colors.text, fontSize: 15, lineHeight: 21 },
  body: { color: colors.text, fontSize: 16, lineHeight: 22 },
  label: { color: colors.muted, fontSize: 14 },
  caption: { color: colors.muted, fontSize: 13, lineHeight: 18, marginTop: 2 },
});
