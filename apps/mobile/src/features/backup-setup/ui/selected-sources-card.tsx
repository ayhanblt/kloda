import { useTranslation } from 'react-i18next';
import { Folder, FolderOpen, Images, X } from 'lucide-react-native';
import { Image, Pressable, StyleSheet, View } from 'react-native';
import type {
  NativeDirectorySource,
  NativeDirectorySummary,
  NativePhotoAlbum,
  NativePhotoSource,
} from '../../../../modules/native/src/KlodaSyncRuntimeModule';
import { formatBytes } from '../../../shared/lib/format-bytes';
import { useThemeColors } from '../../../shared/theme/theme-provider';
import { RichCard } from '../../../shared/ui/rich';
import { Text } from '../../../shared/ui/text';

const styles = StyleSheet.create({
  thumb: { width: 48, height: 48 },
});

export function SelectedSourcesCard({
  photoSources,
  directorySources,
  photoAlbums,
  coverUris,
  folderSummaries,
  exclusions,
  sourceAccess,
  supportsDirectoryExplorer,
  onRemove,
  onBrowse,
}: {
  photoSources: NativePhotoSource[];
  directorySources: NativeDirectorySource[];
  photoAlbums: NativePhotoAlbum[];
  coverUris: Record<string, string | null>;
  folderSummaries: Record<string, NativeDirectorySummary>;
  exclusions: Record<string, string[]>;
  sourceAccess: Record<string, boolean>;
  supportsDirectoryExplorer: boolean;
  onRemove: (source: NativeDirectorySource | NativePhotoSource) => void;
  onBrowse: (source: NativeDirectorySource) => void;
}) {
  const colors = useThemeColors();
  const { t, i18n } = useTranslation();
  const totalCount = photoSources.length + directorySources.length;

  if (totalCount === 0) return null;

  return (
    <View className="gap-2">
      <View className="flex-row items-center justify-between px-1">
        <Text className="font-inter-semibold text-xs uppercase tracking-wide text-secondary-text">
          {t('ui.sources.selectedSourcesTitle')}
        </Text>
        <View className="rounded-full bg-brand-subtle px-2.5 py-0.5">
          <Text className="font-inter-medium text-xs text-brand-text">
            {t('ui.sources.selectedBadge', { count: totalCount })}
          </Text>
        </View>
      </View>

      <RichCard>
        {photoSources.map((source, index) => {
          const matchedAlbum = photoAlbums.find(
            (album) => album.id === source.reference || album.id === source.id || album.displayName === source.displayName,
          );
          const coverUri = matchedAlbum ? coverUris[matchedAlbum.id] : null;
          const metaLabel = matchedAlbum
            ? matchedAlbum.itemCount !== undefined
              ? `${t('ui.sources.kindAlbum')} · ${t('ui.sources.albumItems', { count: matchedAlbum.itemCount })}`
              : t('ui.sources.kindAlbum')
            : t('ui.sources.kindLibrary');

          return (
            <View
              key={source.id}
              className={`flex-row items-center gap-3 p-3.5 ${index > 0 ? 'border-t border-border-subtle' : ''}`}
            >
              <View className="h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-brand/30 bg-brand-subtle">
                {coverUri ? (
                  <Image source={{ uri: coverUri }} style={styles.thumb} resizeMode="cover" accessibilityIgnoresInvertColors />
                ) : (
                  <Images size={20} color={colors['brand-text']} />
                )}
              </View>
              <View className="min-w-0 flex-1 gap-0.5">
                <Text numberOfLines={1} ellipsizeMode="tail" className="text-base font-inter-semibold text-primary-text">
                  {source.displayName}
                </Text>
                <View className="flex-row items-center gap-1.5">
                  <View className="h-1.5 w-1.5 rounded-full bg-brand" />
                  <Text numberOfLines={1} ellipsizeMode="tail" className="font-sans text-xs text-secondary-text">
                    {metaLabel}
                  </Text>
                </View>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('onboarding.removeSource', { name: source.displayName })}
                onPress={() => onRemove(source)}
                className="h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface-2 active:opacity-75"
              >
                <X size={16} color={colors['danger-text']} />
              </Pressable>
            </View>
          );
        })}

        {directorySources.map((source, index) => {
          const summary = folderSummaries[source.id];
          const excludedCount = exclusions[source.id]?.length ?? 0;
          const summaryText = summary
            ? t(summary.truncated ? 'ui.sources.summaryItemsTruncated' : 'ui.sources.summaryItems', {
              count: summary.itemCount,
              size: formatBytes(summary.totalBytes, i18n.language),
            })
            : null;
          const hasDivider = photoSources.length > 0 || index > 0;

          return (
            <View
              key={source.id}
              className={`p-3.5 ${hasDivider ? 'border-t border-border-subtle' : ''}`}
            >
              <View className="flex-row items-center gap-3">
                <View className="h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-brand/25 bg-brand-subtle">
                  <Folder size={20} color={colors['brand-text']} />
                </View>
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text numberOfLines={1} ellipsizeMode="tail" className="text-base font-inter-semibold text-primary-text">
                    {source.displayName}
                  </Text>
                  <View className="flex-row items-center gap-1.5">
                    <View className="h-1.5 w-1.5 rounded-full bg-brand" />
                    <Text numberOfLines={1} ellipsizeMode="tail" className="font-sans text-xs text-secondary-text">
                      {summaryText ? `${t('ui.sources.kindFolder')} · ${summaryText}` : t('ui.sources.kindFolder')}
                    </Text>
                  </View>
                  {sourceAccess[source.id] === false && (
                    <Text accessibilityRole="alert" className="font-sans text-xs text-danger-text">
                      {t('onboarding.sourceUnavailable')}
                    </Text>
                  )}
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('onboarding.removeSource', { name: source.displayName })}
                  onPress={() => onRemove(source)}
                  className="h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface-2 active:opacity-75"
                >
                  <X size={16} color={colors['danger-text']} />
                </Pressable>
              </View>
              {(excludedCount > 0 || supportsDirectoryExplorer) && (
                <View className="mt-2.5 flex-row items-center justify-between gap-2 pl-[60px]">
                  {excludedCount > 0 ? (
                    <View className="rounded-full bg-surface-2 px-2.5 py-1">
                      <Text className="font-sans text-xs text-secondary-text">
                        {t('ui.sources.excludedBadge', { count: excludedCount })}
                      </Text>
                    </View>
                  ) : <View />}
                  {supportsDirectoryExplorer && (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('ui.sources.browseContents')}
                      onPress={() => onBrowse(source)}
                      className="flex-row items-center gap-1.5 rounded-xl bg-surface-2 px-3 py-1.5 active:opacity-80"
                    >
                      <FolderOpen size={14} color={colors['brand-text']} />
                      <Text className="text-xs font-inter-semibold text-primary-text">
                        {t('ui.sources.browseContents')}
                      </Text>
                    </Pressable>
                  )}
                </View>
              )}
            </View>
          );
        })}
      </RichCard>
    </View>
  );
}
