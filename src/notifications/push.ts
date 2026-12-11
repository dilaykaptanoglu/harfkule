import { AppState, Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { api } from '../api/client';
import { loadStoredPushToken, saveStoredPushToken } from '../api/session';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

const FALLBACK_PROJECT_ID = 'b1abecf9-e549-4318-bc37-5184abd38acc';

let cachedToken: string | null = null;
let activeSessionToken: string | null = null;
let registerInFlight: Promise<void> | null = null;
let listenersBound = false;

function projectId(): string {
  return (
    Constants.expoConfig?.extra?.eas?.projectId ??
    Constants.easConfig?.projectId ??
    FALLBACK_PROJECT_ID
  );
}

function permissionAllowsPush(perm: Notifications.NotificationPermissionsStatus): boolean {
  if (perm.granted || perm.status === 'granted') return true;
  const ios = perm.ios?.status;
  // AUTHORIZED = 2, PROVISIONAL = 3, EPHEMERAL = 4
  return ios === 2 || ios === 3 || ios === 4;
}

async function ensurePermission(): Promise<boolean> {
  const existing = await Notifications.getPermissionsAsync();
  if (permissionAllowsPush(existing)) return true;
  if (existing.status === 'denied' && existing.canAskAgain === false) return false;
  const asked = await Notifications.requestPermissionsAsync({
    ios: { allowAlert: true, allowBadge: true, allowSound: true },
  });
  return permissionAllowsPush(asked);
}

async function fetchExpoPushToken(): Promise<string | null> {
  const pid = projectId();
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const token = (await Notifications.getExpoPushTokenAsync({ projectId: pid })).data;
      cachedToken = token;
      await saveStoredPushToken(token);
      return token;
    } catch (e) {
      lastError = e;
      await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
    }
  }
  console.warn('[push] token failed', lastError);
  return null;
}

/** Request permission and return Expo push token, or null if unavailable. */
export async function getExpoPushToken(): Promise<string | null> {
  if (Platform.OS === 'web') return null;

  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('default', {
      name: 'HarfKule',
      // AndroidImportance.MAX — avoid import/namespace lint on the enum
      importance: 5,
      vibrationPattern: [0, 250, 250, 250],
    });
  }

  const allowed = await ensurePermission();
  if (!allowed) return null;
  return fetchExpoPushToken();
}

async function registerNow(sessionToken: string): Promise<void> {
  const token = await getExpoPushToken();
  if (!token) return;
  await api.registerPushToken(sessionToken, token);
}

/** Register this device with the API after login, and again when the app returns. */
export async function registerPushForSession(sessionToken: string): Promise<void> {
  activeSessionToken = sessionToken;
  bindPushListeners();
  if (registerInFlight) {
    await registerInFlight;
    if (activeSessionToken !== sessionToken) {
      return registerPushForSession(sessionToken);
    }
    return;
  }
  registerInFlight = (async () => {
    try {
      await registerNow(sessionToken);
    } catch (e) {
      console.warn('[push] register failed', e);
    } finally {
      registerInFlight = null;
    }
  })();
  await registerInFlight;
}

function bindPushListeners() {
  if (listenersBound || Platform.OS === 'web') return;
  listenersBound = true;

  Notifications.addPushTokenListener(() => {
    const sessionToken = activeSessionToken;
    if (!sessionToken || registerInFlight) return;
    void registerPushForSession(sessionToken);
  });

  AppState.addEventListener('change', (state) => {
    if (state !== 'active') return;
    const sessionToken = activeSessionToken;
    if (!sessionToken) return;
    void registerPushForSession(sessionToken);
  });
}

/** Clear this device token on logout so pushes stop. */
export async function unregisterPushForSession(sessionToken: string): Promise<void> {
  try {
    const token = cachedToken ?? (await loadStoredPushToken());
    await api.unregisterPushToken(sessionToken, token ?? undefined);
  } catch (e) {
    console.warn('[push] unregister failed', e);
  } finally {
    cachedToken = null;
    activeSessionToken = null;
    await saveStoredPushToken(null).catch(() => undefined);
  }
}
