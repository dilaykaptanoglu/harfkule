import { API_URL, API_URL_UNCONFIGURED } from './config';
import type { Session } from './session';
import type { OnlineGameView } from '../game/onlineView';
import type { PendingPlacement } from '../game/types';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** True when the server rejected the stored Bearer token (orphan after DB wipe, etc.). */
export function isSessionExpiredError(e: unknown): boolean {
  return e instanceof ApiError && e.status === 401;
}

async function request<T>(
  path: string,
  opts: { method?: string; body?: unknown; token?: string } = {},
): Promise<T> {
  if (API_URL_UNCONFIGURED && !__DEV__) {
    throw new ApiError(
      0,
      'Çevrimiçi API adresi henüz ayarlanmadı.',
    );
  }

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;

  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method: opts.method || 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    throw new ApiError(
      0,
      'Sunucuya ulaşılamadı. İnternet bağlantını kontrol et.',
    );
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(res.status, data.error || `İstek başarısız (${res.status})`);
  }
  return data as T;
}

export type PublicUser = { id: string; username: string; displayName: string };

export type GameSummary = {
  id: string;
  status: string;
  updatedAt: number;
  challenger: { id: string; username: string };
  opponent: { id: string; username: string };
  players?: Array<{ id: string; username: string }>;
  waitingOnYou?: boolean;
};

export type GamePayload = {
  id: string;
  status: string;
  updatedAt: number;
  you: PublicUser & { seat: number };
  players?: PublicUser[];
  challenger: PublicUser;
  opponent: PublicUser;
  view: OnlineGameView | null;
};

export type LobbySeat = {
  seatIndex: number;
  status: 'host' | 'empty' | 'invited' | 'accepted' | 'declined';
  user: PublicUser | null;
  inviteExpiresAt: number | null;
  isYou: boolean;
};

export type LobbyPayload = {
  id: string;
  hostId: string;
  partySize: number;
  status: string;
  seekingRandom: boolean;
  gameId: string | null;
  createdAt: number;
  updatedAt: number;
  seats: LobbySeat[];
  filledSeats: number;
  ready: boolean;
};

export type MatchOffer = {
  id: string;
  kind: 'duo' | 'seat';
  status: string;
  myStatus: string | null;
  expiresAt: number;
  other: PublicUser | null;
  lobbyId: string | null;
  seatIndex: number | null;
  partySize: number | null;
};

export type MatchStatus = {
  online: boolean;
  queued: boolean;
  lobby: LobbyPayload | null;
  offers: MatchOffer[];
  lobbyInvites: LobbyPayload[];
  activeGameId: string | null;
};

export const api = {
  health: () => request<{ ok: boolean }>('/health'),
  register: (username: string) =>
    request<{ user: PublicUser; token: string }>('/auth/register', {
      method: 'POST',
      body: { username },
    }),
  login: (username: string, token: string) =>
    request<{ user: PublicUser; token: string }>('/auth/login', {
      method: 'POST',
      body: { username, token },
    }),
  me: (token: string) => request<{ user: PublicUser }>('/auth/me', { token }),
  registerPushToken: (token: string, pushToken: string) =>
    request<{ ok: boolean }>('/auth/push-token', {
      method: 'POST',
      token,
      body: { token: pushToken },
    }),
  unregisterPushToken: (token: string, pushToken?: string) =>
    request<{ ok: boolean }>(
      pushToken
        ? `/auth/push-token?token=${encodeURIComponent(pushToken)}`
        : '/auth/push-token',
      { method: 'DELETE', token },
    ),
  friends: (token: string) =>
    request<{ friends: Array<PublicUser & { addedAt: number }> }>('/friends', { token }),
  searchUser: (token: string, username: string) =>
    request<{ user: PublicUser; isFriend: boolean }>(
      `/friends/search?username=${encodeURIComponent(username)}`,
      { token },
    ),
  addFriend: (token: string, username: string) =>
    request<{ friend: PublicUser }>('/friends/add', {
      method: 'POST',
      token,
      body: { username },
    }),
  recent: (token: string) =>
    request<{ recent: Array<PublicUser & { gameId: string; status: string; updatedAt: number }> }>(
      '/friends/recent',
      { token },
    ),
  games: (token: string) => request<{ games: GameSummary[] }>('/games', { token }),
  challenge: (token: string, username: string) =>
    request<{ game: GamePayload }>('/games/challenge', {
      method: 'POST',
      token,
      body: { username },
    }),
  accept: (token: string, gameId: string) =>
    request<{ game: GamePayload }>(`/games/${gameId}/accept`, { method: 'POST', token }),
  decline: (token: string, gameId: string) =>
    request<{ ok: boolean }>(`/games/${gameId}/decline`, { method: 'POST', token }),
  getGame: (token: string, gameId: string) =>
    request<{ game: GamePayload }>(`/games/${gameId}`, { token }),
  move: (
    token: string,
    gameId: string,
    body:
      | { type: 'play'; pending: PendingPlacement[] }
      | { type: 'pass' }
      | { type: 'exchange'; tileIds: string[] },
  ) => request<{ game: GamePayload }>(`/games/${gameId}/move`, { method: 'POST', token, body }),

  heartbeat: (token: string) =>
    request<{ ok: boolean; online: boolean }>('/match/heartbeat', { method: 'POST', token }),
  matchStatus: (token: string) => request<MatchStatus>('/match/status', { token }),
  joinQueue: (token: string) =>
    request<MatchStatus & { ok: boolean; queued: boolean }>('/match/queue', {
      method: 'POST',
      token,
    }),
  leaveQueue: (token: string) =>
    request<{ ok: boolean; queued: boolean }>('/match/queue', { method: 'DELETE', token }),
  acceptOffer: (token: string, offerId: string) =>
    request<{ ok: boolean; game?: GamePayload | null; waiting?: boolean; lobby?: LobbyPayload }>(
      `/match/offers/${offerId}/accept`,
      { method: 'POST', token },
    ),
  declineOffer: (token: string, offerId: string) =>
    request<{ ok: boolean }>(`/match/offers/${offerId}/decline`, { method: 'POST', token }),
  createLobby: (token: string, partySize: 2 | 3 | 4) =>
    request<{ ok: boolean; lobby: LobbyPayload }>('/match/lobbies', {
      method: 'POST',
      token,
      body: { partySize },
    }),
  getLobby: (token: string, lobbyId: string) =>
    request<{ lobby: LobbyPayload }>(`/match/lobbies/${lobbyId}`, { token }),
  inviteToLobby: (token: string, lobbyId: string, username: string) =>
    request<{ ok: boolean; lobby: LobbyPayload }>(`/match/lobbies/${lobbyId}/invite`, {
      method: 'POST',
      token,
      body: { username },
    }),
  seekRandom: (token: string, lobbyId: string, seeking = true) =>
    request<{ ok: boolean; lobby: LobbyPayload }>(`/match/lobbies/${lobbyId}/seek-random`, {
      method: 'POST',
      token,
      body: { seeking },
    }),
  acceptLobbyInvite: (token: string, lobbyId: string) =>
    request<{ ok: boolean; lobby: LobbyPayload; game: GamePayload | null }>(
      `/match/lobbies/${lobbyId}/accept`,
      { method: 'POST', token },
    ),
  declineLobbyInvite: (token: string, lobbyId: string) =>
    request<{ ok: boolean }>(`/match/lobbies/${lobbyId}/decline`, { method: 'POST', token }),
  leaveLobby: (token: string, lobbyId: string) =>
    request<{ ok: boolean; lobby?: LobbyPayload }>(`/match/lobbies/${lobbyId}/leave`, {
      method: 'POST',
      token,
    }),
  cancelLobby: (token: string, lobbyId: string) =>
    request<{ ok: boolean }>(`/match/lobbies/${lobbyId}/cancel`, { method: 'POST', token }),
};

export async function sessionFromRegister(username: string): Promise<Session> {
  const data = await api.register(username);
  return { token: data.token, user: data.user };
}
