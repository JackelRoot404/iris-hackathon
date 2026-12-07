// BCR-02: native theme configuration follows the selected warm-light Brief
// palette. expo-system-ui applies expo.userInterfaceStyle at activity start
// (night mode for native dialogs and system UI) and the root background
// colour; expo-notifications tints notifications. Values are bound to the
// pure palette tokens, not retyped. Build identity, permissions, plugins and
// launcher assets stay exactly as they were. Config-level only: native
// dialogs and system bars still need the parent's renderer/emulator check.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { BRIEF_TOKENS, colors } from "../src/palette";

type A = any;
const app = JSON.parse(readFileSync(new URL("../app.json", import.meta.url), "utf8")) as { expo: A };
const e = app.expo;
const plugin = (name: string) => e.plugins.find((p: A) => (Array.isArray(p) ? p[0] : p) === name);
const sha = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");

test("native UI style is light, matching the warm paper chrome", () => {
  assert.equal(e.userInterfaceStyle, "light");
  assert.ok(e.android.userInterfaceStyle === undefined || e.android.userInterfaceStyle === "light", "no Android override back to dark");
  assert.ok(e.ios?.userInterfaceStyle === undefined || e.ios.userInterfaceStyle === "light");
});

test("root background and notification colour are the palette's paper and brand teal", () => {
  assert.equal(e.backgroundColor, BRIEF_TOKENS.bg);
  assert.equal(e.backgroundColor, colors.bg, "the same paper the app root paints");
  const notifications = plugin("expo-notifications");
  assert.ok(Array.isArray(notifications), "expo-notifications keeps its options object");
  assert.equal(notifications[1].color, BRIEF_TOKENS.brand);
  assert.deepEqual(Object.keys(notifications[1]), ["color"], "only the colour is configured");
  assert.equal(e.android.backgroundColor, undefined, "no second, conflicting Android root colour");
});

test("build identity matches the installed private 0.6.9, and permissions, plugins and launcher assets stay pinned", () => {
  assert.deepEqual([e.name, e.slug, e.version, e.orientation, e.scheme, e.android.package, e.android.versionCode, e.android.predictiveBackGestureEnabled], ["Iris", "iris-mobile", "0.6.9", "portrait", "iris", "tech.irisdata.mobile.prototype", 15, false]);
  assert.deepEqual(e.android.permissions, ["android.permission.INTERNET", "android.permission.POST_NOTIFICATIONS", "android.permission.VIBRATE"]);
  assert.equal(e.android.blockedPermissions.length, 26);
  assert.equal(sha(e.android.blockedPermissions), "0f9d6193172ee6269c344088c90dc09f861f53f82d28a2b4284b5f7aa5e4e574", "the exact pre-fix blocked-permission list");
  assert.deepEqual(e.plugins.map((p: A) => (Array.isArray(p) ? p[0] : p)), ["expo-notifications", "expo-build-properties", "expo-secure-store"]);
  assert.deepEqual(plugin("expo-build-properties")[1], { android: { buildArchs: ["arm64-v8a"], usesCleartextTraffic: false } });
  assert.equal(e.icon, "./assets/icon.png");
  // The launcher/adaptive icon is a separate parent decision: its images stay;
  // its colour is not required to move with this theme change.
  const { foregroundImage, backgroundImage, monochromeImage } = e.android.adaptiveIcon;
  assert.deepEqual([foregroundImage, backgroundImage, monochromeImage], ["./assets/android-icon-foreground.png", "./assets/android-icon-background.png", "./assets/android-icon-monochrome.png"]);
  assert.deepEqual(Object.keys(e).sort(), ["android", "backgroundColor", "icon", "name", "orientation", "plugins", "scheme", "slug", "userInterfaceStyle", "version"]);
});
