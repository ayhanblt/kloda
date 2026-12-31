import { useContext, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Images, Waypoints, Settings } from 'lucide-react-native';
import { Keyboard, Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { Text } from '../../shared/ui/text';
import { RingIcon } from '../../shared/ui/logo';
import type { MobilePage, NavigateMobile } from '../../shared/model/mobile-navigation';
import { NativeSafeArea } from '../../shared/ui/native-safe-area';
import { useThemeColors } from '../../shared/theme/theme-provider';

const styles = StyleSheet.create({
  floatingOverlay: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 16,
    zIndex: 30,
  },
  scrim: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    top: -26,
  },
  pillShadow: {
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.2,
    shadowRadius: 14,
    elevation: 8,
  },
  tabBase: {
    height: 42,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: 9999,
  },
  tabLarge: {
    flexShrink: 0,
    minWidth: 42,
    paddingHorizontal: 16,
  },
});

export function MobileShell({ page, navigate, section, children }: { page: MobilePage; navigate: NavigateMobile; section?: 'connections'; children: ReactNode }) {
  const { t } = useTranslation();
  const c = useThemeColors();
  const insets = useContext(SafeAreaInsetsContext);
  const active = section ?? (page === 'photos' ? 'photos' : ['home', 'activity', 'backups'].includes(page) ? 'home' : ['connections', 'add-connection', 'provider', 'computer', 'storage', 'pairing'].includes(page) ? 'connections' : 'settings');
  const tabs = [
    { page: 'photos', label: 'statusUi.photos', kind: 'photos' },
    { page: 'home', label: 'statusUi.title', kind: 'home' },
    { page: 'connections', label: 'statusUi.targets', kind: 'connections' },
    { page: 'settings', label: 'statusUi.settings', kind: 'settings' },
  ] as const;
  const { width, fontScale } = useWindowDimensions();
  const [barInnerWidth, setBarInnerWidth] = useState(0);
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', () => setKeyboardVisible(true));
    const hide = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', () => setKeyboardVisible(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  const largeText = fontScale > 1.5;
  const fallbackInner = Math.min(width - (insets?.left ?? 0) - (insets?.right ?? 0) - 32, 408) - 16;
  const usable = Math.max((barInnerWidth || fallbackInner) - 12, 240);
  const activeWidth = Math.min(Math.max(Math.round(usable * 0.47), 134), usable - 3 * 42);
  const inactiveWidth = Math.floor((usable - activeWidth) / 3);
  const navigation = tabs.map(({ page: destination, label, kind }) => {
    const isActive = active === destination;
    const iconColor = isActive ? c['brand-text'] : c['text-tertiary'];
    const icon = kind === 'home'
      ? <RingIcon size={22} color={iconColor} />
      : kind === 'photos'
        ? <Images size={22} color={iconColor} />
        : kind === 'connections'
          ? <Waypoints size={22} color={iconColor} />
          : <Settings size={22} color={iconColor} />;
    return (
      <Pressable
        key={destination}
        accessibilityRole="tab"
        accessibilityLabel={t(label)}
        accessibilityState={{ selected: isActive }}
        aria-selected={isActive}
        onPress={() => navigate(destination)}
        style={[
          styles.tabBase,
          largeText
            ? styles.tabLarge
            : { width: isActive ? activeWidth : inactiveWidth, paddingHorizontal: isActive ? 10 : 0 },
          isActive && { backgroundColor: c['surface-2'] },
        ]}
      >
        {icon}
        {isActive && (
          <Text numberOfLines={1} className="font-inter-medium text-[13px] text-brand-text">
            {t(label)}
          </Text>
        )}
      </Pressable>
    );
  });
  return (
    <NativeSafeArea edges={['top', 'left', 'right']} className="flex-1 bg-background">
      <View className="flex-1">{children}</View>
      {!keyboardVisible && (
        <View
          pointerEvents="box-none"
          style={[styles.floatingOverlay, { paddingBottom: Math.max((insets?.bottom ?? 0) + 6, 12) }]}
        >
          <View pointerEvents="none" style={styles.scrim}>
            <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none" accessible={false}>
              <Defs>
                <LinearGradient id="navScrim" x1="0" y1="0" x2="0" y2="1">
                  <Stop offset="0" stopColor={c.bg} stopOpacity="0" />
                  <Stop offset="0.34" stopColor={c.bg} stopOpacity="0.92" />
                  <Stop offset="0.52" stopColor={c.bg} stopOpacity="1" />
                  <Stop offset="1" stopColor={c.bg} stopOpacity="1" />
                </LinearGradient>
              </Defs>
              <Rect x={0} y={0} width={100} height={100} fill="url(#navScrim)" />
            </Svg>
          </View>
          <View
            key={`tabs-${fontScale}`}
            accessibilityRole="tablist"
            onLayout={(event) => setBarInnerWidth(Math.max(0, event.nativeEvent.layout.width - 16))}
            style={styles.pillShadow}
            className="mx-auto h-14 w-full max-w-[408px] flex-row items-center justify-between gap-1 rounded-full border border-border-subtle bg-surface-1 p-[7px]"
          >
            {largeText ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ alignItems: 'center', gap: 4 }}>
                {navigation}
              </ScrollView>
            ) : (
              navigation
            )}
          </View>
        </View>
      )}
    </NativeSafeArea>
  );
}
