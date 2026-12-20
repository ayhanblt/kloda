import { Info } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { Platform, Pressable, View } from 'react-native';
import { useThemeColors } from '../theme/theme-provider';
import { Text } from './text';

export function LimitedPhotoNotice({
  compact = false,
  onManage,
}: {
  compact?: boolean;
  onManage?: () => void;
}) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const showManage = Platform.OS === 'ios' && typeof onManage === 'function';

  return (
    <View
      accessibilityLiveRegion="polite"
      className={`rounded-2xl border border-attention-border bg-surface-2 ${compact ? 'gap-2 px-3 py-2.5' : 'gap-2.5 p-3.5'}`}
    >
      <View className="flex-row items-start gap-2">
        <View className="mt-0.5 shrink-0">
          <Info size={compact ? 15 : 17} color={colors['attention-text']} />
        </View>
        <Text className={`min-w-0 flex-1 font-sans text-attention-text ${compact ? 'text-xs leading-4' : 'text-sm leading-5'}`}>
          {t('ui.sources.limitedAccessNotice')}
        </Text>
      </View>
      {showManage && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('ui.sources.manageLimitedPhotos')}
          onPress={onManage}
          className="self-center rounded-full border border-border-strong bg-surface-1 px-3 py-1.5 active:opacity-80"
        >
          <Text className="text-xs font-inter-semibold text-primary-text">
            {t('ui.sources.manageLimitedPhotos')}
          </Text>
        </Pressable>
      )}
    </View>
  );
}
