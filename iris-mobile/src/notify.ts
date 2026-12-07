// Local notifications for the offline prototype. Permission is requested only
// when the user arms an alert, never on first launch.

import { Platform } from "react-native";
import * as Notifications from "expo-notifications";

import type { InboxEvent } from "./core/inbox";

export const CHANNEL_ID = "iris-alerts";

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldPlaySound: false,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

export async function ensureChannel(): Promise<void> {
  if (Platform.OS !== "android") return;
  await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
    name: "Price alerts",
    importance: Notifications.AndroidImportance.HIGH,
    lightColor: "#7EB6FF",
  });
}

export type Permission = "granted" | "denied" | "undetermined";

export async function currentPermission(): Promise<Permission> {
  const p = await Notifications.getPermissionsAsync();
  // Android 13+ reports "denied" before the app has ever asked; only a refusal
  // the system will not re-prompt for counts as off.
  if (p.status === "denied" && p.canAskAgain) return "undetermined";
  return p.status as Permission;
}

export async function requestPermission(): Promise<Permission> {
  await ensureChannel();
  const existing = await currentPermission();
  if (existing === "granted") return existing;
  const r = await Notifications.requestPermissionsAsync();
  return r.status === "granted" ? "granted" : "denied";
}

function money(n: number) {
  if (n >= 1000) return `$${n.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  if (n >= 1) return `$${n.toFixed(2)}`;
  if (n >= 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toPrecision(4)}`;
}

export async function notifyEvent(event: InboxEvent): Promise<void> {
  const verb = event.direction === "above" ? "crossed above" : "crossed below";
  await Notifications.scheduleNotificationAsync({
    content: {
      title: `${event.symbol} ${verb} ${money(event.threshold)}`,
      body: `Observed ${money(event.observedValue)} at ${event.observedAt.slice(11, 19)} UTC · ${
        event.source === "fixture" ? "demo data" : event.source
      }. Tap for evidence.`,
      data: { eventId: event.id },
    },
    trigger: Platform.OS === "android" ? { channelId: CHANNEL_ID } : null,
  });
}

export function eventIdFrom(response: Notifications.NotificationResponse | null | undefined): string | null {
  const id = response?.notification.request.content.data?.eventId;
  return typeof id === "string" ? id : null;
}

export { Notifications };
