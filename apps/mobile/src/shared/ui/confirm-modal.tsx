import { useContext } from 'react';
import { Modal, Pressable, ScrollView, View } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { ShieldAlert } from 'lucide-react-native';
import { useThemeColors } from '../theme/theme-provider';
import { Text } from './text';

export interface ConfirmModalAction {
  label: string;
  variant?: 'primary' | 'secondary' | 'destructive';
  disabled?: boolean;
  onPress: () => void;
}

export interface ConfirmModalProps {
  visible: boolean;
  title: string;
  description: string;
  tone?: 'attention' | 'danger';
  actions: ConfirmModalAction[];
  onClose: () => void;
}

export function ConfirmModal({
  visible,
  title,
  description,
  tone = 'attention',
  actions,
  onClose,
}: ConfirmModalProps) {
  const colors = useThemeColors();
  const insets = useContext(SafeAreaInsetsContext);
  if (!visible) return null;

  const iconColor = tone === 'danger' ? colors['danger-base'] : colors['attention-base'];

  return (
    <Modal animationType="fade" statusBarTranslucent transparent visible onRequestClose={onClose}>
      <View
        accessibilityViewIsModal
        className="flex-1 justify-center bg-black/70 px-5"
        importantForAccessibility="yes"
        style={{ paddingTop: Math.max(20, (insets?.top ?? 0) + 12), paddingBottom: Math.max(20, (insets?.bottom ?? 0) + 12) }}
      >
        <View className="max-h-[90%] overflow-hidden rounded-3xl border border-border-strong bg-surface-1">
          <ScrollView contentContainerClassName="gap-4 p-6">
            <ShieldAlert color={iconColor} size={32} />
            <Text accessibilityRole="header" className="text-[22px] font-inter-semibold leading-7 text-primary-text">
              {title}
            </Text>
            <Text className="font-sans text-sm leading-5 text-secondary-text">{description}</Text>
            <View className="gap-2.5 pt-1">
              {actions.map((action, index) => {
                const variant = action.variant ?? 'secondary';
                const box = variant === 'primary'
                  ? 'bg-action'
                  : variant === 'destructive'
                    ? 'border border-danger-base/40 bg-danger-base/10'
                    : 'border border-border-strong bg-surface-2';
                const text = variant === 'primary'
                  ? 'text-on-action'
                  : variant === 'destructive'
                    ? 'text-danger-text'
                    : 'text-primary-text';
                return (
                  <Pressable
                    key={`${action.label}-${index}`}
                    accessibilityRole="button"
                    accessibilityState={{ disabled: Boolean(action.disabled) }}
                    className={`min-h-12 items-center justify-center rounded-xl px-4 py-3 ${box} ${action.disabled ? 'opacity-45' : 'active:opacity-80'}`}
                    disabled={action.disabled}
                    onPress={action.onPress}
                  >
                    <Text className={`text-center text-sm font-inter-semibold ${text}`}>{action.label}</Text>
                  </Pressable>
                );
              })}
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
