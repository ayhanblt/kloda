import { ChevronRight, XCircle } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { Pressable, View } from 'react-native';

import { useThemeColors } from '../../../shared/theme/theme-provider';
import { Text } from '../../../shared/ui/text';

export function HomeRevokedBanner({ name, onPress }: { name: string; onPress: () => void }) {
  const { t } = useTranslation();
  const c = useThemeColors();

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('statusUi.revokedTitle', { name })}
      onPress={onPress}
      className="min-h-[68px] flex-row items-center gap-3 rounded-2xl border-2 border-danger-text/50 bg-surface-1 px-4 py-3 active:opacity-80"
    >
      <XCircle size={22} color={c['danger-text']} />
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="text-sm font-inter-semibold text-primary-text">
          {t('statusUi.revokedTitle', { name })}
        </Text>
        <Text className="font-sans text-xs text-secondary-text">
          {t('statusUi.revokedBody')}
        </Text>
      </View>
      <ChevronRight size={18} color={c['text-tertiary']} />
    </Pressable>
  );
}
