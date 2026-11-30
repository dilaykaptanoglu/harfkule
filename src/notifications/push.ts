import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { api } from '../api/client';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

let cachedToken: string | null = null;

function projectId(): string | undefined {
  return Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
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

  const { status: existing } = await Notifications.getPermissionsAsync();
  let status = existing;
  if (existing !== 'granted') {
    const asked = await Notifications.requestPermissionsAsync();
    status = asked.status;
  }
  if (status !== 'granted') return null;

  const pid = projectId();
  if (!pid) {
    console.warn('[push] EAS projectId missing');
    return null;
  }

  try {
    const token = (await Notifications.getExpoPushTokenAsync({ projectId: pid })).data;
    cachedToken = token;
    return token;
  } catch (e) {
    console.warn('[push] token failed', e);
    return null;
  }
}

/** Register this device with the API after login. No-op for local/offline play. */
export async function registerPushForSession(sessionToken: string): Promise<void> {
  try {
    const token = await getExpoPushToken();
    if (!token) return;
    await api.registerPushToken(sessionToken, token);
  } catch (e) {
    console.warn('[push] register failed', e);
  }
}

/** Clear this device token on logout so pushes stop. */
export async function unregisterPushForSession(sessionToken: string): Promise<void> {
  try {
    const token = cachedToken ?? (await getExpoPushToken().catch(() => null));
    await api.unregisterPushToken(sessionToken, token ?? undefined);
  } catch (e) {
    console.warn('[push] unregister failed', e);
  } finally {
    cachedToken = null;
  }
}
