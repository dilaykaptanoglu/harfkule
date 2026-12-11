import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

// Free Render has no /data disk — default to cwd/data (writable).
// Set DATA_DIR=/tmp/harfkule on free hosts; use /data only with a paid disk.
const dataDir = path.resolve(
  (process.env.DATA_DIR || '').trim() || path.join(process.cwd(), 'data'),
);
fs.mkdirSync(dataDir, { recursive: true });

export const db = new Database(path.join(dataDir, 'harfkule.sqlite'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL COLLATE NOCASE UNIQUE,
    display_name TEXT NOT NULL,
    token TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS friendships (
    user_id TEXT NOT NULL,
    friend_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, friend_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (friend_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS games (
    id TEXT PRIMARY KEY,
    challenger_id TEXT NOT NULL,
    opponent_id TEXT NOT NULL,
    status TEXT NOT NULL,
    challenger_seat INTEGER NOT NULL DEFAULT 0,
    state_json TEXT,
    updated_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (challenger_id) REFERENCES users(id),
    FOREIGN KEY (opponent_id) REFERENCES users(id)
  );

  CREATE INDEX IF NOT EXISTS idx_games_users ON games(challenger_id, opponent_id);
  CREATE INDEX IF NOT EXISTS idx_games_status ON games(status);

  CREATE TABLE IF NOT EXISTS presence (
    user_id TEXT PRIMARY KEY,
    last_seen INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS lobbies (
    id TEXT PRIMARY KEY,
    host_id TEXT NOT NULL,
    party_size INTEGER NOT NULL,
    status TEXT NOT NULL,
    seeking_random INTEGER NOT NULL DEFAULT 0,
    game_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (host_id) REFERENCES users(id)
  );

  CREATE INDEX IF NOT EXISTS idx_lobbies_status ON lobbies(status);
  CREATE INDEX IF NOT EXISTS idx_lobbies_host ON lobbies(host_id);

  CREATE TABLE IF NOT EXISTS lobby_seats (
    lobby_id TEXT NOT NULL,
    seat_index INTEGER NOT NULL,
    user_id TEXT,
    status TEXT NOT NULL,
    invite_expires_at INTEGER,
    PRIMARY KEY (lobby_id, seat_index),
    FOREIGN KEY (lobby_id) REFERENCES lobbies(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS match_queue (
    user_id TEXT PRIMARY KEY,
    joined_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS match_offers (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    lobby_id TEXT,
    seat_index INTEGER,
    user_a_id TEXT NOT NULL,
    user_b_id TEXT,
    status_a TEXT NOT NULL DEFAULT 'pending',
    status_b TEXT NOT NULL DEFAULT 'pending',
    status TEXT NOT NULL DEFAULT 'pending',
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (lobby_id) REFERENCES lobbies(id) ON DELETE CASCADE,
    FOREIGN KEY (user_a_id) REFERENCES users(id),
    FOREIGN KEY (user_b_id) REFERENCES users(id)
  );

  CREATE INDEX IF NOT EXISTS idx_match_offers_status ON match_offers(status);

  CREATE TABLE IF NOT EXISTS device_tokens (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_device_tokens_user ON device_tokens(user_id);
`);

/** Best-effort migrations for existing DBs. */
const gameCols = db.prepare(`PRAGMA table_info(games)`).all() as Array<{ name: string }>;
const gameColNames = new Set(gameCols.map((c) => c.name));
if (!gameColNames.has('players_json')) {
  db.exec(`ALTER TABLE games ADD COLUMN players_json TEXT`);
}
if (!gameColNames.has('lobby_id')) {
  db.exec(`ALTER TABLE games ADD COLUMN lobby_id TEXT`);
}

/** Best-effort identity columns for device restore after token loss / DB wipe recovery. */
const userCols = db.prepare(`PRAGMA table_info(users)`).all() as Array<{ name: string }>;
const userColNames = new Set(userCols.map((c) => c.name));
if (!userColNames.has('device_id')) {
  db.exec(`ALTER TABLE users ADD COLUMN device_id TEXT`);
}
if (!userColNames.has('device_secret')) {
  db.exec(`ALTER TABLE users ADD COLUMN device_secret TEXT`);
}
db.exec(`CREATE INDEX IF NOT EXISTS idx_users_device ON users(device_id)`);

export type UserRow = {
  id: string;
  username: string;
  display_name: string;
  token: string;
  created_at: number;
  device_id?: string | null;
  device_secret?: string | null;
};

export type GameRow = {
  id: string;
  challenger_id: string;
  opponent_id: string;
  status: 'pending' | 'active' | 'declined' | 'ended';
  challenger_seat: number;
  state_json: string | null;
  players_json: string | null;
  lobby_id: string | null;
  updated_at: number;
  created_at: number;
};

export type LobbyRow = {
  id: string;
  host_id: string;
  party_size: number;
  status: 'open' | 'started' | 'cancelled';
  seeking_random: number;
  game_id: string | null;
  created_at: number;
  updated_at: number;
};

export type LobbySeatRow = {
  lobby_id: string;
  seat_index: number;
  user_id: string | null;
  status: 'host' | 'empty' | 'invited' | 'accepted' | 'declined';
  invite_expires_at: number | null;
};

export type MatchOfferRow = {
  id: string;
  kind: 'duo' | 'seat';
  lobby_id: string | null;
  seat_index: number | null;
  user_a_id: string;
  user_b_id: string | null;
  status_a: 'pending' | 'accepted' | 'declined';
  status_b: 'pending' | 'accepted' | 'declined';
  status: 'pending' | 'accepted' | 'declined' | 'expired' | 'cancelled';
  expires_at: number;
  created_at: number;
};

export const PRESENCE_ONLINE_MS = 45_000;
export const INVITE_TTL_MS = 45_000;
export const MATCH_OFFER_TTL_MS = 45_000;
/** Solo random search gives up after this long with no match. */
export const QUEUE_SEARCH_TTL_MS = 30_000;
