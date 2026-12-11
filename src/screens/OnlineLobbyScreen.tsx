import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  api,
  ApiError,
  type GameSummary,
  type LobbyPayload,
  type MatchOffer,
  type MatchStatus,
  type PublicUser,
} from '../api/client';
import type { Session } from '../api/session';
import { colors, spacing } from '../theme/theme';

/** Keep in sync with server QUEUE_SEARCH_TTL_MS. */
const QUEUE_SEARCH_MS = 30_000;
const NO_MATCH_MESSAGE =
  'Şu an çevrimiçi kimse bulunamadı. Daha sonra tekrar dene veya kullanıcı adıyla davet et.';
const NO_PARKED_GAMES: string[] = [];

type Props = {
  session: Session;
  parkedGameIds?: string[];
  onOpenGame: (gameId: string) => void;
  onLogout: () => void;
  onBack: () => void;
};

function secondsLeft(expiresAt: number | null | undefined) {
  if (!expiresAt) return null;
  return Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
}

export function OnlineLobbyScreen({
  session,
  parkedGameIds = NO_PARKED_GAMES,
  onOpenGame,
  onLogout,
  onBack,
}: Props) {
  const [friends, setFriends] = useState<PublicUser[]>([]);
  const [games, setGames] = useState<GameSummary[]>([]);
  const [recent, setRecent] = useState<(PublicUser & { gameId: string; status: string })[]>([]);
  const [match, setMatch] = useState<MatchStatus | null>(null);
  const [query, setQuery] = useState('');
  const [inviteQuery, setInviteQuery] = useState('');
  const [found, setFound] = useState<(PublicUser & { isFriend: boolean }) | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [groupSize, setGroupSize] = useState<3 | 4>(3);
  const [searchSecondsLeft, setSearchSecondsLeft] = useState<number | null>(null);
  const openedGameRef = useRef<string | null>(null);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchTickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const searchingRef = useRef(false);

  const clearSearchTimer = useCallback(() => {
    if (searchTimerRef.current) {
      clearTimeout(searchTimerRef.current);
      searchTimerRef.current = null;
    }
    if (searchTickRef.current) {
      clearInterval(searchTickRef.current);
      searchTickRef.current = null;
    }
    searchingRef.current = false;
    setSearchSecondsLeft(null);
  }, []);

  const endSearchNoMatch = useCallback(async () => {
    if (!searchingRef.current) return;
    clearSearchTimer();
    try {
      await api.leaveQueue(session.token);
    } catch {
      // Still show the empty-pool message even if leave fails.
    }
    setMatch((m) => (m ? { ...m, queued: false } : m));
    setMessage(NO_MATCH_MESSAGE);
  }, [clearSearchTimer, session.token]);

  const startSearchTimer = useCallback(
    (expiresAt?: number | null) => {
      clearSearchTimer();
      searchingRef.current = true;
      const endsAt = expiresAt && expiresAt > Date.now() ? expiresAt : Date.now() + QUEUE_SEARCH_MS;
      const remainingMs = Math.max(0, endsAt - Date.now());
      setSearchSecondsLeft(Math.max(1, Math.ceil(remainingMs / 1000)));
      searchTickRef.current = setInterval(() => {
        const left = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
        setSearchSecondsLeft(left);
      }, 500);
      searchTimerRef.current = setTimeout(() => {
        void endSearchNoMatch();
      }, remainingMs);
    },
    [clearSearchTimer, endSearchNoMatch],
  );

  const refresh = useCallback(async () => {
    try {
      const [f, g, r, m] = await Promise.all([
        api.friends(session.token),
        api.games(session.token),
        api.recent(session.token),
        api.matchStatus(session.token),
      ]);
      setFriends(f.friends);
      setGames(g.games);
      setRecent(r.recent);
      setMatch(m);

      if ((m.offers?.length ?? 0) > 0 || m.activeGameId) {
        clearSearchTimer();
      } else if (searchingRef.current && !m.queued) {
        // Server TTL dropped us from the queue with no match.
        clearSearchTimer();
        setMessage(NO_MATCH_MESSAGE);
      } else if (m.queued && !searchingRef.current) {
        // Restored mid-search (app reopen / screen remount) — resume countdown.
        startSearchTimer(m.searchExpiresAt);
        setMessage((prev) => prev ?? 'Çevrimiçi rakip aranıyor…');
      }

      // Auto-open a newly active game, but stay on the lobby for a game the
      // player already left until they choose to return.
      if (
        m.activeGameId &&
        openedGameRef.current !== m.activeGameId &&
        !parkedGameIds.includes(m.activeGameId)
      ) {
        openedGameRef.current = m.activeGameId;
        onOpenGame(m.activeGameId);
      }
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'Sunucuya ulaşılamadı. İnternet bağlantını kontrol et.');
    } finally {
      setLoading(false);
    }
  }, [session.token, onOpenGame, clearSearchTimer, startSearchTimer, parkedGameIds]);

  useEffect(() => {
    const t0 = setTimeout(() => {
      void refresh();
    }, 0);
    const t = setInterval(() => {
      void refresh();
    }, 2500);
    return () => {
      clearTimeout(t0);
      clearInterval(t);
      clearSearchTimer();
    };
  }, [refresh, clearSearchTimer]);

  async function search() {
    setBusy(true);
    setFound(null);
    try {
      const res = await api.searchUser(session.token, query.trim());
      setFound({ ...res.user, isFriend: res.isFriend });
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'Arama başarısız.');
    } finally {
      setBusy(false);
    }
  }

  async function addFriend(username: string) {
    setBusy(true);
    try {
      await api.addFriend(session.token, username);
      setMessage(`${username} eklendi.`);
      setFound((f) => (f ? { ...f, isFriend: true } : f));
      await refresh();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'Eklenemedi.');
    } finally {
      setBusy(false);
    }
  }

  async function challenge(username: string) {
    setBusy(true);
    try {
      const res = await api.challenge(session.token, username);
      setMessage(`Davet gönderildi → ${username}`);
      await refresh();
      if (res.game.status === 'active') onOpenGame(res.game.id);
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'Davet gönderilemedi.');
    } finally {
      setBusy(false);
    }
  }

  async function accept(gameId: string) {
    setBusy(true);
    try {
      const res = await api.accept(session.token, gameId);
      onOpenGame(res.game.id);
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'Kabul edilemedi.');
    } finally {
      setBusy(false);
    }
  }

  async function decline(gameId: string) {
    try {
      await api.decline(session.token, gameId);
      await refresh();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'Reddedilemedi.');
    }
  }

  async function findRandom() {
    setBusy(true);
    clearSearchTimer();
    try {
      const res = await api.joinQueue(session.token);
      setMatch(res);
      if ((res.offers?.length ?? 0) > 0) {
        setMessage('Eşleşme bulundu — kabul veya reddet.');
      } else if (res.queued) {
        setMessage('Çevrimiçi rakip aranıyor…');
        startSearchTimer(res.searchExpiresAt);
      } else {
        setMessage(NO_MATCH_MESSAGE);
      }
      if (
        res.activeGameId &&
        openedGameRef.current !== res.activeGameId &&
        !parkedGameIds.includes(res.activeGameId)
      ) {
        openedGameRef.current = res.activeGameId;
        onOpenGame(res.activeGameId);
        return;
      }
      await refresh();
    } catch (e) {
      clearSearchTimer();
      setMessage(e instanceof ApiError ? e.message : 'Kuyruğa girilemedi. Bağlantını kontrol et.');
    } finally {
      setBusy(false);
    }
  }

  async function cancelQueue() {
    setBusy(true);
    clearSearchTimer();
    try {
      await api.leaveQueue(session.token);
      setMatch((m) => (m ? { ...m, queued: false } : m));
      setMessage('Arama iptal edildi.');
      await refresh();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'İptal edilemedi. Bağlantını kontrol et.');
    } finally {
      setBusy(false);
    }
  }

  async function onAcceptOffer(offer: MatchOffer) {
    setBusy(true);
    try {
      const res = await api.acceptOffer(session.token, offer.id);
      if (res.game?.id) {
        onOpenGame(res.game.id);
        return;
      }
      setMessage(res.waiting ? 'Rakibin kabulü bekleniyor…' : 'Kabul edildi.');
      await refresh();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'Kabul edilemedi.');
    } finally {
      setBusy(false);
    }
  }

  async function onDeclineOffer(offer: MatchOffer) {
    setBusy(true);
    try {
      await api.declineOffer(session.token, offer.id);
      setMessage('Eşleşme reddedildi.');
      await refresh();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'Reddedilemedi.');
    } finally {
      setBusy(false);
    }
  }

  async function createGroup(size: 2 | 3 | 4) {
    setBusy(true);
    try {
      await api.createLobby(session.token, size);
      setMessage(size === 2 ? '1v1 lobi kuruldu.' : `${size} kişilik grup kuruldu.`);
      await refresh();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'Lobi kurulamadı.');
    } finally {
      setBusy(false);
    }
  }

  async function inviteToCurrentLobby() {
    const lobby = match?.lobby;
    if (!lobby) return;
    setBusy(true);
    try {
      await api.inviteToLobby(session.token, lobby.id, inviteQuery.trim());
      setInviteQuery('');
      setMessage('Davet gönderildi.');
      await refresh();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'Davet gönderilemedi.');
    } finally {
      setBusy(false);
    }
  }

  async function toggleSeekRandom(seeking: boolean) {
    const lobby = match?.lobby;
    if (!lobby) return;
    setBusy(true);
    try {
      await api.seekRandom(session.token, lobby.id, seeking);
      setMessage(seeking ? 'Boş koltuklar için rastgele aranıyor…' : 'Rastgele arama durdu.');
      await refresh();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'Arama ayarlanamadı.');
    } finally {
      setBusy(false);
    }
  }

  async function acceptLobby(lobbyId: string) {
    setBusy(true);
    try {
      const res = await api.acceptLobbyInvite(session.token, lobbyId);
      if (res.game?.id) {
        onOpenGame(res.game.id);
        return;
      }
      setMessage('Lobiye katıldın.');
      await refresh();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'Kabul edilemedi.');
    } finally {
      setBusy(false);
    }
  }

  async function declineLobby(lobbyId: string) {
    setBusy(true);
    try {
      await api.declineLobbyInvite(session.token, lobbyId);
      await refresh();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'Reddedilemedi.');
    } finally {
      setBusy(false);
    }
  }

  async function leaveOrCancelLobby() {
    const lobby = match?.lobby;
    if (!lobby) return;
    setBusy(true);
    try {
      if (lobby.hostId === session.user.id) {
        await api.cancelLobby(session.token, lobby.id);
        setMessage('Lobi iptal edildi.');
      } else {
        await api.leaveLobby(session.token, lobby.id);
        setMessage('Lobiden ayrıldın.');
      }
      await refresh();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'İşlem başarısız.');
    } finally {
      setBusy(false);
    }
  }

  const invites = games.filter((g) => g.status === 'pending' && g.opponent.id === session.user.id);
  const outgoing = games.filter((g) => g.status === 'pending' && g.challenger.id === session.user.id);
  const active = games.filter((g) => g.status === 'active' || g.status === 'ended');
  const lobby = match?.lobby ?? null;
  const isHost = lobby?.hostId === session.user.id;

  return (
    <LinearGradient colors={[colors.bg0, colors.bg1]} style={styles.root}>
      <SafeAreaView style={{ flex: 1 }} edges={['top', 'bottom']}>
        <View style={styles.top}>
          <Pressable onPress={onBack}>
            <Text style={styles.link}>← Menü</Text>
          </Pressable>
          <Text style={styles.brand}>HarfKule</Text>
          <Pressable onPress={onLogout}>
            <Text style={styles.linkRight}>Çıkış</Text>
          </Pressable>
        </View>
        <Text style={styles.hello}>Merhaba, {session.user.username}</Text>
        {message ? <Text style={styles.message}>{message}</Text> : null}

        <ScrollView
          contentContainerStyle={styles.scroll}
          refreshControl={<RefreshControl refreshing={loading} onRefresh={refresh} tintColor={colors.gold} />}
        >
          {/* Match offers (random mutual accept) */}
          {(match?.offers?.length ?? 0) > 0 ? (
            <>
              <Text style={styles.section}>Eşleşme teklifi</Text>
              {match!.offers.map((o) => {
                const left = secondsLeft(o.expiresAt);
                return (
                  <View key={o.id} style={styles.card}>
                    <Text style={styles.cardTitle}>
                      {o.kind === 'duo'
                        ? `${o.other?.username ?? 'Rakip'} ile eşleştin`
                        : `${o.other?.username ?? 'Grup'} lobisine davet (${o.partySize} kişi)`}
                    </Text>
                    <Text style={styles.meta}>
                      {o.myStatus === 'accepted'
                        ? 'Kabulün alındı — diğerleri bekleniyor'
                        : left != null
                          ? `${left} sn içinde yanıtla`
                          : 'Yanıtla'}
                    </Text>
                    {o.myStatus !== 'accepted' ? (
                      <View style={styles.row}>
                        <Pressable
                          style={[styles.smallBtn, styles.primaryBtn]}
                          onPress={() => onAcceptOffer(o)}
                          disabled={busy}
                        >
                          <Text style={[styles.smallBtnText, styles.primaryBtnText]}>Kabul</Text>
                        </Pressable>
                        <Pressable style={styles.smallBtn} onPress={() => onDeclineOffer(o)} disabled={busy}>
                          <Text style={styles.smallBtnText}>Reddet</Text>
                        </Pressable>
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </>
          ) : null}

          {/* Lobby invites (username) */}
          {(match?.lobbyInvites?.length ?? 0) > 0 ? (
            <>
              <Text style={styles.section}>Grup davetleri</Text>
              {match!.lobbyInvites.map((inv) => (
                <LobbyInviteCard
                  key={inv.id}
                  lobby={inv}
                  onAccept={() => acceptLobby(inv.id)}
                  onDecline={() => declineLobby(inv.id)}
                  busy={busy}
                />
              ))}
            </>
          ) : null}

          {/* Active lobby */}
          {lobby && lobby.status === 'open' ? (
            <>
              <Text style={styles.section}>
                Lobin · {lobby.partySize} kişi ({lobby.filledSeats}/{lobby.partySize})
              </Text>
              <View style={styles.card}>
                {lobby.seats.map((s) => (
                  <Text key={s.seatIndex} style={styles.seatLine}>
                    {s.seatIndex + 1}.{' '}
                    {s.status === 'empty'
                      ? 'Boş'
                      : s.status === 'invited'
                        ? `${s.user?.username ?? '?'} (bekleniyor${
                            secondsLeft(s.inviteExpiresAt) != null
                              ? ` · ${secondsLeft(s.inviteExpiresAt)}sn`
                              : ''
                          })`
                        : `${s.user?.username ?? '?'}${s.status === 'host' ? ' · kurucu' : ''}`}
                  </Text>
                ))}
                {isHost ? (
                  <>
                    <View style={[styles.row, { marginTop: 8 }]}>
                      <TextInput
                        style={[styles.input, { flex: 1 }]}
                        autoCapitalize="none"
                        value={inviteQuery}
                        onChangeText={setInviteQuery}
                        placeholder="Kullanıcı adı davet et"
                        placeholderTextColor="rgba(247,241,227,0.35)"
                      />
                      <Pressable style={styles.smallBtn} onPress={inviteToCurrentLobby} disabled={busy}>
                        <Text style={styles.smallBtnText}>Davet</Text>
                      </Pressable>
                    </View>
                    <View style={styles.row}>
                      {!lobby.seekingRandom ? (
                        <Pressable
                          style={[styles.smallBtn, styles.primaryBtn]}
                          onPress={() => toggleSeekRandom(true)}
                          disabled={busy || lobby.filledSeats >= lobby.partySize}
                        >
                          <Text style={[styles.smallBtnText, styles.primaryBtnText]}>
                            Rastgele çevrimiçi bul
                          </Text>
                        </Pressable>
                      ) : (
                        <Pressable style={styles.smallBtn} onPress={() => toggleSeekRandom(false)} disabled={busy}>
                          <Text style={styles.smallBtnText}>Aramayı durdur</Text>
                        </Pressable>
                      )}
                      <Pressable style={styles.smallBtn} onPress={leaveOrCancelLobby} disabled={busy}>
                        <Text style={styles.smallBtnText}>İptal</Text>
                      </Pressable>
                    </View>
                    {lobby.seekingRandom ? (
                      <Text style={styles.meta}>Boş koltuklar için kuyrukta aranıyor…</Text>
                    ) : (
                      <Text style={styles.meta}>
                        Tüm koltuklar dolup herkes kabul edince oyun başlar.
                      </Text>
                    )}
                  </>
                ) : (
                  <Pressable style={styles.smallBtn} onPress={leaveOrCancelLobby} disabled={busy}>
                    <Text style={styles.smallBtnText}>Ayrıl</Text>
                  </Pressable>
                )}
              </View>
            </>
          ) : (
            <>
              <Text style={styles.section}>Çevrimiçi bul</Text>
              <View style={styles.card}>
                {match?.queued ? (
                  <>
                    <Text style={styles.cardTitle}>Rakip aranıyor…</Text>
                    <Text style={styles.meta}>
                      {searchSecondsLeft != null
                        ? `Eşleşme bulununca kabul/reddet göreceksin · ${searchSecondsLeft} sn`
                        : 'Eşleşme bulununca kabul/reddet göreceksin.'}
                    </Text>
                    <Pressable style={styles.smallBtn} onPress={cancelQueue} disabled={busy}>
                      <Text style={styles.smallBtnText}>İptal</Text>
                    </Pressable>
                  </>
                ) : (
                  <>
                    <Pressable
                      style={[styles.smallBtn, styles.primaryBtn]}
                      onPress={findRandom}
                      disabled={busy}
                    >
                      <Text style={[styles.smallBtnText, styles.primaryBtnText]}>Çevrimiçi bul</Text>
                    </Pressable>
                    <Text style={styles.meta}>Rastgele 1v1 · karşılıklı kabul · ~30 sn arama</Text>
                  </>
                )}
              </View>

              <Text style={styles.section}>Grup kur</Text>
              <View style={styles.card}>
                <Text style={styles.meta}>Birden fazla kişi ile oyna</Text>
                <View style={styles.row}>
                  <Pressable
                    style={[styles.chip, groupSize === 3 && styles.chipOn]}
                    onPress={() => setGroupSize(3)}
                  >
                    <Text style={[styles.chipText, groupSize === 3 && styles.chipTextOn]}>3 kişi</Text>
                  </Pressable>
                  <Pressable
                    style={[styles.chip, groupSize === 4 && styles.chipOn]}
                    onPress={() => setGroupSize(4)}
                  >
                    <Text style={[styles.chipText, groupSize === 4 && styles.chipTextOn]}>4 kişi</Text>
                  </Pressable>
                </View>
                <Pressable
                  style={[styles.smallBtn, styles.primaryBtn]}
                  onPress={() => createGroup(groupSize)}
                  disabled={busy}
                >
                  <Text style={[styles.smallBtnText, styles.primaryBtnText]}>Grup kur</Text>
                </Pressable>
                <Pressable style={styles.smallBtn} onPress={() => createGroup(2)} disabled={busy}>
                  <Text style={styles.smallBtnText}>1v1 lobi kur</Text>
                </Pressable>
              </View>
            </>
          )}

          <Text style={styles.section}>Kullanıcı ara</Text>
          <View style={styles.row}>
            <TextInput
              style={[styles.input, { flex: 1 }]}
              autoCapitalize="none"
              value={query}
              onChangeText={setQuery}
              placeholder="Tam kullanıcı adı"
              placeholderTextColor="rgba(247,241,227,0.35)"
            />
            <Pressable style={styles.smallBtn} onPress={search} disabled={busy}>
              <Text style={styles.smallBtnText}>Ara</Text>
            </Pressable>
          </View>
          {found ? (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>{found.username}</Text>
              <View style={styles.row}>
                {!found.isFriend ? (
                  <Pressable style={styles.smallBtn} onPress={() => addFriend(found.username)}>
                    <Text style={styles.smallBtnText}>Ekle</Text>
                  </Pressable>
                ) : null}
                <Pressable
                  style={[styles.smallBtn, styles.primaryBtn]}
                  onPress={() => challenge(found.username)}
                >
                  <Text style={[styles.smallBtnText, styles.primaryBtnText]}>Meydan oku</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          {invites.length > 0 ? (
            <>
              <Text style={styles.section}>Gelen meydan okumalar</Text>
              {invites.map((g) => (
                <View key={g.id} style={styles.card}>
                  <Text style={styles.cardTitle}>{g.challenger.username} seni bekliyor</Text>
                  <View style={styles.row}>
                    <Pressable style={[styles.smallBtn, styles.primaryBtn]} onPress={() => accept(g.id)}>
                      <Text style={[styles.smallBtnText, styles.primaryBtnText]}>Kabul</Text>
                    </Pressable>
                    <Pressable style={styles.smallBtn} onPress={() => decline(g.id)}>
                      <Text style={styles.smallBtnText}>Reddet</Text>
                    </Pressable>
                  </View>
                </View>
              ))}
            </>
          ) : null}

          {outgoing.length > 0 ? (
            <>
              <Text style={styles.section}>Giden meydan okumalar</Text>
              {outgoing.map((g) => (
                <View key={g.id} style={styles.card}>
                  <Text style={styles.cardTitle}>{g.opponent.username} — bekleniyor</Text>
                  <Pressable style={styles.smallBtn} onPress={() => decline(g.id)}>
                    <Text style={styles.smallBtnText}>İptal</Text>
                  </Pressable>
                </View>
              ))}
            </>
          ) : null}

          <Text style={styles.section}>Aktif / son oyunlar</Text>
          {active.length === 0 ? <Text style={styles.empty}>Henüz çevrimiçi oyun yok.</Text> : null}
          {active.map((g) => {
            const names =
              g.players && g.players.length > 2
                ? g.players
                    .filter((p) => p.username !== session.user.username)
                    .map((p) => p.username)
                    .join(', ')
                : g.challenger.username === session.user.username
                  ? g.opponent.username
                  : g.challenger.username;
            return (
              <Pressable key={g.id} style={styles.card} onPress={() => onOpenGame(g.id)}>
                <Text style={styles.cardTitle}>
                  vs {names} · {g.status === 'ended' ? 'bitti' : g.waitingOnYou ? 'sıra sende' : 'rakip'}
                </Text>
              </Pressable>
            );
          })}

          <Text style={styles.section}>Arkadaşlar</Text>
          {friends.length === 0 ? <Text style={styles.empty}>Arkadaş listesi boş.</Text> : null}
          {friends.map((f) => (
            <View key={f.id} style={styles.card}>
              <Text style={styles.cardTitle}>{f.username}</Text>
              <Pressable style={[styles.smallBtn, styles.primaryBtn]} onPress={() => challenge(f.username)}>
                <Text style={[styles.smallBtnText, styles.primaryBtnText]}>Meydan oku</Text>
              </Pressable>
            </View>
          ))}

          <Text style={styles.section}>Son rakipler</Text>
          {recent.length === 0 ? <Text style={styles.empty}>Yok.</Text> : null}
          {recent.map((r) => (
            <View key={`${r.gameId}-${r.id}`} style={styles.card}>
              <Text style={styles.cardTitle}>{r.username}</Text>
              <View style={styles.row}>
                <Pressable style={styles.smallBtn} onPress={() => onOpenGame(r.gameId)}>
                  <Text style={styles.smallBtnText}>Aç</Text>
                </Pressable>
                <Pressable style={[styles.smallBtn, styles.primaryBtn]} onPress={() => challenge(r.username)}>
                  <Text style={[styles.smallBtnText, styles.primaryBtnText]}>Yeniden</Text>
                </Pressable>
              </View>
            </View>
          ))}

          {busy ? <ActivityIndicator color={colors.gold} style={{ marginTop: 12 }} /> : null}
        </ScrollView>
      </SafeAreaView>
    </LinearGradient>
  );
}

function LobbyInviteCard({
  lobby,
  onAccept,
  onDecline,
  busy,
}: {
  lobby: LobbyPayload;
  onAccept: () => void;
  onDecline: () => void;
  busy: boolean;
}) {
  const hostSeat = lobby.seats.find((s) => s.status === 'host');
  const mySeat = lobby.seats.find((s) => s.isYou);
  const left = secondsLeft(mySeat?.inviteExpiresAt);
  return (
    <View style={styles.card}>
      <Text style={styles.cardTitle}>
        {hostSeat?.user?.username ?? 'Kurucu'} · {lobby.partySize} kişilik grup
      </Text>
      <Text style={styles.meta}>{left != null ? `${left} sn` : 'Davet'}</Text>
      <View style={styles.row}>
        <Pressable style={[styles.smallBtn, styles.primaryBtn]} onPress={onAccept} disabled={busy}>
          <Text style={[styles.smallBtnText, styles.primaryBtnText]}>Kabul</Text>
        </Pressable>
        <Pressable style={styles.smallBtn} onPress={onDecline} disabled={busy}>
          <Text style={styles.smallBtnText}>Reddet</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  top: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
  },
  brand: { fontFamily: 'Fraunces_700Bold', color: colors.gold, fontSize: 22 },
  link: { fontFamily: 'DMSans_500Medium', color: colors.mist, width: 72 },
  linkRight: { fontFamily: 'DMSans_500Medium', color: colors.mist, width: 72, textAlign: 'right' },
  hello: {
    fontFamily: 'DMSans_500Medium',
    color: colors.cream,
    paddingHorizontal: spacing.md,
    marginTop: 4,
    marginBottom: 4,
  },
  message: {
    color: colors.gold,
    fontFamily: 'DMSans_500Medium',
    paddingHorizontal: spacing.md,
    marginBottom: 6,
  },
  scroll: { padding: spacing.md, paddingBottom: 40, gap: 8 },
  section: {
    marginTop: 12,
    marginBottom: 4,
    fontFamily: 'DMSans_700Bold',
    color: colors.mist,
    textTransform: 'uppercase',
    fontSize: 12,
    letterSpacing: 0.6,
  },
  row: { flexDirection: 'row', gap: 8, alignItems: 'center', flexWrap: 'wrap' },
  input: {
    backgroundColor: 'rgba(247,241,227,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(126,200,184,0.28)',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: colors.cream,
    fontFamily: 'DMSans_500Medium',
  },
  card: {
    backgroundColor: 'rgba(247,241,227,0.06)',
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: 'rgba(126,200,184,0.2)',
    gap: 8,
  },
  cardTitle: { fontFamily: 'DMSans_700Bold', color: colors.cream, fontSize: 15 },
  seatLine: { fontFamily: 'DMSans_500Medium', color: colors.cream, fontSize: 14 },
  meta: { fontFamily: 'DMSans_400Regular', color: 'rgba(247,241,227,0.55)', fontSize: 13 },
  smallBtn: {
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(126,200,184,0.35)',
  },
  smallBtnText: { fontFamily: 'DMSans_700Bold', color: colors.cream, fontSize: 13 },
  primaryBtn: { backgroundColor: colors.gold, borderColor: colors.gold },
  primaryBtnText: { color: colors.ink },
  empty: { fontFamily: 'DMSans_400Regular', color: 'rgba(247,241,227,0.45)' },
  chip: {
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(126,200,184,0.35)',
  },
  chipOn: { backgroundColor: 'rgba(232,196,104,0.2)', borderColor: colors.gold },
  chipText: { fontFamily: 'DMSans_700Bold', color: colors.cream, fontSize: 13 },
  chipTextOn: { color: colors.gold },
});
