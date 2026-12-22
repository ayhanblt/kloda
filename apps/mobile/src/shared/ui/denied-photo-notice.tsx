import { useTranslation } from 'react-i18next';
import { Linking, Pressable, View } from 'react-native';
import { NoticeBox } from './rich';
import { Text } from './text';

export function DeniedPhotoNotice() {
  const { t } = useTranslation();

  return (
    <NoticeBox tone="warn">
      <View className="gap-2">
        <Text className="font-sans text-xs leading-4 text-primary-text">{t('statusUi.heroNoPermBody')}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('statusUi.heroOpenSettings')}
          onPress={() => { void Linking.openSettings(); }}
          className="self-start rounded-full border border-border-strong bg-surface-1 px-3 py-1.5 active:opacity-80"
        >
          <Text className="text-xs font-inter-semibold text-primary-text">{t('statusUi.heroOpenSettings')}</Text>
        </Pressable>
      </View>
    </NoticeBox>
  );
}
