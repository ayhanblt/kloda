import { useTranslation } from 'react-i18next';
import { ChevronRight, FolderOpen, Images } from 'lucide-react-native';
import { Pressable, View } from 'react-native';
import { useThemeColors } from '../../../shared/theme/theme-provider';
import { Text } from '../../../shared/ui/text';

export function PhotoSourceOptions({
  supportsPhotos,
  supportsAlbums,
  onSelectLibrary,
  onOpenAlbums,
}: {
  supportsPhotos: boolean;
  supportsAlbums: boolean;
  onSelectLibrary: () => void;
  onOpenAlbums: () => void;
}) {
  const { t } = useTranslation();
  const colors = useThemeColors();

  return (
    <View className="gap-2.5">
      <Text className="px-1 font-inter-semibold text-xs uppercase tracking-wide text-secondary-text">
        {t('ui.sources.photoOptionsTitle')}
      </Text>
      <View className="gap-2">
        {supportsPhotos && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('onboarding.choosePhotoLibrary')}
            onPress={onSelectLibrary}
            className="min-h-[60px] w-full flex-row items-center gap-3 rounded-2xl border border-border-subtle bg-surface-2 px-3.5 py-3 active:opacity-80"
          >
            <View className="h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-subtle">
              <Images size={18} color={colors['brand-text']} />
            </View>
            <View className="min-w-0 flex-1 gap-0.5">
              <Text className="text-sm font-inter-semibold text-primary-text">
                {t('ui.sources.photoLibraryTitle')}
              </Text>
              <Text className="font-sans text-xs text-secondary-text">
                {t('ui.sources.photoLibrarySub')}
              </Text>
            </View>
            <ChevronRight size={17} color={colors['text-tertiary']} />
          </Pressable>
        )}
        {supportsAlbums && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('onboarding.choosePhotoAlbum')}
            onPress={onOpenAlbums}
            className="min-h-[60px] w-full flex-row items-center gap-3 rounded-2xl border border-border-subtle bg-surface-2 px-3.5 py-3 active:opacity-80"
          >
            <View className="h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-surface-1">
              <FolderOpen size={18} color={colors['text-primary']} />
            </View>
            <View className="min-w-0 flex-1 gap-0.5">
              <Text className="text-sm font-inter-semibold text-primary-text">
                {t('ui.sources.photoAlbumTitle')}
              </Text>
              <Text className="font-sans text-xs text-secondary-text">
                {t('ui.sources.photoAlbumSub')}
              </Text>
            </View>
            <ChevronRight size={17} color={colors['text-tertiary']} />
          </Pressable>
        )}
      </View>
    </View>
  );
}
