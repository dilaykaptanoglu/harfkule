import React, { useEffect, useState } from 'react';
import {
  Animated,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { colors, spacing } from '../theme/theme';

const nativeDriver = Platform.OS !== 'web';

type Props = {
  onOnline: () => void;
  onlineLabel?: string | null;
};

export function HomeScreen({ onOnline, onlineLabel }: Props) {
  const [float] = useState(() => new Animated.Value(0));
  const [fade] = useState(() => new Animated.Value(0));

  useEffect(() => {
    Animated.timing(fade, { toValue: 1, duration: 700, useNativeDriver: nativeDriver }).start();
    Animated.loop(
      Animated.sequence([
        Animated.timing(float, { toValue: 1, duration: 2800, useNativeDriver: nativeDriver }),
        Animated.timing(float, { toValue: 0, duration: 2800, useNativeDriver: nativeDriver }),
      ]),
    ).start();
  }, [fade, float]);

  const translateY = float.interpolate({ inputRange: [0, 1], outputRange: [0, -10] });

  return (
    <LinearGradient colors={[colors.bg0, colors.bg1, '#163E2F']} style={styles.flex}>
      <View style={styles.root}>
        <View style={styles.glow} />
        <Animated.View style={[styles.hero, { opacity: fade, transform: [{ translateY }] }]}>
          <Text style={styles.brand}>HarfKule</Text>
          <Text style={styles.tagline}>Türkçe harf kulesini birlikte yükseltin.</Text>
        </Animated.View>

        <Animated.View style={[styles.panel, { opacity: fade }]}>
          <Text style={styles.label}>Çevrimiçi arkadaşlarla</Text>
          <Pressable
            style={({ pressed }) => [styles.cta, pressed && { opacity: 0.9 }]}
            onPress={onOnline}
          >
            <Text style={styles.ctaText}>
              {onlineLabel ? `Lobi · ${onlineLabel}` : 'Çevrimiçi oyna'}
            </Text>
          </Pressable>
          <Text style={styles.hint}>Rastgele bul · davet · 2–4 kişilik grup</Text>
        </Animated.View>
      </View>
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  root: {
    flex: 1,
    paddingHorizontal: spacing.xl,
    justifyContent: 'center',
  },
  glow: {
    position: 'absolute',
    top: '14%',
    alignSelf: 'center',
    width: 280,
    height: 280,
    borderRadius: 140,
    backgroundColor: 'rgba(232,196,104,0.12)',
  },
  hero: {
    marginBottom: spacing.xl,
  },
  brand: {
    fontFamily: 'Fraunces_700Bold',
    fontSize: 58,
    lineHeight: 62,
    color: colors.gold,
    letterSpacing: -1.5,
  },
  tagline: {
    marginTop: spacing.sm,
    fontFamily: 'DMSans_400Regular',
    fontSize: 17,
    lineHeight: 24,
    color: colors.cream,
    maxWidth: 280,
    opacity: 0.9,
  },
  panel: {
    gap: spacing.sm,
  },
  label: {
    fontFamily: 'DMSans_500Medium',
    color: colors.mist,
    fontSize: 13,
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    marginBottom: 4,
  },
  cta: {
    backgroundColor: colors.gold,
    borderRadius: 14,
    paddingVertical: 16,
    alignItems: 'center',
  },
  ctaText: {
    fontFamily: 'DMSans_700Bold',
    color: colors.ink,
    fontSize: 17,
  },
  hint: {
    marginTop: 2,
    textAlign: 'center',
    fontFamily: 'DMSans_400Regular',
    color: 'rgba(247,241,227,0.55)',
    fontSize: 13,
  },
});
