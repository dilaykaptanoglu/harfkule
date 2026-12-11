import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useFonts, Fraunces_700Bold } from '@expo-google-fonts/fraunces';
import {
  DMSans_400Regular,
  DMSans_500Medium,
  DMSans_700Bold,
} from '@expo-google-fonts/dm-sans';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { api, restorePersistedIdentity, subscribeIdentityLost, subscribeSession } from './src/api/client';
import {
  clearSession,
  loadIdentity,
  loadParkedGameIds,
  loadRoute,
  loadSession,
  saveParkedGameIds,
  saveRoute,
  saveSession,
  type Session,
} from './src/api/session';
import {
  registerPushForSession,
  unregisterPushForSession,
} from './src/notifications/push';
import { AuthScreen } from './src/screens/AuthScreen';
import { HomeScreen } from './src/screens/HomeScreen';
import { OnlineGameScreen } from './src/screens/OnlineGameScreen';
import { OnlineLobbyScreen } from './src/screens/OnlineLobbyScreen';
import { colors } from './src/theme/theme';

type Screen = 'home' | 'auth' | 'lobby' | 'onlineGame';

export default function App() {
  const [fontsLoaded] = useFonts({
    Fraunces_700Bold,
    DMSans_400Regular,
    DMSans_500Medium,
    DMSans_700Bold,
  });
  const [screen, setScreen] = useState<Screen>('home');
  const [session, setSession] = useState<Session | null>(null);
  const [onlineGameId, setOnlineGameId] = useState<string | null>(null);
  const [booting, setBooting] = useState(true);
  const [authHint, setAuthHint] = useState<string | null>(null);
  const [parkedGameIds, setParkedGameIds] = useState<string[]>([]);
  const parkedGameIdsRef = useRef<string[]>([]);

  useEffect(() => {
    const unsubSession = subscribeSession((next) => {
      setSession(next);
      void registerPushForSession(next.token);
    });
    const unsubLost = subscribeIdentityLost(() => {
      void clearSession();
      setSession(null);
      setOnlineGameId(null);
      setAuthHint('Bu kullanıcı adı artık kullanılamıyor. Yeni bir ad seç.');
      setScreen('auth');
    });
    return () => {
      unsubSession();
      unsubLost();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const stored = await loadSession();
      const identity = await loadIdentity();
      const parked = await loadParkedGameIds();
      if (!cancelled) {
        parkedGameIdsRef.current = parked;
        setParkedGameIds(parked);
      }
      if (!stored && !identity) {
        if (!cancelled) setBooting(false);
        return;
      }
      try {
        const restored = await restorePersistedIdentity();
        if (cancelled) return;
        if (restored) {
          setSession(restored);
          void registerPushForSession(restored.token);
          const route = await loadRoute();
          if (route?.screen === 'onlineGame' && route.gameId) {
            try {
              await api.getGame(restored.token, route.gameId);
              if (cancelled) return;
              setOnlineGameId(route.gameId);
              setScreen('onlineGame');
            } catch {
              if (cancelled) return;
              setScreen('lobby');
            }
          } else if (route?.screen === 'lobby') {
            setScreen('lobby');
          }
        } else if (identity) {
          setAuthHint('Bu kullanıcı adı artık kullanılamıyor. Yeni bir ad seç.');
          setScreen('auth');
        }
      } catch {
        // Network / cold start: keep local identity and retry from screens.
        if (!cancelled && stored) {
          setSession(stored);
          void registerPushForSession(stored.token);
          const route = await loadRoute();
          if (route?.screen === 'onlineGame' && route.gameId) {
            setOnlineGameId(route.gameId);
            setScreen('onlineGame');
          } else if (route?.screen === 'lobby') {
            setScreen('lobby');
          }
        } else if (!cancelled && identity) {
          const fallback: Session | null = stored;
          if (fallback) {
            setSession(fallback);
          }
        }
      } finally {
        if (!cancelled) setBooting(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!session) return;
    if (screen === 'lobby') void saveRoute({ screen: 'lobby' });
    else if (screen === 'onlineGame' && onlineGameId) {
      void saveRoute({ screen: 'onlineGame', gameId: onlineGameId });
    } else if (screen === 'home') void saveRoute({ screen: 'home' });
  }, [screen, onlineGameId, session]);

  const goOnline = useCallback(() => {
    if (session) setScreen('lobby');
    else setScreen('auth');
  }, [session]);

  const logout = useCallback(async () => {
    if (session) await unregisterPushForSession(session.token);
    await clearSession();
    parkedGameIdsRef.current = [];
    setParkedGameIds([]);
    setSession(null);
    setOnlineGameId(null);
    setAuthHint(null);
    setScreen('home');
  }, [session]);

  const openOnlineGame = useCallback((id: string) => {
    const next = parkedGameIdsRef.current.filter((gameId) => gameId !== id);
    parkedGameIdsRef.current = next;
    setParkedGameIds(next);
    void saveParkedGameIds(next);
    setOnlineGameId(id);
    setScreen('onlineGame');
  }, []);

  const leaveOnlineGame = useCallback(() => {
    const id = onlineGameId;
    if (id && !parkedGameIdsRef.current.includes(id)) {
      const next = [...parkedGameIdsRef.current, id];
      parkedGameIdsRef.current = next;
      setParkedGameIds(next);
      void saveParkedGameIds(next);
    }
    setOnlineGameId(null);
    setScreen('lobby');
  }, [onlineGameId]);

  if (!fontsLoaded || booting) {
    return (
      <View style={styles.boot}>
        <ActivityIndicator color={colors.gold} size="large" />
      </View>
    );
  }

  let body: React.ReactNode = (
    <HomeScreen onOnline={goOnline} onlineLabel={session?.user.username ?? null} />
  );

  if (screen === 'auth') {
    body = (
      <AuthScreen
        hint={authHint}
        onAuthed={(s) => {
          setSession(s);
          setAuthHint(null);
          void saveSession(s);
          void registerPushForSession(s.token);
          setScreen('lobby');
        }}
        onBack={() => {
          setAuthHint(null);
          setScreen('home');
        }}
      />
    );
  } else if (screen === 'lobby' && session) {
    body = (
      <OnlineLobbyScreen
        session={session}
        parkedGameIds={parkedGameIds}
        onOpenGame={openOnlineGame}
        onLogout={logout}
        onBack={() => setScreen('home')}
      />
    );
  } else if (screen === 'onlineGame' && session && onlineGameId) {
    body = (
      <OnlineGameScreen
        session={session}
        gameId={onlineGameId}
        onExit={leaveOnlineGame}
      />
    );
  } else if ((screen === 'lobby' || screen === 'onlineGame') && !session) {
    body = (
      <AuthScreen
        hint={authHint}
        onAuthed={(s) => {
          setSession(s);
          setAuthHint(null);
          void registerPushForSession(s.token);
          setScreen('lobby');
        }}
        onBack={() => setScreen('home')}
      />
    );
  }

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      {body}
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  boot: {
    flex: 1,
    backgroundColor: colors.bg0,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
