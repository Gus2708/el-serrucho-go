import * as React from 'react';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../theme/ThemeContext';
import { scaleFont } from '../theme/responsive';

interface FacturaProductosSkeletonProps {
  count?: number;
  label?: string;
  testID?: string;
}

/**
 * Modern pulsing skeleton cards while multimodal extraction or RAG inventory matching is running.
 * Respects `prefers-reduced-motion` just like ChartSkeleton.
 */
export default function FacturaProductosSkeleton({
  count = 3,
  label,
  testID = 'factura-productos-skeleton',
}: FacturaProductosSkeletonProps): React.JSX.Element {
  const { colors } = useTheme();
  const pulse = useRef(new Animated.Value(0.4)).current;
  const [reduceMotion, setReduceMotion] = useState(false);

  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled().then(enabled => {
      if (mounted) setReduceMotion(enabled);
    });
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => {
      mounted = false;
      sub.remove();
    };
  }, []);

  useEffect(() => {
    if (reduceMotion) {
      pulse.setValue(0.65);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 0.9,
          duration: 680,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0.4,
          duration: 680,
          easing: Easing.in(Easing.quad),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [reduceMotion, pulse]);

  const barBg = colors.primaryFaded;
  const mutedBg = colors.surfaceAlt ?? colors.border;

  return (
    <View testID={testID} style={styles.wrap} pointerEvents="none">
      {label ? <Text style={[styles.label, { color: colors.primary }]}>{label}</Text> : null}
      {Array.from({ length: count }, (_, idx) => (
        <View
          key={idx}
          style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
        >
          <View style={styles.topRow}>
            <View style={styles.titleCol}>
              <Animated.View style={[styles.barTitle, { backgroundColor: barBg, opacity: pulse }]} />
              <Animated.View style={[styles.barSub, { backgroundColor: mutedBg, opacity: pulse }]} />
            </View>
            <Animated.View style={[styles.pill, { backgroundColor: mutedBg, opacity: pulse }]} />
          </View>
          <View style={styles.metricsRow}>
            <Animated.View style={[styles.metricBox, { backgroundColor: mutedBg, opacity: pulse }]} />
            <Animated.View style={[styles.metricBox, { backgroundColor: mutedBg, opacity: pulse }]} />
            <Animated.View style={[styles.metricBox, { backgroundColor: mutedBg, opacity: pulse }]} />
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 10 },
  label: { fontSize: scaleFont(12), fontFamily: 'JetBrainsMono_500Medium' },
  card: { borderWidth: 0.5, borderRadius: 12, padding: 12, gap: 12 },
  topRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 },
  titleCol: { flex: 1, gap: 6 },
  barTitle: { height: 14, width: '78%', borderRadius: 6 },
  barSub: { height: 11, width: '46%', borderRadius: 5 },
  pill: { height: 22, width: 74, borderRadius: 999 },
  metricsRow: { flexDirection: 'row', gap: 10 },
  metricBox: { flex: 1, height: 36, borderRadius: 8 },
});
