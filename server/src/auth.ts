import type { NextFunction, Request, Response } from 'express';
import { db, type UserRow } from './db.js';

export type AuthedRequest = Request & { user: UserRow };

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.header('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ error: 'Giriş gerekli.' });
    return;
  }
  const user = db.prepare('SELECT * FROM users WHERE token = ?').get(token) as UserRow | undefined;
  if (!user) {
    res.status(401).json({ error: 'Geçersiz oturum.' });
    return;
  }
  (req as AuthedRequest).user = user;
  next();
}

const USERNAME_RE = /^[a-zA-Z0-9çğıöşüÇĞİÖŞÜ_]{3,20}$/;

export function normalizeUsername(raw: string): string {
  return raw.trim();
}

export function validateUsername(raw: string): string | null {
  const u = normalizeUsername(raw);
  if (!USERNAME_RE.test(u)) {
    return 'Kullanıcı adı 3–20 karakter; harf, rakam, _ olabilir.';
  }
  return null;
}

export function usernameTaken(username: string): boolean {
  return !!db.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE').get(username);
}

function randomDigits(len: number): string {
  let out = '';
  for (let i = 0; i < len; i++) out += String(Math.floor(Math.random() * 10));
  return out;
}

/** Unique default like oyuncu123 / oyuncu4821. */
export function suggestUniqueUsername(): string {
  for (let i = 0; i < 80; i++) {
    const digits = 3 + (i % 4);
    const candidate = `oyuncu${randomDigits(digits)}`.slice(0, 20);
    if (!usernameTaken(candidate) && !validateUsername(candidate)) return candidate;
  }
  for (let n = 100; n < 100000; n++) {
    const candidate = `oyuncu${n}`.slice(0, 20);
    if (!usernameTaken(candidate)) return candidate;
  }
  return `oyuncu${Date.now().toString(36)}`.slice(0, 20);
}

export function allocateUsernameVariant(base: string): string | null {
  const cleaned = normalizeUsername(base).replace(/[^a-zA-Z0-9çğıöşüÇĞİÖŞÜ_]/g, '') || 'oyuncu';
  for (let n = 2; n < 1000; n++) {
    const suffix = String(n);
    const candidate = `${cleaned.slice(0, Math.max(1, 20 - suffix.length))}${suffix}`;
    if (!validateUsername(candidate) && !usernameTaken(candidate)) return candidate;
  }
  const fallback = suggestUniqueUsername();
  return usernameTaken(fallback) ? null : fallback;
}

export function publicUser(user: UserRow) {
  return { id: user.id, username: user.username, displayName: user.display_name };
}
