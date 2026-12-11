import AsyncStorage from '@react-native-async-storage/async-storage';

const SESSION_KEY = 'harfkule.session.v1';
const IDENTITY_KEY = 'harfkule.identity.v1';
const DEVICE_KEY = 'harfkule.device.v1';
const ROUTE_KEY = 'harfkule.route.v1';

export type Session = {
  token: string;
  user: { id: string; username: string; displayName: string };
};

export type DeviceCreds = {
  deviceId: string;
  deviceSecret: string;
};

export type StoredIdentity = {
  username: string;
  deviceId: string;
  deviceSecret: string;
};

export type SavedRoute = {
  screen: 'home' | 'lobby' | 'onlineGame';
  gameId?: string | null;
};

function randomPart() {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

export async function loadSession(): Promise<Session | null> {
  const raw = await AsyncStorage.getItem(SESSION_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Session;
  } catch {
    return null;
  }
}

export async function saveSession(session: Session): Promise<void> {
  await AsyncStorage.setItem(SESSION_KEY, JSON.stringify(session));
  const device = await getOrCreateDevice();
  const identity: StoredIdentity = {
    username: session.user.username,
    deviceId: device.deviceId,
    deviceSecret: device.deviceSecret,
  };
  await AsyncStorage.setItem(IDENTITY_KEY, JSON.stringify(identity));
}

export async function clearSession(): Promise<void> {
  await AsyncStorage.removeMany([SESSION_KEY, IDENTITY_KEY, ROUTE_KEY]);
}

export async function getOrCreateDevice(): Promise<DeviceCreds> {
  const raw = await AsyncStorage.getItem(DEVICE_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as DeviceCreds;
      if (parsed.deviceId && parsed.deviceSecret) return parsed;
    } catch {
      /* recreate */
    }
  }
  const created: DeviceCreds = {
    deviceId: `dev_${randomPart()}`,
    deviceSecret: `sec_${randomPart()}${randomPart()}`,
  };
  await AsyncStorage.setItem(DEVICE_KEY, JSON.stringify(created));
  return created;
}

export async function loadIdentity(): Promise<StoredIdentity | null> {
  const raw = await AsyncStorage.getItem(IDENTITY_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as StoredIdentity;
      if (parsed.username && parsed.deviceId && parsed.deviceSecret) return parsed;
    } catch {
      /* fall through */
    }
  }
  const session = await loadSession();
  if (!session?.user?.username) return null;
  const device = await getOrCreateDevice();
  const identity: StoredIdentity = {
    username: session.user.username,
    deviceId: device.deviceId,
    deviceSecret: device.deviceSecret,
  };
  await AsyncStorage.setItem(IDENTITY_KEY, JSON.stringify(identity));
  return identity;
}

export async function saveRoute(route: SavedRoute): Promise<void> {
  await AsyncStorage.setItem(ROUTE_KEY, JSON.stringify(route));
}

export async function loadRoute(): Promise<SavedRoute | null> {
  const raw = await AsyncStorage.getItem(ROUTE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as SavedRoute;
  } catch {
    return null;
  }
}
