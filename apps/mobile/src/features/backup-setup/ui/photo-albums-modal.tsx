import { useContext, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlashList } from '@shopify/flash-list';
import { Image } from 'expo-image';
import { Check, Images, Maximize2, Search, X } from 'lucide-react-native';
import { ActivityIndicator, Modal, Pressable, TextInput, View } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import type { NativeAlbumPreviewItem, NativePhotoAlbum } from '../../../../modules/native/src/KlodaSyncRuntimeModule';
import { useThemeColors } from '../../../shared/theme/theme-provider';
import { LimitedPhotoNotice } from '../../../shared/ui/limited-photo-notice';
import { Text } from '../../../shared/ui/text';
import { AlbumPreviewContent } from './album-preview-modal';

export function PhotoAlbumsModal({
  visible,
  loading,
  albums,
  selectedNames,
  coverUris,
  canPreview,
  previewAlbum,
  previewItems,
  previewHasMore,
  previewLoading,
  previewThumbs,
  onRequestThumb,
  onLoadMorePreview,
  onPreviewAlbum,
  onClosePreview,
  onToggleAlbum,
  photoPermission,
  onManageLimitedPhotos,
  onClose,
}: {
  visible: boolean;
  loading: boolean;
  albums: NativePhotoAlbum[];
  selectedNames: Set<string>;
  coverUris: Record<string, string | null>;
  canPreview: boolean;
  previewAlbum: NativePhotoAlbum | null;
  previewItems: NativeAlbumPreviewItem[];
  previewHasMore: boolean;
  previewLoading: boolean;
  previewThumbs: Record<string, string | null>;
  onRequestThumb: (albumId: string, assetId: string) => void;
  onLoadMorePreview: () => void;
  onPreviewAlbum: (album: NativePhotoAlbum) => void;
  onClosePreview: () => void;
  onToggleAlbum: (album: NativePhotoAlbum) => void;
  photoPermission?: 'granted' | 'limited' | 'denied' | 'undetermined' | null;
  onManageLimitedPhotos?: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const insets = useContext(SafeAreaInsetsContext) ?? { top: 0, bottom: 0, left: 0, right: 0 };
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return albums;
    return albums.filter((album) => album.displayName.toLowerCase().includes(q));
  }, [albums, query]);

  const handleClose = () => {
    if (previewAlbum) {
      onClosePreview();
      return;
    }
    setQuery('');
    onClose();
  };

  const selectedCount = albums.filter((a) => selectedNames.has(a.displayName)).length;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={handleClose}>
      <View className="flex-1 bg-background" style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}>
        {previewAlbum ? (
          <AlbumPreviewContent
            album={previewAlbum}
            items={previewItems}
            hasMore={previewHasMore}
            loading={previewLoading}
            thumbs={previewThumbs}
            onRequestThumb={onRequestThumb}
            onLoadMore={onLoadMorePreview}
            onClose={onClosePreview}
            showBack
          />
        ) : (
          <View className="flex-1">
            <View className="flex-row items-center justify-between border-b border-border-subtle px-4 py-3">
              <View className="min-w-0 flex-1 pr-2">
                <Text numberOfLines={1} className="text-base font-inter-semibold text-primary-text">
                  {t('ui.sources.albumModalTitle')}
                </Text>
                {selectedCount > 0 && (
                  <Text className="font-sans text-xs text-secondary-text">
                    {t('ui.sources.selectedCount', { count: selectedCount })}
                  </Text>
                )}
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('ui.sources.albumDone')}
                onPress={handleClose}
                className="rounded-xl bg-button-brand px-4 py-2 active:opacity-85"
              >
                <Text className="text-sm font-inter-semibold text-on-brand">{t('ui.sources.albumDone')}</Text>
              </Pressable>
            </View>

            {photoPermission === 'limited' && (
              <View className="px-4 pt-3">
                <LimitedPhotoNotice compact onManage={onManageLimitedPhotos} />
              </View>
            )}

            <View className="px-4 pb-2 pt-3">
              <View className="flex-row items-center gap-2 rounded-2xl border border-border-subtle bg-surface-1 px-3 py-2">
                <Search size={16} color={colors['text-tertiary']} />
                <TextInput
                  value={query}
                  onChangeText={setQuery}
                  placeholder={t('ui.sources.albumSearchPlaceholder')}
                  placeholderTextColor={colors['text-tertiary']}
                  className="flex-1 font-sans text-sm text-primary-text"
                />
                {query.length > 0 && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('ui.sources.explorerClose')}
                    onPress={() => setQuery('')}
                  >
                    <X size={16} color={colors['text-tertiary']} />
                  </Pressable>
                )}
              </View>
            </View>

            {loading && albums.length === 0 ? (
              <View className="flex-1 items-center justify-center gap-2 px-6">
                <ActivityIndicator color={colors['brand-text']} />
                <Text className="font-sans text-sm text-secondary-text">{t('ui.states.loading')}</Text>
              </View>
            ) : (
              <FlashList
                data={filtered}
                keyExtractor={(item) => item.id}
                numColumns={2}
                contentContainerStyle={{ paddingHorizontal: 10, paddingBottom: 24 }}
                renderItem={({ item: album }) => {
                  const alreadyPicked = selectedNames.has(album.displayName);
                  const coverUri = coverUris[album.id] ?? null;
                  return (
                    <View className="flex-1 p-1.5">
                      <View
                        className={`relative overflow-hidden rounded-2xl border bg-surface-1 ${alreadyPicked ? 'border-brand' : 'border-border-subtle'}`}
                      >
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={album.displayName}
                          accessibilityState={{ selected: alreadyPicked }}
                          onPress={() => onToggleAlbum(album)}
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
                              <View className="absolute left-2 top-2 h-7 w-7 items-center justify-center rounded-full bg-brand">
                                <Check size={15} color={colors['on-brand']} />
                              </View>
                            )}
                          </View>
                          <View className="gap-0.5 px-3.5 pb-3.5 pt-2.5">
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
                            hitSlop={6}
                            onPress={() => onPreviewAlbum(album)}
                            className="absolute right-2 top-2 h-8 w-8 items-center justify-center rounded-full bg-black/55 active:opacity-75"
                          >
                            <Maximize2 size={15} color="#ffffff" />
                          </Pressable>
                        )}
                      </View>
                    </View>
                  );
                }}
                ListEmptyComponent={
                  <View className="items-center justify-center px-6 py-16">
                    <Images size={28} color={colors['text-tertiary']} />
                    <Text className="mt-3 text-center font-sans text-sm text-secondary-text">
                      {t('ui.sources.albumEmpty')}
                    </Text>
                  </View>
                }
              />
            )}
          </View>
        )}
      </View>
    </Modal>
  );
}
