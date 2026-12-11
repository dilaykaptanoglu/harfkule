import assert from 'node:assert/strict';
import { db } from './db.js';
import { getGame, parseState, saveState } from './gameService.js';
import type { Letter, Tile } from '../../src/game/types';

const BASE = process.env.API_URL || 'http://127.0.0.1:8787';

async function json(path: string, init?: RequestInit & { token?: string }) {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...(init?.headers as Record<string, string>),
  };
  if (init?.token) headers.authorization = `Bearer ${init.token}`;
  const res = await fetch(`${BASE}${path}`, { ...init, headers });
  const body = await res.json().catch(() => ({}));
  return { res, body };
}

function mk(letter: Letter, id: string): Tile {
  const points: Record<Letter, number> = {
    A: 1, B: 3, C: 4, Ç: 4, D: 3, E: 1, F: 7, G: 5, Ğ: 8, H: 5, I: 2, İ: 1, J: 10,
    K: 1, L: 1, M: 2, N: 1, O: 2, Ö: 7, P: 5, R: 1, S: 2, Ş: 4, T: 1, U: 2, Ü: 3,
    V: 7, Y: 3, Z: 4,
  };
  return { id, letter, points: points[letter], isBlank: false };
}

async function main() {
  const health = await fetch(`${BASE}/health`);
  assert.equal(health.status, 200);

  const u1 = `oyuncu_${Date.now().toString(36)}`;
  const u2 = `rakip_${Date.now().toString(36)}`;

  const a = await json('/auth/register', { method: 'POST', body: JSON.stringify({ username: u1 }) });
  assert.equal(a.res.status, 201, JSON.stringify(a.body));
  const b = await json('/auth/register', { method: 'POST', body: JSON.stringify({ username: u2 }) });
  assert.equal(b.res.status, 201, JSON.stringify(b.body));

  const tokenA = a.body.token as string;
  const tokenB = b.body.token as string;

  const add = await json('/friends/add', {
    method: 'POST',
    token: tokenA,
    body: JSON.stringify({ username: u2 }),
  });
  assert.equal(add.res.status, 200, JSON.stringify(add.body));

  const earlyPush = `ExponentPushToken[smoke_early_${Date.now().toString(36)}]`;
  const earlyReg = await json('/auth/push-token', {
    method: 'POST',
    token: tokenB,
    body: JSON.stringify({ token: earlyPush }),
  });
  assert.equal(earlyReg.res.status, 200, JSON.stringify(earlyReg.body));

  const challenge = await json('/games/challenge', {
    method: 'POST',
    token: tokenA,
    body: JSON.stringify({ username: u2 }),
  });
  assert.equal(challenge.res.status, 201, JSON.stringify(challenge.body));
  const gameId = challenge.body.game.id as string;

  const accept = await json(`/games/${gameId}/accept`, { method: 'POST', token: tokenB });
  assert.equal(accept.res.status, 200, JSON.stringify(accept.body));
  assert.equal(accept.body.game.status, 'active');
  assert.ok(accept.body.game.view);
  assert.equal(accept.body.game.view.players[accept.body.game.you.seat].rack.length, 7);
  const otherSeat = 1 - accept.body.game.you.seat;
  assert.equal(accept.body.game.view.players[otherSeat].rack.length, 0);
  assert.equal(accept.body.game.view.players[otherSeat].rackCount, 7);

  // Force seat 0 rack to KİTAPEL and play KİTAP across center
  const row = getGame(gameId)!;
  const state = parseState(row);
  state.players[0].rack = [
    mk('K', '1'),
    mk('İ', '2'),
    mk('T', '3'),
    mk('A', '4'),
    mk('P', '5'),
    mk('E', '6'),
    mk('L', '7'),
  ];
  saveState(gameId, state);

  const g0 = await json(`/games/${gameId}`, { token: tokenA });
  const seatA = g0.body.game.you.seat as 0 | 1;
  assert.equal(seatA, 0);

  const pending = [
    { tileId: '1', row: 7, col: 5 },
    { tileId: '2', row: 7, col: 6 },
    { tileId: '3', row: 7, col: 7 },
    { tileId: '4', row: 7, col: 8 },
    { tileId: '5', row: 7, col: 9 },
  ];
  const play = await json(`/games/${gameId}/move`, {
    method: 'POST',
    token: tokenA,
    body: JSON.stringify({ type: 'play', pending }),
  });
  assert.equal(play.res.status, 200, JSON.stringify(play.body));
  assert.ok(play.body.game.view.lastWords.includes('KİTAP'));
  assert.ok(play.body.game.view.lastMoveScore > 0);
  assert.equal(play.body.game.view.isYourTurn, false);

  const gB = await json(`/games/${gameId}`, { token: tokenB });
  assert.equal(gB.body.game.view.isYourTurn, true);
  assert.ok(gB.body.game.view.board[7][7].tile);

  const friends = await json('/friends', { token: tokenB });
  assert.ok(friends.body.friends.some((f: { username: string }) => f.username === u1));

  // --- Matchmaking: random 1v1 mutual accept ---
  const u3 = `mm_a_${Date.now().toString(36)}`;
  const u4 = `mm_b_${Date.now().toString(36)}`;
  const c = await json('/auth/register', { method: 'POST', body: JSON.stringify({ username: u3 }) });
  const d = await json('/auth/register', { method: 'POST', body: JSON.stringify({ username: u4 }) });
  assert.equal(c.res.status, 201, JSON.stringify(c.body));
  assert.equal(d.res.status, 201, JSON.stringify(d.body));
  const tokenC = c.body.token as string;
  const tokenD = d.body.token as string;

  await json('/match/heartbeat', { method: 'POST', token: tokenC });
  await json('/match/heartbeat', { method: 'POST', token: tokenD });
  const q1 = await json('/match/queue', { method: 'POST', token: tokenC });
  assert.equal(q1.res.status, 200, JSON.stringify(q1.body));
  const q2 = await json('/match/queue', { method: 'POST', token: tokenD });
  assert.equal(q2.res.status, 200, JSON.stringify(q2.body));

  const stC = await json('/match/status', { token: tokenC });
  const stD = await json('/match/status', { token: tokenD });
  assert.ok(stC.body.offers?.length >= 1, JSON.stringify(stC.body));
  assert.ok(stD.body.offers?.length >= 1, JSON.stringify(stD.body));
  const offerId = stC.body.offers[0].id as string;

  const accC = await json(`/match/offers/${offerId}/accept`, { method: 'POST', token: tokenC });
  assert.equal(accC.res.status, 200, JSON.stringify(accC.body));
  const accD = await json(`/match/offers/${offerId}/accept`, { method: 'POST', token: tokenD });
  assert.equal(accD.res.status, 200, JSON.stringify(accD.body));
  assert.ok(accD.body.game?.id || accC.body.game?.id);
  const mmGameId = (accD.body.game?.id || accC.body.game?.id) as string;
  assert.equal((accD.body.game || accC.body.game).status, 'active');

  // --- Group lobby: host + username invite + random seat ---
  const u5 = `grp_h_${Date.now().toString(36)}`;
  const u6 = `grp_i_${Date.now().toString(36)}`;
  const u7 = `grp_r_${Date.now().toString(36)}`;
  const e = await json('/auth/register', { method: 'POST', body: JSON.stringify({ username: u5 }) });
  const f = await json('/auth/register', { method: 'POST', body: JSON.stringify({ username: u6 }) });
  const gUser = await json('/auth/register', { method: 'POST', body: JSON.stringify({ username: u7 }) });
  const tokenE = e.body.token as string;
  const tokenF = f.body.token as string;
  const tokenG = gUser.body.token as string;

  const lobbyRes = await json('/match/lobbies', {
    method: 'POST',
    token: tokenE,
    body: JSON.stringify({ partySize: 3 }),
  });
  assert.equal(lobbyRes.res.status, 201, JSON.stringify(lobbyRes.body));
  const lobbyId = lobbyRes.body.lobby.id as string;

  const inv = await json(`/match/lobbies/${lobbyId}/invite`, {
    method: 'POST',
    token: tokenE,
    body: JSON.stringify({ username: u6 }),
  });
  assert.equal(inv.res.status, 200, JSON.stringify(inv.body));

  const accInv = await json(`/match/lobbies/${lobbyId}/accept`, { method: 'POST', token: tokenF });
  assert.equal(accInv.res.status, 200, JSON.stringify(accInv.body));

  await json('/match/heartbeat', { method: 'POST', token: tokenG });
  const seek = await json(`/match/lobbies/${lobbyId}/seek-random`, {
    method: 'POST',
    token: tokenE,
    body: JSON.stringify({ seeking: true }),
  });
  assert.equal(seek.res.status, 200, JSON.stringify(seek.body));

  const qG = await json('/match/queue', { method: 'POST', token: tokenG });
  assert.equal(qG.res.status, 200, JSON.stringify(qG.body));
  const stG = await json('/match/status', { token: tokenG });
  assert.ok(stG.body.offers?.length >= 1 || stG.body.lobbyInvites?.length >= 1, JSON.stringify(stG.body));

  let groupGameId: string | null = null;
  if (stG.body.offers?.length) {
    const seatOffer = stG.body.offers[0].id as string;
    const accSeat = await json(`/match/offers/${seatOffer}/accept`, { method: 'POST', token: tokenG });
    assert.equal(accSeat.res.status, 200, JSON.stringify(accSeat.body));
    groupGameId = accSeat.body.game?.id ?? null;
  } else {
    const lid = stG.body.lobbyInvites[0].id as string;
    const accSeat = await json(`/match/lobbies/${lid}/accept`, { method: 'POST', token: tokenG });
    assert.equal(accSeat.res.status, 200, JSON.stringify(accSeat.body));
    groupGameId = accSeat.body.game?.id ?? null;
  }

  // Poll host status if game not returned on last accept
  if (!groupGameId) {
    const stE = await json('/match/status', { token: tokenE });
    groupGameId = stE.body.activeGameId;
  }
  assert.ok(groupGameId, 'group game should start');
  const gGame = await json(`/games/${groupGameId}`, { token: tokenE });
  assert.equal(gGame.body.game.status, 'active');
  assert.equal(gGame.body.game.view.players.length, 3);

  // Missing username → bulunamadı
  const uMissHost = `miss_h_${Date.now().toString(36)}`;
  const mh = await json('/auth/register', {
    method: 'POST',
    body: JSON.stringify({ username: uMissHost }),
  });
  const lobby2 = await json('/match/lobbies', {
    method: 'POST',
    token: mh.body.token,
    body: JSON.stringify({ partySize: 3 }),
  });
  assert.equal(lobby2.res.status, 201, JSON.stringify(lobby2.body));
  const missInv = await json(`/match/lobbies/${lobby2.body.lobby.id}/invite`, {
    method: 'POST',
    token: mh.body.token,
    body: JSON.stringify({ username: 'yok_boyle_biri_zzz' }),
  });
  assert.equal(missInv.res.status, 404);
  assert.match(String(missInv.body.error), /bulunamadı/i);

  // --- Push token register / clear ---
  const pushTok = `ExponentPushToken[smoke_${Date.now().toString(36)}]`;
  const regPush = await json('/auth/push-token', {
    method: 'POST',
    token: tokenB,
    body: JSON.stringify({ token: pushTok }),
  });
  assert.equal(regPush.res.status, 200, JSON.stringify(regPush.body));
  const pushRow = db
    .prepare(`SELECT user_id FROM device_tokens WHERE token = ?`)
    .get(pushTok) as { user_id: string } | undefined;
  assert.ok(pushRow);
  assert.equal(pushRow.user_id, b.body.user.id);

  const badPush = await json('/auth/push-token', {
    method: 'POST',
    token: tokenB,
    body: JSON.stringify({ token: 'not-a-token' }),
  });
  assert.equal(badPush.res.status, 400);

  const unreg = await json(`/auth/push-token?token=${encodeURIComponent(pushTok)}`, {
    method: 'DELETE',
    token: tokenB,
  });
  assert.equal(unreg.res.status, 200, JSON.stringify(unreg.body));
  assert.equal(db.prepare(`SELECT 1 FROM device_tokens WHERE token = ?`).get(pushTok), undefined);

  // --- Default unique username + silent restore ---
  const sug1 = await json('/auth/suggest-username');
  assert.equal(sug1.res.status, 200, JSON.stringify(sug1.body));
  assert.match(String(sug1.body.username), /^oyuncu[0-9]+$/);
  const sug2 = await json('/auth/suggest-username');
  assert.equal(sug2.res.status, 200);

  const deviceId = `dev_smoke_${Date.now().toString(36)}`;
  const deviceSecret = `sec_smoke_${Date.now().toString(36)}`;
  const uRestore = `keep_${Date.now().toString(36)}`.slice(0, 20);
  const created = await json('/auth/register', {
    method: 'POST',
    body: JSON.stringify({ username: uRestore, deviceId, deviceSecret }),
  });
  assert.equal(created.res.status, 201, JSON.stringify(created.body));

  const stillValid = await json('/auth/restore', {
    method: 'POST',
    body: JSON.stringify({
      username: uRestore,
      token: created.body.token,
      deviceId,
      deviceSecret,
    }),
  });
  assert.equal(stillValid.res.status, 200, JSON.stringify(stillValid.body));
  assert.equal(stillValid.body.user.username, uRestore);
  assert.equal(stillValid.body.token, created.body.token);

  const byDevice = await json('/auth/restore', {
    method: 'POST',
    body: JSON.stringify({
      username: uRestore,
      token: 'stale-token',
      deviceId,
      deviceSecret,
    }),
  });
  assert.equal(byDevice.res.status, 200, JSON.stringify(byDevice.body));
  assert.equal(byDevice.body.user.username, uRestore);
  assert.notEqual(byDevice.body.token, 'stale-token');

  db.prepare(`DELETE FROM users WHERE username = ? COLLATE NOCASE`).run(uRestore);
  const recreated = await json('/auth/restore', {
    method: 'POST',
    body: JSON.stringify({
      username: uRestore,
      token: byDevice.body.token,
      deviceId,
      deviceSecret,
    }),
  });
  assert.equal(recreated.res.status, 201, JSON.stringify(recreated.body));
  assert.equal(recreated.body.user.username, uRestore);

  const takenName = `taken_${Date.now().toString(36)}`.slice(0, 20);
  const owner = await json('/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      username: takenName,
      deviceId: 'other_dev',
      deviceSecret: 'other_sec',
    }),
  });
  assert.equal(owner.res.status, 201, JSON.stringify(owner.body));
  const renamed = await json('/auth/restore', {
    method: 'POST',
    body: JSON.stringify({
      username: takenName,
      token: 'gone',
      deviceId: 'wiped_dev',
      deviceSecret: 'wiped_sec',
    }),
  });
  assert.equal(renamed.res.status, 201, JSON.stringify(renamed.body));
  assert.notEqual(renamed.body.user.username, takenName);
  assert.equal(renamed.body.usernameChanged, true);

  const meAfter = await json('/auth/me', { token: recreated.body.token });
  assert.equal(meAfter.res.status, 200, JSON.stringify(meAfter.body));
  assert.equal(meAfter.body.user.username, uRestore);

  console.log('server smoke ok', {
    u1,
    u2,
    gameId,
    mmGameId,
    groupGameId,
    score: play.body.game.view.players[0].score,
    words: play.body.game.view.lastWords,
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
