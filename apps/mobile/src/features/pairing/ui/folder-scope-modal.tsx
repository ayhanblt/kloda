import { useContext } from 'react';
import { CheckCircle2, FolderLock } from 'lucide-react-native';
import { cssInterop } from 'nativewind';
import { useTranslation } from 'react-i18next';
import { Modal, View } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import Animated, { FadeIn } from 'react-native-reanimated';

import { useThemeColors } from '../../../shared/theme/theme-provider';
import { Text } from '../../../shared/ui/text';
import { PairingButton } from './pairing-button';
import { PairingSpinnerRing, PulsingDot } from './pairing-spinner';

const ModalSurface = cssInterop(Animated.View, { className: 'style' });

interface Props {
  pcName: string;
  onDismiss: () => void;
}

export function FolderScopeModal({ pcName, onDismiss }: Props) {
  const colors = useThemeColors();
  const { t } = useTranslation();
  const insets = useContext(SafeAreaInsetsContext) ?? { top: 0, bottom: 0, left: 0, right: 0 };

  return (
    <Modal animationType="fade" statusBarTranslucent transparent visible onRequestClose={onDismiss}>
      <ModalSurface
        entering={FadeIn.duration(180)}
        className="flex-1 justify-center bg-black/70 px-5"
        style={{ paddingTop: Math.max(20, insets.top + 12), paddingBottom: Math.max(20, insets.bottom + 12) }}
        accessibilityViewIsModal
        importantForAccessibility="yes"
      >
        <View className="gap-4 rounded-3xl border border-brand/40 bg-surface-1 p-5">
          <View className="flex-row items-center justify-between">
            <View className="flex-row items-center gap-1.5">
              <View className="h-1.5 w-5 rounded-full bg-brand" />
              <View className="h-1.5 w-5 rounded-full bg-attention-text" />
            </View>
            <Text className="text-xs font-inter-medium text-brand-text">
              {t('pairing.stepProgress', { current: 2, total: 2 })}
            </Text>
          </View>

          <View className="items-center">
            <View className="flex-row items-center gap-1.5 rounded-full border border-border-subtle bg-surface-2 px-3 py-1">
              <CheckCircle2 color={colors['brand-base']} size={14} />
              <Text className="text-xs font-inter-medium text-primary-text">
                {t('computer.pairedBadge', { name: pcName })}
              </Text>
            </View>
          </View>

          <View className="items-center gap-3 pt-1">
            <PairingSpinnerRing color={colors['attention-base']} trackColor={colors['border-subtle']}>
              <FolderLock color={colors['attention-base']} size={24} />
            </PairingSpinnerRing>
            <View className="items-center gap-1 px-1 pt-1">
              <Text accessibilityRole="header" className="text-center text-lg font-inter-semibold leading-6 text-primary-text">
                {t('computer.scopePendingTitle')}
              </Text>
              <Text className="text-center font-sans text-xs leading-5 text-secondary-text">
                {t('computer.scopePendingBody', { name: pcName })}
              </Text>
            </View>
          </View>

          <View className="flex-row items-center justify-center gap-2 rounded-xl border border-border-subtle bg-surface-2 px-3 py-2.5">
            <PulsingDot color={colors['attention-base']} />
            <Text className="text-xs font-inter-medium text-secondary-text">
              {t('computer.scopeListening')}
            </Text>
          </View>

          <View className="gap-1.5 pt-1">
            <PairingButton
              label={t('computer.scopeDismissForNow')}
              variant="secondary"
              onPress={onDismiss}
            />
            <Text className="text-center font-sans text-xs text-tertiary-text">
              {t('computer.scopeAutoCloseHint')}
            </Text>
          </View>
        </View>
      </ModalSurface>
    </Modal>
  );
}
