import { Router } from 'express';
import { requireAuth, type AuthedRequest } from '../auth.js';
import {
  acceptLobbyInvite,
  acceptMatchOffer,
  cancelLobby,
  createLobby,
  declineLobbyInvite,
  declineMatchOffer,
  getLobby,
  getMatchStatus,
  heartbeat,
  inviteUsername,
  joinQueue,
  leaveLobby,
  leaveQueue,
  publicLobby,
  setSeekingRandom,
} from '../matchService.js';

export const matchRouter = Router();
matchRouter.use(requireAuth);

matchRouter.post('/heartbeat', (req, res) => {
  const user = (req as AuthedRequest).user;
  heartbeat(user.id);
  res.json({ ok: true, online: true });
});

matchRouter.get('/status', (req, res) => {
  const user = (req as AuthedRequest).user;
  res.json(getMatchStatus(user));
});

matchRouter.post('/queue', (req, res) => {
  const user = (req as AuthedRequest).user;
  const result = joinQueue(user);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json({ ...result, ...getMatchStatus(user) });
});

matchRouter.delete('/queue', (req, res) => {
  const user = (req as AuthedRequest).user;
  leaveQueue(user.id);
  res.json({ ok: true, queued: false });
});

matchRouter.post('/offers/:id/accept', (req, res) => {
  const user = (req as unknown as AuthedRequest).user;
  const result = acceptMatchOffer(String(req.params.id), user);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json(result);
});

matchRouter.post('/offers/:id/decline', (req, res) => {
  const user = (req as unknown as AuthedRequest).user;
  const result = declineMatchOffer(String(req.params.id), user);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json(result);
});

matchRouter.post('/lobbies', (req, res) => {
  const user = (req as AuthedRequest).user;
  const partySize = Number(req.body?.partySize ?? 2);
  const result = createLobby(user, partySize);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.status(201).json(result);
});

matchRouter.get('/lobbies/:id', (req, res) => {
  const user = (req as unknown as AuthedRequest).user;
  const lobby = getLobby(String(req.params.id));
  if (!lobby) {
    res.status(404).json({ error: 'Lobi yok.' });
    return;
  }
  res.json({ lobby: publicLobby(lobby, user.id) });
});

matchRouter.post('/lobbies/:id/invite', (req, res) => {
  const user = (req as unknown as AuthedRequest).user;
  const username = String(req.body?.username ?? '');
  const result = inviteUsername(String(req.params.id), user, username);
  if (!result.ok) {
    const status = result.error.includes('bulunamadı') ? 404 : 400;
    res.status(status).json({ error: result.error });
    return;
  }
  res.json(result);
});

matchRouter.post('/lobbies/:id/seek-random', (req, res) => {
  const user = (req as unknown as AuthedRequest).user;
  const seeking = req.body?.seeking !== false;
  const result = setSeekingRandom(String(req.params.id), user.id, seeking);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json(result);
});

matchRouter.post('/lobbies/:id/accept', (req, res) => {
  const user = (req as unknown as AuthedRequest).user;
  const result = acceptLobbyInvite(String(req.params.id), user);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json(result);
});

matchRouter.post('/lobbies/:id/decline', (req, res) => {
  const user = (req as unknown as AuthedRequest).user;
  const result = declineLobbyInvite(String(req.params.id), user);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json(result);
});

matchRouter.post('/lobbies/:id/leave', (req, res) => {
  const user = (req as unknown as AuthedRequest).user;
  const result = leaveLobby(String(req.params.id), user.id);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json(result);
});

matchRouter.post('/lobbies/:id/cancel', (req, res) => {
  const user = (req as unknown as AuthedRequest).user;
  const result = cancelLobby(String(req.params.id), user.id);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json(result);
});
