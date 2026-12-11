import { Router } from 'express';
import { v4 as uuid } from 'uuid';
import {
  allocateUsernameVariant,
  normalizeUsername,
  publicUser,
  requireAuth,
  suggestUniqueUsername,
  usernameTaken,
  validateUsername,
  type AuthedRequest,
} from '../auth.js';
import { db, type UserRow } from '../db.js';
import { removeDeviceToken, saveDeviceToken } from '../push.js';

export const authRouter = Router();

function newToken() {
  return uuid().replace(/-/g, '') + uuid().replace(/-/g, '');
}

function readDevice(body: Record<string, unknown> | undefined) {
  const deviceId = String(body?.deviceId ?? '').trim() || null;
  const deviceSecret = String(body?.deviceSecret ?? '').trim() || null;
  return { deviceId, deviceSecret };
}

function deviceMatches(user: UserRow, deviceId: string | null, deviceSecret: string | null) {
  return !!(
    deviceId &&
    deviceSecret &&
    user.device_id &&
    user.device_secret &&
    user.device_id === deviceId &&
    user.device_secret === deviceSecret
  );
}

function bindDevice(userId: string, deviceId: string | null, deviceSecret: string | null) {
  if (!deviceId || !deviceSecret) return;
  db.prepare(`UPDATE users SET device_id = ?, device_secret = ? WHERE id = ?`).run(
    deviceId,
    deviceSecret,
    userId,
  );
}

function createUser(username: string, deviceId: string | null, deviceSecret: string | null) {
  const id = uuid();
  const token = newToken();
  const now = Date.now();
  db.prepare(
    `INSERT INTO users (id, username, display_name, token, created_at, device_id, device_secret)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, username, username, token, now, deviceId, deviceSecret);
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow;
}

function sessionPayload(user: UserRow, extra?: Record<string, unknown>) {
  return {
    user: publicUser(user),
    token: user.token,
    ...extra,
  };
}

authRouter.get('/suggest-username', (_req, res) => {
  res.json({ username: suggestUniqueUsername() });
});

authRouter.post('/register', (req, res) => {
  const username = normalizeUsername(String(req.body?.username ?? ''));
  const err = validateUsername(username);
  if (err) {
    res.status(400).json({ error: err });
    return;
  }
  const { deviceId, deviceSecret } = readDevice(req.body);

  const existing = db
    .prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE')
    .get(username) as UserRow | undefined;
  if (existing) {
    if (deviceMatches(existing, deviceId, deviceSecret)) {
      const token = newToken();
      db.prepare(`UPDATE users SET token = ? WHERE id = ?`).run(token, existing.id);
      const fresh = db.prepare('SELECT * FROM users WHERE id = ?').get(existing.id) as UserRow;
      res.json(sessionPayload(fresh));
      return;
    }
    res.status(409).json({ error: 'Bu kullanıcı adı alınmış.' });
    return;
  }

  const user = createUser(username, deviceId, deviceSecret);
  res.status(201).json(sessionPayload(user));
});

/**
 * Silent restore for a persisted device identity.
 * - Valid token → same account (sessions do not expire with time).
 * - Same device binding → reissue token for that username.
 * - Username free (e.g. after SQLite wipe) → recreate the same name.
 * - Username taken by someone else → allocate a unique variant and stay signed in.
 */
authRouter.post('/restore', (req, res) => {
  const username = normalizeUsername(String(req.body?.username ?? ''));
  const token = String(req.body?.token ?? '').trim();
  const { deviceId, deviceSecret } = readDevice(req.body);
  const err = validateUsername(username);
  if (err) {
    res.status(400).json({ error: err, cannotKeep: true });
    return;
  }

  if (token) {
    const byToken = db.prepare('SELECT * FROM users WHERE token = ?').get(token) as UserRow | undefined;
    if (byToken) {
      if (deviceId && deviceSecret && (!byToken.device_id || byToken.device_id === deviceId)) {
        bindDevice(byToken.id, deviceId, deviceSecret);
      }
      const fresh = db.prepare('SELECT * FROM users WHERE id = ?').get(byToken.id) as UserRow;
      res.json(sessionPayload(fresh, { restored: true, usernameChanged: false }));
      return;
    }
  }

  const byName = db
    .prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE')
    .get(username) as UserRow | undefined;

  if (byName && deviceMatches(byName, deviceId, deviceSecret)) {
    const next = newToken();
    db.prepare(`UPDATE users SET token = ? WHERE id = ?`).run(next, byName.id);
    const fresh = db.prepare('SELECT * FROM users WHERE id = ?').get(byName.id) as UserRow;
    res.json(sessionPayload(fresh, { restored: true, usernameChanged: false }));
    return;
  }

  if (!byName) {
    const user = createUser(username, deviceId, deviceSecret);
    res.status(201).json(sessionPayload(user, { restored: true, recreated: true, usernameChanged: false }));
    return;
  }

  const variant = allocateUsernameVariant(username);
  if (!variant || usernameTaken(variant)) {
    res.status(409).json({
      error: 'Bu kullanıcı adı artık kullanılamıyor. Yeni bir ad seç.',
      cannotKeep: true,
    });
    return;
  }
  const user = createUser(variant, deviceId, deviceSecret);
  res.status(201).json(
    sessionPayload(user, {
      restored: true,
      recreated: true,
      usernameChanged: true,
      previousUsername: username,
    }),
  );
});

authRouter.post('/login', (req, res) => {
  const username = normalizeUsername(String(req.body?.username ?? ''));
  const token = String(req.body?.token ?? '').trim();
  if (!username || !token) {
    res.status(400).json({ error: 'Kullanıcı adı ve token gerekli.' });
    return;
  }
  const user = db
    .prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE AND token = ?')
    .get(username, token) as UserRow | undefined;
  if (!user) {
    res.status(401).json({ error: 'Kullanıcı veya oturum bulunamadı.' });
    return;
  }
  res.json({
    user: { id: user.id, username: user.username, displayName: user.display_name },
    token: user.token,
  });
});

authRouter.get('/me', requireAuth, (req, res) => {
  const user = (req as AuthedRequest).user;
  res.json({ user: { id: user.id, username: user.username, displayName: user.display_name } });
});

authRouter.post('/push-token', requireAuth, (req, res) => {
  const user = (req as AuthedRequest).user;
  const token = String(req.body?.token ?? '').trim();
  if (!token) {
    res.status(400).json({ error: 'token gerekli.' });
    return;
  }
  try {
    saveDeviceToken(user.id, token);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : 'Geçersiz token.' });
  }
});

authRouter.delete('/push-token', requireAuth, (req, res) => {
  const user = (req as AuthedRequest).user;
  const fromBody = req.body?.token != null ? String(req.body.token).trim() : '';
  const fromQuery = req.query?.token != null ? String(req.query.token).trim() : '';
  const token = fromBody || fromQuery || undefined;
  removeDeviceToken(user.id, token);
  res.json({ ok: true });
});
