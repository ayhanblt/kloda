import { useContext, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Keyboard, KeyboardAvoidingView, Platform, ScrollView, View, useWindowDimensions } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { Text } from '../../shared/ui/text';
import { BackLink } from '../../shared/ui/rich';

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
      style={{ paddingBottom: keyboardVisible ? androidKeyboardPad : pinnedFooter ? 24 : Math.max((insets?.bottom ?? 0) + 104, 128) }}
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
      className="border-t border-border-subtle bg-background px-4 pt-2.5"
      style={{ paddingBottom: Math.max((insets?.bottom ?? 0) + 84, 96) }}
    >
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
