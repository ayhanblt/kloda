import { useTranslation } from 'react-i18next';
import { Image } from 'expo-image';
import { Check, Eye, Images } from 'lucide-react-native';
import { Pressable, View } from 'react-native';
import type { NativePhotoAlbum } from '../../../../modules/native/src/KlodaSyncRuntimeModule';
import { useThemeColors } from '../../../shared/theme/theme-provider';
import { Text } from '../../../shared/ui/text';

export function PhotoAlbumsGrid({
  albums,
  selectedNames,
  coverUris,
  canPreview,
  onSelectAlbum,
  onPreviewAlbum,
}: {
  albums: NativePhotoAlbum[];
  selectedNames: Set<string>;
  coverUris: Record<string, string | null>;
  canPreview: boolean;
  onSelectAlbum: (album: NativePhotoAlbum) => void;
  onPreviewAlbum: (album: NativePhotoAlbum) => void;
}) {
  const { t } = useTranslation();
  const colors = useThemeColors();

  if (albums.length === 0) return null;

  return (
    <View className="flex-row flex-wrap justify-between gap-y-3">
      {albums.map((album) => {
        const alreadyPicked = selectedNames.has(album.displayName);
        const coverUri = coverUris[album.id] ?? null;
        return (
          <View
            key={album.id}
            className={`w-[48.5%] overflow-hidden rounded-3xl border bg-surface-1 ${alreadyPicked ? 'border-brand' : 'border-border-subtle'}`}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={album.displayName}
              accessibilityState={{ selected: alreadyPicked }}
              onPress={() => onSelectAlbum(album)}
              className="active:opacity-80"
            >
              <View className="aspect-[4/3] w-full items-center justify-center bg-surface-2">
                {coverUri ? (
                  <Image
                    source={{ uri: coverUri }}
                    contentFit="cover"
                    style={{ width: '100%', height: '100%' }}
                    recyclingKey={album.id}
                  />
                ) : (
                  <Images size={26} color={colors['text-tertiary']} />
                )}
                {alreadyPicked && (
                  <View className="absolute right-2 top-2 h-7 w-7 items-center justify-center rounded-full bg-brand">
                    <Check size={15} color={colors['on-brand']} />
                  </View>
                )}
              </View>
              <View className="gap-0.5 px-3 pb-2.5 pt-2">
                <Text numberOfLines={1} className="text-sm font-inter-semibold text-primary-text">
                  {album.displayName}
                </Text>
                {album.itemCount !== undefined && (
                  <Text numberOfLines={1} className="font-sans text-xs text-secondary-text">
                    {t('ui.sources.albumItems', { count: album.itemCount })}
                  </Text>
                )}
              </View>
            </Pressable>
            {canPreview && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('ui.sources.previewAlbum', { name: album.displayName })}
                onPress={() => onPreviewAlbum(album)}
                className="flex-row items-center justify-center gap-1.5 border-t border-border-subtle bg-surface-2 py-2 active:opacity-75"
              >
                <Eye size={15} color={colors['text-secondary']} />
              </Pressable>
            )}
          </View>
        );
      })}
    </View>
  );
}
