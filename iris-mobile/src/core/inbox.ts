// Alert inbox: the durable record of what fired and why.

/** An event older than this when it reaches the device is filed silently. */
export const NOTIFY_WITHIN_MS = 15 * 60_000;
export const INBOX_LIMIT = 100;

export interface InboxEvent {
  id: string;
  ruleId: string;
  instrumentId: string;
  symbol: string;
  direction: "above" | "below";
  threshold: number;
  observedValue: number;
  previousValue: number;
  previousObservedAt: string;
  observationId: string;
  observedAt: string;
  source: string;
  firedAtMs: number;
}

export interface InboxResult {
  inbox: InboxEvent[];
  added: boolean;
  notify: boolean;
}

export function addToInbox(inbox: InboxEvent[], event: InboxEvent, deliveredAtMs: number = event.firedAtMs): InboxResult {
  if (inbox.some((e) => e.id === event.id)) return { inbox, added: false, notify: false };
  const next = [event, ...inbox].slice(0, INBOX_LIMIT);
  const notify = deliveredAtMs - Date.parse(event.observedAt) <= NOTIFY_WITHIN_MS;
  return { inbox: next, added: true, notify };
}
