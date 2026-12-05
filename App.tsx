import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useFonts, Fraunces_700Bold } from '@expo-google-fonts/fraunces';
import {
  DMSans_400Regular,
  DMSans_500Medium,
  DMSans_700Bold,
} from '@expo-google-fonts/dm-sans';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { api, isSessionExpiredError } from './src/api/client';
import { clearSession, loadSession, saveSession, type Session } from './src/api/session';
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

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const stored = await loadSession();
      if (!stored) {
        if (!cancelled) setBooting(false);
        return;
      }
      try {
        const { user } = await api.me(stored.token);
        const next: Session = { token: stored.token, user };
        await saveSession(next);
        if (cancelled) return;
        setSession(next);
        void registerPushForSession(next.token);
      } catch (e) {
        if (isSessionExpiredError(e)) {
          await clearSession();
          if (cancelled) return;
          setSession(null);
          setAuthHint('Oturum sunucuda bulunamadı. Tekrar kayıt ol (aynı kullanıcı adı olabilir).');
          setScreen('auth');
        } else if (!cancelled) {
          // Network / cold-start: keep local session and retry from screens.
          setSession(stored);
          void registerPushForSession(stored.token);
        }
      } finally {
        if (!cancelled) setBooting(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const goOnline = useCallback(() => {
    if (session) setScreen('lobby');
    else setScreen('auth');
  }, [session]);

  const logout = useCallback(async () => {
    if (session) await unregisterPushForSession(session.token);
    await clearSession();
    setSession(null);
    setOnlineGameId(null);
    setAuthHint(null);
    setScreen('home');
  }, [session]);

  const expireSession = useCallback(async () => {
    if (session) await unregisterPushForSession(session.token).catch(() => undefined);
    await clearSession();
    setSession(null);
    setOnlineGameId(null);
    setAuthHint('Oturum geçersiz. Sunucu sıfırlandıysa tekrar kayıt ol.');
    setScreen('auth');
  }, [session]);

  const openOnlineGame = useCallback((id: string) => {
    setOnlineGameId(id);
    setScreen('onlineGame');
  }, []);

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
        onOpenGame={openOnlineGame}
        onLogout={logout}
        onSessionExpired={expireSession}
        onBack={() => setScreen('home')}
      />
    );
  } else if (screen === 'onlineGame' && session && onlineGameId) {
    body = (
      <OnlineGameScreen
        session={session}
        gameId={onlineGameId}
        onExit={() => {
          setOnlineGameId(null);
          setScreen('lobby');
        }}
        onSessionExpired={expireSession}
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
