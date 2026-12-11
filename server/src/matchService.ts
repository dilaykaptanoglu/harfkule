import { v4 as uuid } from 'uuid';
import {
  db,
  INVITE_TTL_MS,
  MATCH_OFFER_TTL_MS,
  PRESENCE_ONLINE_MS,
  QUEUE_SEARCH_TTL_MS,
  type LobbyRow,
  type LobbySeatRow,
  type MatchOfferRow,
  type UserRow,
} from './db.js';
import { getGame, publicGamePayload, startMultiGameState } from './gameService.js';
import { notifyUser, notifyUsers, pushCopy } from './push.js';

function now() {
  return Date.now();
}

function userPublic(row: { id: string; username: string; display_name: string }) {
  return { id: row.id, username: row.username, displayName: row.display_name };
}

export function heartbeat(userId: string) {
  const t = now();
  db.prepare(
    `INSERT INTO presence (user_id, last_seen) VALUES (?, ?)
     ON CONFLICT(user_id) DO UPDATE SET last_seen = excluded.last_seen`,
  ).run(userId, t);
  cleanupExpired();
  tryMatch();
}

export function isOnline(userId: string): boolean {
  const row = db.prepare(`SELECT last_seen FROM presence WHERE user_id = ?`).get(userId) as
    | { last_seen: number }
    | undefined;
  return !!row && now() - row.last_seen <= PRESENCE_ONLINE_MS;
}

export function cleanupExpired() {
  const t = now();

  // Expire pending match offers
  const expiredOffers = db
    .prepare(`SELECT * FROM match_offers WHERE status = 'pending' AND expires_at < ?`)
    .all(t) as MatchOfferRow[];
  for (const offer of expiredOffers) {
    expireOffer(offer);
  }

  // Drop solo queue entries that waited too long without a match
  db.prepare(`DELETE FROM match_queue WHERE joined_at < ?`).run(t - QUEUE_SEARCH_TTL_MS);

  // Expire lobby username invites
  const expiredSeats = db
    .prepare(
      `SELECT * FROM lobby_seats WHERE status = 'invited' AND invite_expires_at IS NOT NULL AND invite_expires_at < ?`,
    )
    .all(t) as LobbySeatRow[];
  for (const seat of expiredSeats) {
    db.prepare(
      `UPDATE lobby_seats SET user_id = NULL, status = 'empty', invite_expires_at = NULL WHERE lobby_id = ? AND seat_index = ?`,
    ).run(seat.lobby_id, seat.seat_index);
    db.prepare(`UPDATE lobbies SET updated_at = ? WHERE id = ?`).run(t, seat.lobby_id);
  }
}

function expireOffer(offer: MatchOfferRow) {
  const t = now();
  db.prepare(`UPDATE match_offers SET status = 'expired' WHERE id = ?`).run(offer.id);

  if (offer.kind === 'seat' && offer.lobby_id != null && offer.seat_index != null) {
    const seat = db
      .prepare(`SELECT * FROM lobby_seats WHERE lobby_id = ? AND seat_index = ?`)
      .get(offer.lobby_id, offer.seat_index) as LobbySeatRow | undefined;
    if (seat && seat.status === 'invited' && seat.user_id === offer.user_a_id) {
      db.prepare(
        `UPDATE lobby_seats SET user_id = NULL, status = 'empty', invite_expires_at = NULL WHERE lobby_id = ? AND seat_index = ?`,
      ).run(offer.lobby_id, offer.seat_index);
      db.prepare(`UPDATE lobbies SET updated_at = ? WHERE id = ?`).run(t, offer.lobby_id);
    }
  }
}

export function getLobby(lobbyId: string): LobbyRow | undefined {
  return db.prepare(`SELECT * FROM lobbies WHERE id = ?`).get(lobbyId) as LobbyRow | undefined;
}

export function getSeats(lobbyId: string): LobbySeatRow[] {
  return db
    .prepare(`SELECT * FROM lobby_seats WHERE lobby_id = ? ORDER BY seat_index`)
    .all(lobbyId) as LobbySeatRow[];
}

export function publicLobby(lobby: LobbyRow, viewerId?: string) {
  const seats = getSeats(lobby.id).map((s) => {
    let user = null;
    if (s.user_id) {
      const u = db.prepare(`SELECT id, username, display_name FROM users WHERE id = ?`).get(s.user_id) as
        | { id: string; username: string; display_name: string }
        | undefined;
      if (u) user = userPublic(u);
    }
    return {
      seatIndex: s.seat_index,
      status: s.status,
      user,
      inviteExpiresAt: s.invite_expires_at,
      isYou: viewerId ? s.user_id === viewerId : false,
    };
  });
  const filled = seats.filter((s) => s.status === 'host' || s.status === 'accepted').length;
  return {
    id: lobby.id,
    hostId: lobby.host_id,
    partySize: lobby.party_size,
    status: lobby.status,
    seekingRandom: lobby.seeking_random === 1,
    gameId: lobby.game_id,
    createdAt: lobby.created_at,
    updatedAt: lobby.updated_at,
    seats,
    filledSeats: filled,
    ready: filled === lobby.party_size && lobby.status === 'open',
  };
}

export function userBusyInLobby(userId: string): LobbyRow | undefined {
  return db
    .prepare(
      `SELECT l.* FROM lobbies l
       JOIN lobby_seats s ON s.lobby_id = l.id
       WHERE l.status = 'open'
         AND s.user_id = ?
         AND s.status IN ('host', 'invited', 'accepted')
       LIMIT 1`,
    )
    .get(userId) as LobbyRow | undefined;
}

export function createLobby(host: UserRow, partySize: number) {
  if (![2, 3, 4].includes(partySize)) {
    return { ok: false as const, error: 'Grup boyutu 2, 3 veya 4 olmalı.' };
  }
  if (userBusyInLobby(host.id)) {
    return { ok: false as const, error: 'Zaten açık bir lobidesin.' };
  }
  const openGame = db
    .prepare(
      `SELECT id FROM games WHERE status IN ('pending','active')
       AND (challenger_id = ? OR opponent_id = ? OR (players_json IS NOT NULL AND players_json LIKE ?))
       LIMIT 1`,
    )
    .get(host.id, host.id, `%${host.id}%`);
  if (openGame) {
    return { ok: false as const, error: 'Zaten açık bir oyun/davetin var.' };
  }

  const id = uuid();
  const t = now();
  db.prepare(
    `INSERT INTO lobbies (id, host_id, party_size, status, seeking_random, game_id, created_at, updated_at)
     VALUES (?, ?, ?, 'open', 0, NULL, ?, ?)`,
  ).run(id, host.id, partySize, t, t);

  for (let i = 0; i < partySize; i++) {
    if (i === 0) {
      db.prepare(
        `INSERT INTO lobby_seats (lobby_id, seat_index, user_id, status, invite_expires_at) VALUES (?, ?, ?, 'host', NULL)`,
      ).run(id, i, host.id);
    } else {
      db.prepare(
        `INSERT INTO lobby_seats (lobby_id, seat_index, user_id, status, invite_expires_at) VALUES (?, ?, NULL, 'empty', NULL)`,
      ).run(id, i);
    }
  }

  leaveQueue(host.id);
  return { ok: true as const, lobby: publicLobby(getLobby(id)!, host.id) };
}

export function cancelLobby(lobbyId: string, userId: string) {
  const lobby = getLobby(lobbyId);
  if (!lobby) return { ok: false as const, error: 'Lobi yok.' };
  if (lobby.host_id !== userId) return { ok: false as const, error: 'Yalnızca kurucu iptal edebilir.' };
  if (lobby.status !== 'open') return { ok: false as const, error: 'Lobi zaten kapalı.' };
  const t = now();
  db.prepare(`UPDATE lobbies SET status = 'cancelled', seeking_random = 0, updated_at = ? WHERE id = ?`).run(
    t,
    lobbyId,
  );
  db.prepare(
    `UPDATE match_offers SET status = 'cancelled' WHERE lobby_id = ? AND status = 'pending'`,
  ).run(lobbyId);
  return { ok: true as const };
}

export function leaveLobby(lobbyId: string, userId: string) {
  const lobby = getLobby(lobbyId);
  if (!lobby || lobby.status !== 'open') return { ok: false as const, error: 'Lobi yok.' };
  if (lobby.host_id === userId) return cancelLobby(lobbyId, userId);

  const seat = db
    .prepare(`SELECT * FROM lobby_seats WHERE lobby_id = ? AND user_id = ?`)
    .get(lobbyId, userId) as LobbySeatRow | undefined;
  if (!seat) return { ok: false as const, error: 'Bu lobide değilsin.' };

  db.prepare(
    `UPDATE lobby_seats SET user_id = NULL, status = 'empty', invite_expires_at = NULL WHERE lobby_id = ? AND seat_index = ?`,
  ).run(lobbyId, seat.seat_index);
  db.prepare(`UPDATE lobbies SET updated_at = ? WHERE id = ?`).run(now(), lobbyId);
  db.prepare(
    `UPDATE match_offers SET status = 'cancelled' WHERE lobby_id = ? AND user_a_id = ? AND status = 'pending'`,
  ).run(lobbyId, userId);
  return { ok: true as const, lobby: publicLobby(getLobby(lobbyId)!, userId) };
}

export function inviteUsername(lobbyId: string, host: UserRow, username: string) {
  const lobby = getLobby(lobbyId);
  if (!lobby || lobby.status !== 'open') return { ok: false as const, error: 'Lobi yok.' };
  if (lobby.host_id !== host.id) return { ok: false as const, error: 'Yalnızca kurucu davet edebilir.' };

  const target = db
    .prepare(`SELECT * FROM users WHERE username = ? COLLATE NOCASE`)
    .get(username.trim()) as UserRow | undefined;
  if (!target) return { ok: false as const, error: 'Kullanıcı bulunamadı.' };
  if (target.id === host.id) return { ok: false as const, error: 'Kendini davet edemezsin.' };

  if (userBusyInLobby(target.id)) {
    return { ok: false as const, error: 'Bu kullanıcı zaten başka bir lobide.' };
  }

  const empty = db
    .prepare(
      `SELECT * FROM lobby_seats WHERE lobby_id = ? AND status = 'empty' ORDER BY seat_index LIMIT 1`,
    )
    .get(lobbyId) as LobbySeatRow | undefined;
  if (!empty) return { ok: false as const, error: 'Boş koltuk yok.' };

  const expires = now() + INVITE_TTL_MS;
  db.prepare(
    `UPDATE lobby_seats SET user_id = ?, status = 'invited', invite_expires_at = ? WHERE lobby_id = ? AND seat_index = ?`,
  ).run(target.id, expires, lobbyId, empty.seat_index);
  db.prepare(`UPDATE lobbies SET updated_at = ? WHERE id = ?`).run(now(), lobbyId);

  notifyUser(target.id, {
    ...pushCopy.invite(host.username),
    data: { type: 'lobby_invite', lobbyId },
  });

  return { ok: true as const, lobby: publicLobby(lobby, host.id) };
}

export function acceptLobbyInvite(lobbyId: string, user: UserRow) {
  cleanupExpired();
  const lobby = getLobby(lobbyId);
  if (!lobby || lobby.status !== 'open') return { ok: false as const, error: 'Lobi yok veya kapandı.' };

  const seat = db
    .prepare(`SELECT * FROM lobby_seats WHERE lobby_id = ? AND user_id = ? AND status = 'invited'`)
    .get(lobbyId, user.id) as LobbySeatRow | undefined;
  if (!seat) return { ok: false as const, error: 'Davet bulunamadı veya süresi doldu.' };
  if (seat.invite_expires_at && seat.invite_expires_at < now()) {
    expireSeatInvite(seat);
    return { ok: false as const, error: 'Davetin süresi doldu.' };
  }

  db.prepare(
    `UPDATE lobby_seats SET status = 'accepted', invite_expires_at = NULL WHERE lobby_id = ? AND seat_index = ?`,
  ).run(lobbyId, seat.seat_index);
  db.prepare(`UPDATE lobbies SET updated_at = ? WHERE id = ?`).run(now(), lobbyId);
  leaveQueue(user.id);

  const started = maybeStartLobby(lobbyId);
  if (started?.game) {
    const others = playerIdsFromGame(started.game).filter((id) => id !== user.id);
    notifyUsers(others, {
      ...pushCopy.accept(user.username),
      data: { type: 'game_started', gameId: started.game.id },
    });
  } else if (lobby.host_id !== user.id) {
    notifyUser(lobby.host_id, {
      ...pushCopy.accept(user.username),
      data: { type: 'lobby_accept', lobbyId },
    });
  }

  return {
    ok: true as const,
    lobby: publicLobby(getLobby(lobbyId)!, user.id),
    game: started?.game ?? null,
  };
}

export function declineLobbyInvite(lobbyId: string, user: UserRow) {
  const lobby = getLobby(lobbyId);
  if (!lobby || lobby.status !== 'open') return { ok: false as const, error: 'Lobi yok.' };

  const seat = db
    .prepare(`SELECT * FROM lobby_seats WHERE lobby_id = ? AND user_id = ? AND status = 'invited'`)
    .get(lobbyId, user.id) as LobbySeatRow | undefined;
  if (!seat) return { ok: false as const, error: 'Davet yok.' };

  expireSeatInvite(seat);
  if (lobby.host_id !== user.id) {
    notifyUser(lobby.host_id, {
      ...pushCopy.decline(user.username),
      data: { type: 'lobby_decline', lobbyId },
    });
  }
  return { ok: true as const };
}

function playerIdsFromGame(game: { players_json: string | null; challenger_id: string; opponent_id: string }) {
  if (game.players_json) {
    try {
      const parsed = JSON.parse(game.players_json) as string[];
      if (Array.isArray(parsed) && parsed.length >= 2) return parsed;
    } catch {
      /* fall through */
    }
  }
  return [game.challenger_id, game.opponent_id];
}

function expireSeatInvite(seat: LobbySeatRow) {
  db.prepare(
    `UPDATE lobby_seats SET user_id = NULL, status = 'empty', invite_expires_at = NULL WHERE lobby_id = ? AND seat_index = ?`,
  ).run(seat.lobby_id, seat.seat_index);
  db.prepare(`UPDATE lobbies SET updated_at = ? WHERE id = ?`).run(now(), seat.lobby_id);
}

export function setSeekingRandom(lobbyId: string, hostId: string, seeking: boolean) {
  const lobby = getLobby(lobbyId);
  if (!lobby || lobby.status !== 'open') return { ok: false as const, error: 'Lobi yok.' };
  if (lobby.host_id !== hostId) return { ok: false as const, error: 'Yetki yok.' };
  db.prepare(`UPDATE lobbies SET seeking_random = ?, updated_at = ? WHERE id = ?`).run(
    seeking ? 1 : 0,
    now(),
    lobbyId,
  );
  if (seeking) tryMatch();
  return { ok: true as const, lobby: publicLobby(getLobby(lobbyId)!, hostId) };
}

export function joinQueue(user: UserRow) {
  cleanupExpired();
  if (userBusyInLobby(user.id)) {
    return { ok: false as const, error: 'Önce lobiden ayrıl.' };
  }
  const t = now();
  db.prepare(
    `INSERT INTO match_queue (user_id, joined_at) VALUES (?, ?)
     ON CONFLICT(user_id) DO UPDATE SET joined_at = excluded.joined_at`,
  ).run(user.id, t);
  heartbeat(user.id);
  tryMatch();
  return { ok: true as const, queued: true };
}

export function leaveQueue(userId: string) {
  db.prepare(`DELETE FROM match_queue WHERE user_id = ?`).run(userId);
}

function createDuoOffer(userA: string, userB: string) {
  const id = uuid();
  const t = now();
  db.prepare(
    `INSERT INTO match_offers
      (id, kind, lobby_id, seat_index, user_a_id, user_b_id, status_a, status_b, status, expires_at, created_at)
     VALUES (?, 'duo', NULL, NULL, ?, ?, 'pending', 'pending', 'pending', ?, ?)`,
  ).run(id, userA, userB, t + MATCH_OFFER_TTL_MS, t);
  db.prepare(`DELETE FROM match_queue WHERE user_id IN (?, ?)`).run(userA, userB);
  const a = db.prepare(`SELECT username FROM users WHERE id = ?`).get(userA) as { username: string } | undefined;
  const b = db.prepare(`SELECT username FROM users WHERE id = ?`).get(userB) as { username: string } | undefined;
  if (b) {
    notifyUser(userA, {
      ...pushCopy.matchReady(b.username),
      data: { type: 'match_offer', offerId: id },
    });
  }
  if (a) {
    notifyUser(userB, {
      ...pushCopy.matchReady(a.username),
      data: { type: 'match_offer', offerId: id },
    });
  }
  return id;
}

function createSeatOffer(lobbyId: string, seatIndex: number, userId: string) {
  const id = uuid();
  const t = now();
  const expires = t + MATCH_OFFER_TTL_MS;
  db.prepare(
    `UPDATE lobby_seats SET user_id = ?, status = 'invited', invite_expires_at = ? WHERE lobby_id = ? AND seat_index = ?`,
  ).run(userId, expires, lobbyId, seatIndex);
  db.prepare(`UPDATE lobbies SET updated_at = ? WHERE id = ?`).run(t, lobbyId);
  db.prepare(
    `INSERT INTO match_offers
      (id, kind, lobby_id, seat_index, user_a_id, user_b_id, status_a, status_b, status, expires_at, created_at)
     VALUES (?, 'seat', ?, ?, ?, NULL, 'pending', 'accepted', 'pending', ?, ?)`,
  ).run(id, lobbyId, seatIndex, userId, expires, t);
  db.prepare(`DELETE FROM match_queue WHERE user_id = ?`).run(userId);
  const lobby = getLobby(lobbyId);
  const host = lobby
    ? (db.prepare(`SELECT username FROM users WHERE id = ?`).get(lobby.host_id) as
        | { username: string }
        | undefined)
    : undefined;
  notifyUser(userId, {
    ...pushCopy.matchReady(host?.username ?? 'bir oyuncu'),
    data: { type: 'match_offer', offerId: id, lobbyId },
  });
  return id;
}

export function tryMatch() {
  cleanupExpired();

  // 1) Fill open lobby seats that seek random
  const seeking = db
    .prepare(`SELECT * FROM lobbies WHERE status = 'open' AND seeking_random = 1 ORDER BY created_at`)
    .all() as LobbyRow[];

  for (const lobby of seeking) {
    const emptySeats = db
      .prepare(
        `SELECT * FROM lobby_seats WHERE lobby_id = ? AND status = 'empty' ORDER BY seat_index`,
      )
      .all(lobby.id) as LobbySeatRow[];
    if (emptySeats.length === 0) {
      db.prepare(`UPDATE lobbies SET seeking_random = 0, updated_at = ? WHERE id = ?`).run(now(), lobby.id);
      continue;
    }

    for (const seat of emptySeats) {
      const candidate = db
        .prepare(
          `SELECT q.user_id FROM match_queue q
           WHERE q.user_id != ?
             AND q.user_id NOT IN (
               SELECT user_id FROM lobby_seats WHERE lobby_id = ? AND user_id IS NOT NULL
             )
           ORDER BY q.joined_at
           LIMIT 1`,
        )
        .get(lobby.host_id, lobby.id) as { user_id: string } | undefined;
      if (!candidate) break;
      if (!isOnline(candidate.user_id)) {
        leaveQueue(candidate.user_id);
        continue;
      }
      createSeatOffer(lobby.id, seat.seat_index, candidate.user_id);
    }
  }

  // 2) Pair solo queue into duo offers (1v1)
  const queued = db
    .prepare(`SELECT user_id FROM match_queue ORDER BY joined_at`)
    .all() as Array<{ user_id: string }>;
  const onlineQueued = queued.filter((q) => isOnline(q.user_id)).map((q) => q.user_id);
  for (let i = 0; i + 1 < onlineQueued.length; i += 2) {
    const a = onlineQueued[i]!;
    const b = onlineQueued[i + 1]!;
    // Skip if either already got a seat offer this round
    const stillA = db.prepare(`SELECT 1 FROM match_queue WHERE user_id = ?`).get(a);
    const stillB = db.prepare(`SELECT 1 FROM match_queue WHERE user_id = ?`).get(b);
    if (!stillA || !stillB) continue;
    createDuoOffer(a, b);
  }
}

export function acceptMatchOffer(offerId: string, user: UserRow) {
  cleanupExpired();
  const offer = db.prepare(`SELECT * FROM match_offers WHERE id = ?`).get(offerId) as
    | MatchOfferRow
    | undefined;
  if (!offer) return { ok: false as const, error: 'Eşleşme yok.' };
  if (offer.status !== 'pending') return { ok: false as const, error: 'Eşleşme artık geçerli değil.' };
  if (offer.expires_at < now()) {
    expireOffer(offer);
    return { ok: false as const, error: 'Eşleşmenin süresi doldu.' };
  }

  if (offer.kind === 'duo') {
    if (user.id !== offer.user_a_id && user.id !== offer.user_b_id) {
      return { ok: false as const, error: 'Yetki yok.' };
    }
    if (user.id === offer.user_a_id) {
      db.prepare(`UPDATE match_offers SET status_a = 'accepted' WHERE id = ?`).run(offerId);
    } else {
      db.prepare(`UPDATE match_offers SET status_b = 'accepted' WHERE id = ?`).run(offerId);
    }
    const fresh = db.prepare(`SELECT * FROM match_offers WHERE id = ?`).get(offerId) as MatchOfferRow;
    if (fresh.status_a === 'accepted' && fresh.status_b === 'accepted') {
      db.prepare(`UPDATE match_offers SET status = 'accepted' WHERE id = ?`).run(offerId);
      const game = startDuoGame(fresh.user_a_id, fresh.user_b_id!);
      const otherId = user.id === fresh.user_a_id ? fresh.user_b_id! : fresh.user_a_id;
      notifyUser(otherId, {
        ...pushCopy.accept(user.username),
        data: { type: 'accept', gameId: game.id },
      });
      return { ok: true as const, game: publicGamePayload(game, user), offer: fresh };
    }
    const waitingOther = user.id === offer.user_a_id ? offer.user_b_id : offer.user_a_id;
    if (waitingOther) {
      notifyUser(waitingOther, {
        ...pushCopy.accept(user.username),
        data: { type: 'match_accept', offerId },
      });
    }
    return { ok: true as const, game: null, waiting: true };
  }

  // seat offer: user_a is the queued player; accepting fills the seat
  if (offer.user_a_id !== user.id) return { ok: false as const, error: 'Yetki yok.' };
  if (!offer.lobby_id || offer.seat_index == null) {
    return { ok: false as const, error: 'Geçersiz eşleşme.' };
  }
  db.prepare(`UPDATE match_offers SET status_a = 'accepted', status = 'accepted' WHERE id = ?`).run(offerId);
  db.prepare(
    `UPDATE lobby_seats SET status = 'accepted', invite_expires_at = NULL WHERE lobby_id = ? AND seat_index = ?`,
  ).run(offer.lobby_id, offer.seat_index);
  db.prepare(`UPDATE lobbies SET updated_at = ? WHERE id = ?`).run(now(), offer.lobby_id);

  const lobby = getLobby(offer.lobby_id);
  const started = maybeStartLobby(offer.lobby_id);
  if (started?.game) {
    const others = playerIdsFromGame(started.game).filter((id) => id !== user.id);
    notifyUsers(others, {
      ...pushCopy.accept(user.username),
      data: { type: 'game_started', gameId: started.game.id },
    });
  } else if (lobby && lobby.host_id !== user.id) {
    notifyUser(lobby.host_id, {
      ...pushCopy.accept(user.username),
      data: { type: 'lobby_accept', lobbyId: offer.lobby_id },
    });
  }
  return {
    ok: true as const,
    game: started?.game ? publicGamePayload(started.game, user) : null,
    lobby: publicLobby(getLobby(offer.lobby_id)!, user.id),
  };
}

export function declineMatchOffer(offerId: string, user: UserRow) {
  const offer = db.prepare(`SELECT * FROM match_offers WHERE id = ?`).get(offerId) as
    | MatchOfferRow
    | undefined;
  if (!offer) return { ok: false as const, error: 'Eşleşme yok.' };
  if (offer.status !== 'pending') return { ok: false as const, error: 'Eşleşme kapalı.' };

  if (offer.kind === 'duo') {
    if (user.id !== offer.user_a_id && user.id !== offer.user_b_id) {
      return { ok: false as const, error: 'Yetki yok.' };
    }
    db.prepare(`UPDATE match_offers SET status = 'declined' WHERE id = ?`).run(offerId);
    // Re-queue the other player who didn't decline (optional UX: both leave)
    const other = user.id === offer.user_a_id ? offer.user_b_id : offer.user_a_id;
    if (other) {
      db.prepare(
        `INSERT INTO match_queue (user_id, joined_at) VALUES (?, ?)
         ON CONFLICT(user_id) DO UPDATE SET joined_at = excluded.joined_at`,
      ).run(other, now());
    }
    return { ok: true as const };
  }

  if (offer.user_a_id !== user.id) return { ok: false as const, error: 'Yetki yok.' };
  db.prepare(`UPDATE match_offers SET status = 'declined', status_a = 'declined' WHERE id = ?`).run(offerId);
  if (offer.lobby_id != null && offer.seat_index != null) {
    db.prepare(
      `UPDATE lobby_seats SET user_id = NULL, status = 'empty', invite_expires_at = NULL WHERE lobby_id = ? AND seat_index = ?`,
    ).run(offer.lobby_id, offer.seat_index);
    db.prepare(`UPDATE lobbies SET updated_at = ? WHERE id = ?`).run(now(), offer.lobby_id);
  }
  return { ok: true as const };
}

function startDuoGame(userAId: string, userBId: string) {
  const a = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userAId) as UserRow;
  const b = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userBId) as UserRow;
  const id = uuid();
  const t = now();
  const players = [a.id, b.id];
  const state = startMultiGameState([a, b]);
  db.prepare(
    `INSERT INTO games (id, challenger_id, opponent_id, status, challenger_seat, state_json, players_json, lobby_id, updated_at, created_at)
     VALUES (?, ?, ?, 'active', 0, ?, ?, NULL, ?, ?)`,
  ).run(id, a.id, b.id, JSON.stringify(state), JSON.stringify(players), t, t);
  ensureFriendship(a.id, b.id);
  return getGame(id)!;
}

function ensureFriendship(a: string, b: string) {
  const t = now();
  db.prepare(`INSERT OR IGNORE INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)`).run(a, b, t);
  db.prepare(`INSERT OR IGNORE INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)`).run(b, a, t);
}

export function maybeStartLobby(lobbyId: string) {
  const lobby = getLobby(lobbyId);
  if (!lobby || lobby.status !== 'open') return null;
  const seats = getSeats(lobbyId);
  if (seats.length !== lobby.party_size) return null;
  const ready = seats.every((s) => s.status === 'host' || s.status === 'accepted');
  if (!ready) return null;
  if (seats.some((s) => !s.user_id)) return null;

  const users = seats.map((s) => db.prepare(`SELECT * FROM users WHERE id = ?`).get(s.user_id!) as UserRow);
  const id = uuid();
  const t = now();
  const playerIds = users.map((u) => u.id);
  const state = startMultiGameState(users);
  const challenger = users[0]!;
  const opponent = users[1]!;

  db.prepare(
    `INSERT INTO games (id, challenger_id, opponent_id, status, challenger_seat, state_json, players_json, lobby_id, updated_at, created_at)
     VALUES (?, ?, ?, 'active', 0, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    challenger.id,
    opponent.id,
    JSON.stringify(state),
    JSON.stringify(playerIds),
    lobbyId,
    t,
    t,
  );
  db.prepare(
    `UPDATE lobbies SET status = 'started', seeking_random = 0, game_id = ?, updated_at = ? WHERE id = ?`,
  ).run(id, t, lobbyId);

  for (let i = 0; i < users.length; i++) {
    for (let j = i + 1; j < users.length; j++) {
      ensureFriendship(users[i]!.id, users[j]!.id);
    }
  }

  return { game: getGame(id)! };
}

export function publicOffer(offer: MatchOfferRow, viewerId: string) {
  const otherId =
    offer.kind === 'duo'
      ? viewerId === offer.user_a_id
        ? offer.user_b_id
        : offer.user_a_id
      : offer.lobby_id
        ? (getLobby(offer.lobby_id)?.host_id ?? null)
        : null;
  let other = null;
  if (otherId) {
    const u = db.prepare(`SELECT id, username, display_name FROM users WHERE id = ?`).get(otherId) as
      | { id: string; username: string; display_name: string }
      | undefined;
    if (u) other = userPublic(u);
  }
  const myStatus =
    viewerId === offer.user_a_id ? offer.status_a : viewerId === offer.user_b_id ? offer.status_b : null;
  return {
    id: offer.id,
    kind: offer.kind,
    status: offer.status,
    myStatus,
    expiresAt: offer.expires_at,
    other,
    lobbyId: offer.lobby_id,
    seatIndex: offer.seat_index,
    partySize: offer.lobby_id ? getLobby(offer.lobby_id)?.party_size ?? null : 2,
  };
}

export function getMatchStatus(user: UserRow) {
  cleanupExpired();
  tryMatch();
  heartbeat(user.id);

  const queueRow = db
    .prepare(`SELECT joined_at FROM match_queue WHERE user_id = ?`)
    .get(user.id) as { joined_at: number } | undefined;
  const queued = !!queueRow;
  const searchExpiresAt = queueRow ? queueRow.joined_at + QUEUE_SEARCH_TTL_MS : null;
  const lobby = userBusyInLobby(user.id);
  const offers = db
    .prepare(
      `SELECT * FROM match_offers
       WHERE status = 'pending'
         AND (user_a_id = ? OR user_b_id = ?)
       ORDER BY created_at DESC`,
    )
    .all(user.id, user.id) as MatchOfferRow[];

  // Incoming username invites (seat status invited, not from match_offers seat kind necessarily)
  const invites = db
    .prepare(
      `SELECT l.id AS lobby_id FROM lobbies l
       JOIN lobby_seats s ON s.lobby_id = l.id
       WHERE l.status = 'open' AND s.user_id = ? AND s.status = 'invited'`,
    )
    .all(user.id) as Array<{ lobby_id: string }>;

  const startedLobby = db
    .prepare(
      `SELECT game_id FROM lobbies
       WHERE status = 'started' AND game_id IS NOT NULL
         AND id IN (SELECT lobby_id FROM lobby_seats WHERE user_id = ?)
       ORDER BY updated_at DESC LIMIT 1`,
    )
    .get(user.id) as { game_id: string } | undefined;

  const recentGame = db
    .prepare(
      `SELECT id FROM games
       WHERE status = 'active'
         AND (
           challenger_id = ? OR opponent_id = ?
           OR (players_json IS NOT NULL AND players_json LIKE ?)
         )
       ORDER BY updated_at DESC LIMIT 1`,
    )
    .get(user.id, user.id, `%${user.id}%`) as { id: string } | undefined;

  const activeGameId = startedLobby?.game_id ?? recentGame?.id ?? lobby?.game_id ?? null;

  return {
    online: true,
    queued,
    searchExpiresAt,
    lobby: lobby ? publicLobby(lobby, user.id) : null,
    offers: offers.map((o) => publicOffer(o, user.id)),
    lobbyInvites: invites.map((i) => publicLobby(getLobby(i.lobby_id)!, user.id)),
    activeGameId,
  };
}
