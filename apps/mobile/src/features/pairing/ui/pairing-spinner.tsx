import { type ReactNode, useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import Reanimated, {
  Easing,
  cancelAnimation,
  createAnimatedComponent,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';

const AnimatedView =
  Reanimated?.View ??
  (typeof createAnimatedComponent === 'function' ? createAnimatedComponent(View) : View);

export function PairingSpinnerRing({
  color,
  trackColor,
  size = 56,
  accessibilityLabel,
  children,
}: {
  color: string;
  trackColor: string;
  size?: number;
  accessibilityLabel?: string;
  children: ReactNode;
}) {
  const reduced = useReducedMotion();
  const rotation = useSharedValue(0);
  const pulse = useSharedValue(0);
  const active = !reduced;

  useEffect(() => {
    if (!active) {
      cancelAnimation(rotation);
      cancelAnimation(pulse);
      rotation.value = 0;
      pulse.value = 0;
      return;
    }
    rotation.value = 0;
    pulse.value = 0;
    rotation.value = withRepeat(withTiming(360, { duration: 1200, easing: Easing.linear }), -1, false);
    pulse.value = withRepeat(withTiming(1, { duration: 1800, easing: Easing.out(Easing.ease) }), -1, false);
    return () => {
      cancelAnimation(rotation);
      cancelAnimation(pulse);
    };
  }, [active, rotation, pulse]);

  const spinStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${rotation.value}deg` }],
  }));

  const pulseStyle = useAnimatedStyle(() => ({
    transform: [{ scale: 0.94 + pulse.value * 0.28 }],
    opacity: (1 - pulse.value) * 0.55,
  }));

  return (
    <View
      accessibilityLabel={accessibilityLabel}
      style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center', position: 'relative' }}
    >
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }]}>
        <AnimatedView
          collapsable={false}
          pointerEvents="none"
          style={[{ width: size, height: size }, active ? pulseStyle : { opacity: 0 }]}
        >
          <Svg width={size} height={size} viewBox="0 0 56 56" fill="none" accessible={false}>
            <Circle cx="28" cy="28" r="26" stroke={color} strokeWidth="1.5" />
          </Svg>
        </AnimatedView>
      </View>
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }]}>
        <AnimatedView
          collapsable={false}
          pointerEvents="none"
          style={[{ width: size, height: size }, active ? spinStyle : undefined]}
        >
          <Svg width={size} height={size} viewBox="0 0 56 56" fill="none" accessible={false}>
            <Circle cx="28" cy="28" r="25" stroke={trackColor} strokeWidth="2.5" />
            <Circle
              cx="28"
              cy="28"
              r="25"
              stroke={color}
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeDasharray="48 110"
              transform="rotate(-90 28 28)"
            />
          </Svg>
        </AnimatedView>
      </View>
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }]}>
        {children}
      </View>
    </View>
  );
}

export function MiniSpinnerRing({
  color,
  trackColor,
  size = 18,
}: {
  color: string;
  trackColor: string;
  size?: number;
}) {
  const reduced = useReducedMotion();
  const rotation = useSharedValue(0);
  const active = !reduced;

  useEffect(() => {
    if (!active) {
      cancelAnimation(rotation);
      rotation.value = 0;
      return;
    }
    rotation.value = 0;
    rotation.value = withRepeat(withTiming(360, { duration: 1200, easing: Easing.linear }), -1, false);
    return () => cancelAnimation(rotation);
  }, [active, rotation]);

  const spinStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${rotation.value}deg` }],
  }));

  return (
    <AnimatedView
      collapsable={false}
      pointerEvents="none"
      style={[{ width: size, height: size }, active ? spinStyle : undefined]}
    >
      <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" accessible={false}>
        <Circle cx="12" cy="12" r="9" stroke={trackColor} strokeWidth="2.5" />
        <Circle
          cx="12"
          cy="12"
          r="9"
          stroke={color}
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray="20 38"
          transform="rotate(-90 12 12)"
        />
      </Svg>
    </AnimatedView>
  );
}

export function PulsingDot({ color, size = 8 }: { color: string; size?: number }) {
  const reduced = useReducedMotion();
  const opacity = useSharedValue(1);
  const active = !reduced;

  useEffect(() => {
    if (!active) {
      cancelAnimation(opacity);
      opacity.value = 1;
      return;
    }
    opacity.value = 1;
    opacity.value = withRepeat(withTiming(0.3, { duration: 1100, easing: Easing.inOut(Easing.ease) }), -1, true);
    return () => cancelAnimation(opacity);
  }, [active, opacity]);

  const dotStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
  }));

  return (
    <AnimatedView
      collapsable={false}
      pointerEvents="none"
      style={[{ width: size, height: size }, active ? dotStyle : undefined]}
    >
      <Svg width={size} height={size} viewBox="0 0 8 8" fill="none" accessible={false}>
        <Circle cx="4" cy="4" r="4" fill={color} />
      </Svg>
    </AnimatedView>
  );
}
