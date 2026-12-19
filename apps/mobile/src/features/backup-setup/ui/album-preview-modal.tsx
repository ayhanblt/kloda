import { useTranslation } from 'react-i18next';
import { FlashList } from '@shopify/flash-list';
import { Image } from 'expo-image';
import { ArrowLeft, Film, Images, X } from 'lucide-react-native';
import { useContext, useEffect } from 'react';
import { ActivityIndicator, Modal, Pressable, View } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import type { NativeAlbumPreviewItem, NativePhotoAlbum } from '../../../../modules/native/src/KlodaSyncRuntimeModule';
import { useThemeColors } from '../../../shared/theme/theme-provider';
import { Text } from '../../../shared/ui/text';

function PreviewTile({
  albumId,
  item,
  thumbUri,
  onRequestThumb,
}: {
  albumId: string;
  item: NativeAlbumPreviewItem;
  thumbUri: string | null;
  onRequestThumb: (albumId: string, assetId: string) => void;
}) {
  const { t } = useTranslation();
  const colors = useThemeColors();

  useEffect(() => {
    onRequestThumb(albumId, item.id);
  }, [albumId, item.id, onRequestThumb]);

  return (
    <View className="flex-1 p-1">
      <View className="aspect-square overflow-hidden rounded-xl bg-surface-2">
        {thumbUri ? (
          <Image
            source={{ uri: thumbUri }}
            contentFit="cover"
            style={{ width: '100%', height: '100%' }}
            recyclingKey={`${albumId}:${item.id}`}
          />
        ) : (
          <View className="flex-1 items-center justify-center">
            <Images size={20} color={colors['text-tertiary']} />
          </View>
        )}
        {item.video && (
          <View className="absolute bottom-1.5 right-1.5 flex-row items-center gap-1 rounded-md bg-black/60 px-1.5 py-0.5">
            <Film size={11} color="#ffffff" />
            <Text className="text-[10px] font-inter-medium text-white">
              {t('ui.sources.albumPreviewVideo')}
            </Text>
          </View>
        )}
      </View>
    </View>
  );
}

export function AlbumPreviewContent({
  album,
  items,
  hasMore,
  loading,
  thumbs,
  onRequestThumb,
  onLoadMore,
  onClose,
  showBack,
}: {
  album: NativePhotoAlbum;
  items: NativeAlbumPreviewItem[];
  hasMore: boolean;
  loading: boolean;
  thumbs: Record<string, string | null>;
  onRequestThumb: (albumId: string, assetId: string) => void;
  onLoadMore: () => void;
  onClose: () => void;
  showBack?: boolean;
}) {
  const { t } = useTranslation();
  const colors = useThemeColors();

  return (
    <View className="flex-1 bg-background">
      <View className="flex-row items-center gap-2 border-b border-border-subtle px-4 py-3">
        {showBack && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('ui.sources.albumPreviewBack')}
            onPress={onClose}
            className="h-10 w-10 items-center justify-center rounded-full bg-surface-2 active:opacity-75"
          >
            <ArrowLeft size={18} color={colors['text-primary']} />
          </Pressable>
        )}
        <View className="min-w-0 flex-1 pr-2">
          <Text numberOfLines={1} className="text-base font-inter-semibold text-primary-text">
            {album.displayName}
          </Text>
          {album.itemCount !== undefined && (
            <Text className="font-sans text-xs text-secondary-text">
              {t('ui.sources.albumItems', { count: album.itemCount })}
            </Text>
          )}
        </View>
        {!showBack && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('ui.sources.albumPreviewClose')}
            onPress={onClose}
            className="h-10 w-10 items-center justify-center rounded-full bg-surface-2 active:opacity-75"
          >
            <X size={18} color={colors['text-primary']} />
          </Pressable>
        )}
      </View>

      {loading && items.length === 0 ? (
        <View className="flex-1 items-center justify-center gap-2 px-6">
          <ActivityIndicator color={colors['brand-text']} />
          <Text className="font-sans text-sm text-secondary-text">{t('ui.sources.albumPreviewLoading')}</Text>
        </View>
      ) : (
        <FlashList
          data={items}
          keyExtractor={(item) => item.id}
          numColumns={3}
          contentContainerStyle={{ padding: 6 }}
          onEndReached={hasMore ? onLoadMore : undefined}
          onEndReachedThreshold={0.4}
          renderItem={({ item }) => (
            <PreviewTile
              albumId={album.id}
              item={item}
              thumbUri={thumbs[`${album.id}:${item.id}`] ?? null}
              onRequestThumb={onRequestThumb}
            />
          )}
          ListEmptyComponent={
            <View className="items-center justify-center px-6 py-12">
              <Text className="text-center font-sans text-sm text-secondary-text">
                {t('ui.sources.albumPreviewEmpty')}
              </Text>
            </View>
          }
          ListFooterComponent={
            hasMore ? (
              <View className="items-center py-4">
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('ui.sources.albumPreviewLoadMore')}
                  onPress={onLoadMore}
                  className="rounded-xl border border-border-subtle bg-surface-1 px-4 py-2 active:opacity-80"
                >
                  {loading
                    ? <ActivityIndicator size="small" color={colors['brand-text']} />
                    : <Text className="text-xs font-inter-medium text-primary-text">{t('ui.sources.albumPreviewLoadMore')}</Text>}
                </Pressable>
              </View>
            ) : null
          }
        />
      )}
    </View>
  );
}

export function AlbumPreviewModal(props: {
  album: NativePhotoAlbum | null;
  items: NativeAlbumPreviewItem[];
  hasMore: boolean;
  loading: boolean;
  thumbs: Record<string, string | null>;
  onRequestThumb: (albumId: string, assetId: string) => void;
  onLoadMore: () => void;
  onClose: () => void;
}) {
  const insets = useContext(SafeAreaInsetsContext) ?? { top: 0, bottom: 0, left: 0, right: 0 };
  return (
    <Modal visible={props.album !== null} animationType="slide" onRequestClose={props.onClose}>
      <View className="flex-1 bg-background" style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}>
        {props.album && <AlbumPreviewContent {...props} album={props.album} />}
      </View>
    </Modal>
  );
}
