// Device persistence. Watchlist, alerts and inbox stay on the phone. The
// staging access code lives in Android Keystore-backed SecureStore, never in
// plain AsyncStorage.

import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";

import type { AlertRule, RuleState } from "./core/alerts";
import type { InboxEvent } from "./core/inbox";
import type { Connection, SeekerAccess } from "./core/connect";

const KEY = "iris.mobile.v2";
const BOARD_KEY = "iris.board.last";
const TOKEN_KEY = "iris.staging.token";
const API_KEY = "iris.staging.api";
const SEEKER_KEY = "iris.seeker.access";
/** Which sign-in the holdings offer was last answered for ("Not now" or "Turn on").
 *  Holds the wallet and session expiry only; holdings themselves are never saved. */
const HOLDINGS_ASKED_KEY = "iris.holdings.asked";

export interface WatchItem {
  instrumentId: string;
  symbol: string;
  addedAt: string;
}

export interface PersistedState {
  version: 2;
  watchlist: WatchItem[];
  rules: AlertRule[];
  ruleStates: Record<string, RuleState>;
  inbox: InboxEvent[];
}

export const EMPTY_STATE: PersistedState = { version: 2, watchlist: [], rules: [], ruleStates: {}, inbox: [] };

export async function loadState(): Promise<PersistedState> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (!raw) return EMPTY_STATE;
    const p = JSON.parse(raw) as Partial<PersistedState>;
    if (p.version !== 2) return EMPTY_STATE;
    return {
      version: 2,
      watchlist: Array.isArray(p.watchlist) ? p.watchlist : [],
      rules: Array.isArray(p.rules) ? p.rules : [],
      ruleStates: p.ruleStates && typeof p.ruleStates === "object" ? p.ruleStates : {},
      inbox: Array.isArray(p.inbox) ? p.inbox : [],
    };
  } catch {
    return EMPTY_STATE;
  }
}

export async function saveState(state: PersistedState): Promise<void> {
  await AsyncStorage.setItem(KEY, JSON.stringify(state));
}

/** Last good board, so the desk opens instantly and works offline (labelled by age). */
export async function loadCachedBoard(): Promise<unknown | null> {
  try {
    const raw = await AsyncStorage.getItem(BOARD_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export async function saveCachedBoard(raw: string): Promise<void> {
  await AsyncStorage.setItem(BOARD_KEY, raw);
}

export async function loadConnection(): Promise<Connection | null> {
  const token = await SecureStore.getItemAsync(TOKEN_KEY);
  const api = await SecureStore.getItemAsync(API_KEY);
  if (!token || !api) return null;
  const rawSeeker = await AsyncStorage.getItem(SEEKER_KEY);
  if (!rawSeeker) return { token, api };
  try {
    const seeker = JSON.parse(rawSeeker) as SeekerAccess;
    // An expired Seeker session is dead; drop it rather than send a doomed request.
    if (!(Date.parse(seeker.sessionExpiresAt) > Date.now())) {
      await clearConnection();
      return null;
    }
    return { token, api, seeker };
  } catch {
    return { token, api };
  }
}

export async function saveConnection(c: Connection): Promise<void> {
  await SecureStore.setItemAsync(TOKEN_KEY, c.token);
  await SecureStore.setItemAsync(API_KEY, c.api);
  // Wallet address and trial dates are not secret (they are on-chain / public), only the token is.
  if (c.seeker) await AsyncStorage.setItem(SEEKER_KEY, JSON.stringify(c.seeker));
  else await AsyncStorage.removeItem(SEEKER_KEY);
}

export async function clearConnection(): Promise<void> {
  await SecureStore.deleteItemAsync(TOKEN_KEY);
  await SecureStore.deleteItemAsync(API_KEY);
  await AsyncStorage.multiRemove([BOARD_KEY, SEEKER_KEY, HOLDINGS_ASKED_KEY]);
}

export async function loadHoldingsAsked(): Promise<string | null> {
  try {
    return await AsyncStorage.getItem(HOLDINGS_ASKED_KEY);
  } catch {
    return null;
  }
}

export async function saveHoldingsAsked(key: string): Promise<void> {
  await AsyncStorage.setItem(HOLDINGS_ASKED_KEY, key);
}
