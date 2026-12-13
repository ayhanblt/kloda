import { AlertTriangle, ChevronRight } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { Pressable, View } from 'react-native';

import { useThemeColors } from '../../../shared/theme/theme-provider';
import { Text } from '../../../shared/ui/text';

export function HomeIcloudBanner({
  local,
  pending,
  onPress,
}: {
  local: number;
  pending: number;
  onPress: () => void;
}) {
  const { t } = useTranslation();
  const c = useThemeColors();
  const summary = t('transfer.icloud.summary', { local, pending });

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${summary} ${t('statusUi.review')}`}
      onPress={onPress}
      className="min-h-[60px] flex-row items-center gap-3 rounded-2xl border border-attention/40 bg-surface-1 px-4 py-3 active:opacity-80"
    >
      <AlertTriangle size={20} color={c['attention-text']} />
      <Text className="min-w-0 flex-1 font-sans text-xs leading-4 text-primary-text">{summary}</Text>
      <View className="shrink-0 flex-row items-center gap-1">
        <Text className="text-xs font-inter-semibold text-attention-text">{t('statusUi.review')}</Text>
        <ChevronRight size={16} color={c['attention-text']} />
      </View>
    </Pressable>
  );
}
