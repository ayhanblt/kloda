import { useContext, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Keyboard, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { useThemeColors } from '../../shared/theme/theme-provider';
import { Text } from '../../shared/ui/text';
import { BackLink } from '../../shared/ui/rich';

const styles = StyleSheet.create({
  pinnedOverlay: { position: 'absolute', left: 0, right: 0, bottom: 0, zIndex: 20 },
  footerScrim: { position: 'absolute', left: 0, right: 0, top: -28, bottom: 0 },
});

export function MobileSurface({
  title,
  description,
  onBack,
  backLabel,
  headerTop,
  footer,
  scrollable = true,
  children,
}: {
  title: string;
  description?: string;
  onBack?: () => void;
  backLabel?: string;
  headerTop?: ReactNode;
  footer?: ReactNode;
  scrollable?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const insets = useContext(SafeAreaInsetsContext);
  const { fontScale, height } = useWindowDimensions();
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  useEffect(() => {
    const show = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      (event) => setKeyboardHeight(Math.max(event.endCoordinates?.height ?? 0, 1)),
    );
    const hide = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide',
      () => setKeyboardHeight(0),
    );
    return () => { show.remove(); hide.remove(); };
  }, []);
  const keyboardVisible = keyboardHeight > 0;
  const scrollChrome = fontScale > 1.3 || height < 600;
  const pinnedFooter = Boolean(footer) && !scrollChrome;
  const androidKeyboardPad = Platform.OS === 'android' && keyboardVisible ? keyboardHeight + 36 : 32;
  const content = (
    <View
      className="mx-auto w-full max-w-[440px] gap-4 px-4 pt-3"
      style={{ paddingBottom: keyboardVisible ? androidKeyboardPad : pinnedFooter ? Math.max((insets?.bottom ?? 0) + 168, 188) : Math.max((insets?.bottom ?? 0) + 104, 128) }}
    >
      {onBack && <BackLink label={backLabel ?? t('onboarding.back')} onPress={onBack} />}
      {headerTop}
      <View className="gap-1.5">
        <Text accessibilityRole="header" className="text-[28px] font-inter-semibold leading-8 tracking-tight text-primary-text">
          {title}
        </Text>
        {description && <Text className="font-sans text-sm leading-5 text-secondary-text">{description}</Text>}
      </View>
      {children}
      {footer && scrollChrome ? footer : null}
    </View>
  );
  const pinned = pinnedFooter ? (
    <View
      pointerEvents="box-none"
      className="px-4 pt-3.5"
      style={[styles.pinnedOverlay, { paddingBottom: Math.max((insets?.bottom ?? 0) + 76, 82) }]}
    >
      <View pointerEvents="none" style={styles.footerScrim}>
        <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none" accessible={false}>
          <Defs>
            <LinearGradient id="surfaceFooterScrim" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={colors.bg} stopOpacity="0" />
              <Stop offset="0.12" stopColor={colors.bg} stopOpacity="0.18" />
              <Stop offset="0.22" stopColor={colors.bg} stopOpacity="0.62" />
              <Stop offset="0.29" stopColor={colors.bg} stopOpacity="0.95" />
              <Stop offset="0.35" stopColor={colors.bg} stopOpacity="1" />
              <Stop offset="1" stopColor={colors.bg} stopOpacity="1" />
            </LinearGradient>
          </Defs>
          <Rect x={0} y={0} width={100} height={100} fill="url(#surfaceFooterScrim)" />
        </Svg>
      </View>
      <View className="mx-auto w-full max-w-[440px]">{footer}</View>
    </View>
  ) : null;
  const behavior = Platform.OS === 'ios' ? 'padding' : undefined;
  const keyboardOffset = Platform.OS === 'ios' ? (insets?.top ?? 0) : 0;
  if (!scrollable) {
    return (
      <KeyboardAvoidingView className="flex-1 bg-background" behavior={behavior} enabled={Platform.OS === 'ios'} keyboardVerticalOffset={keyboardOffset}>
        <View className="flex-1">{content}</View>
        {pinned}
      </KeyboardAvoidingView>
    );
  }
  return (
    <KeyboardAvoidingView className="flex-1 bg-background" behavior={behavior} enabled={Platform.OS === 'ios'} keyboardVerticalOffset={keyboardOffset}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1 }} className="flex-1">
        {content}
      </ScrollView>
      {pinned}
    </KeyboardAvoidingView>
  );
}

export function MobilePanel({ children, className }: { children: ReactNode; className?: string }) {
  return <View className={`gap-3 rounded-2xl border border-border-subtle bg-surface-1 p-4 ${className ?? ''}`}>{children}</View>;
}
