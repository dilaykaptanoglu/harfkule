import { db } from './db.js';

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';

export type PushMessage = {
  title: string;
  body: string;
  data?: Record<string, unknown>;
  sound?: 'default' | null;
};

function tokensForUser(userId: string): string[] {
  const rows = db
    .prepare(`SELECT token FROM device_tokens WHERE user_id = ?`)
    .all(userId) as Array<{ token: string }>;
  return rows.map((r) => r.token);
}

export function saveDeviceToken(userId: string, token: string) {
  const trimmed = token.trim();
  if (!trimmed.startsWith('ExponentPushToken[') && !trimmed.startsWith('ExpoPushToken[')) {
    throw new Error('Geçersiz Expo push token.');
  }
  const t = Date.now();
  db.prepare(
    `INSERT INTO device_tokens (token, user_id, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(token) DO UPDATE SET user_id = excluded.user_id, updated_at = excluded.updated_at`,
  ).run(trimmed, userId, t);
}

export function removeDeviceToken(userId: string, token?: string) {
  if (token) {
    db.prepare(`DELETE FROM device_tokens WHERE user_id = ? AND token = ?`).run(userId, token.trim());
    return;
  }
  db.prepare(`DELETE FROM device_tokens WHERE user_id = ?`).run(userId);
}

function removeInvalidTokens(tokens: string[]) {
  if (!tokens.length) return;
  const stmt = db.prepare(`DELETE FROM device_tokens WHERE token = ?`);
  for (const token of tokens) stmt.run(token);
}

/** Fire-and-forget Expo Push send; never throws to callers. */
export function notifyUser(userId: string, message: PushMessage): void {
  const tokens = tokensForUser(userId);
  if (!tokens.length) return;
  void sendExpoPush(tokens, message).catch((err) => {
    console.error('[push] send failed', err);
  });
}

export function notifyUsers(userIds: string[], message: PushMessage): void {
  const unique = [...new Set(userIds)];
  for (const id of unique) notifyUser(id, message);
}

async function sendExpoPush(tokens: string[], message: PushMessage): Promise<void> {
  const payloads = tokens.map((to) => ({
    to,
    sound: message.sound === null ? undefined : (message.sound ?? 'default'),
    title: message.title,
    body: message.body,
    data: message.data ?? {},
  }));

  const res = await fetch(EXPO_PUSH_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Accept-Encoding': 'gzip, deflate',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payloads),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    console.error('[push] Expo HTTP', res.status, text);
    return;
  }

  const json = (await res.json().catch(() => null)) as
    | { data?: Array<{ status?: string; details?: { error?: string }; message?: string }> }
    | null;
  const tickets = json?.data;
  if (!Array.isArray(tickets)) return;

  const dead: string[] = [];
  for (let i = 0; i < tickets.length; i++) {
    const ticket = tickets[i];
    if (ticket?.status === 'error' && ticket.details?.error === 'DeviceNotRegistered') {
      const token = tokens[i];
      if (token) dead.push(token);
    }
  }
  if (dead.length) removeInvalidTokens(dead);
}

export const pushCopy = {
  invite: (fromUsername: string) => ({
    title: 'HarfKule',
    body: `${fromUsername} sana oyun daveti gönderdi`,
  }),
  accept: (fromUsername: string) => ({
    title: 'HarfKule',
    body: `${fromUsername} davetini kabul etti`,
  }),
  decline: (fromUsername: string) => ({
    title: 'HarfKule',
    body: `${fromUsername} daveti reddetti`,
  }),
  yourTurn: (fromUsername: string) => ({
    title: 'Oyun sırası sende',
    body: `${fromUsername} hamle yaptı — oyun sırası sende`,
  }),
  matchReady: (fromUsername: string) => ({
    title: 'HarfKule',
    body: `${fromUsername} ile eşleşme hazır — kabul et`,
  }),
  gameStarted: () => ({
    title: 'HarfKule',
    body: 'Oyun başladı',
  }),
};
