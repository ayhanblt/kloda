import { useTranslation } from 'react-i18next';
import { Folder, FolderOpen, Trash2 } from 'lucide-react-native';
import { Pressable, View } from 'react-native';
import type { NativeDirectorySource, NativeDirectorySummary } from '../../../../modules/native/src/KlodaSyncRuntimeModule';
import { formatBytes } from '../../../shared/lib/format-bytes';
import { useThemeColors } from '../../../shared/theme/theme-provider';
import { IconTile, RichCard, SectionLabel } from '../../../shared/ui/rich';
import { Text } from '../../../shared/ui/text';

export function DirectorySourceList({
  sources,
  showSectionLabel,
  folderSummaries,
  exclusions,
  sourceAccess,
  supportsDirectoryExplorer,
  onRemove,
  onBrowse,
}: {
  sources: NativeDirectorySource[];
  showSectionLabel: boolean;
  folderSummaries: Record<string, NativeDirectorySummary>;
  exclusions: Record<string, string[]>;
  sourceAccess: Record<string, boolean>;
  supportsDirectoryExplorer: boolean;
  onRemove: (source: NativeDirectorySource) => void;
  onBrowse: (source: NativeDirectorySource) => void;
}) {
  const colors = useThemeColors();
  const { t, i18n } = useTranslation();

  if (sources.length === 0) return null;

  return (
    <View className="gap-2.5">
      {showSectionLabel && <SectionLabel title={t('ui.sources.files')} count={sources.length} />}
      {sources.map((source) => {
        const summary = folderSummaries[source.id];
        const excludedCount = exclusions[source.id]?.length ?? 0;
        const summaryText = summary
          ? t(summary.truncated ? 'ui.sources.summaryItemsTruncated' : 'ui.sources.summaryItems', {
            count: summary.itemCount,
            size: formatBytes(summary.totalBytes, i18n.language),
          })
          : null;
        return (
          <RichCard key={source.id} className="gap-2.5 p-3.5">
            <View className="flex-row items-center gap-3">
              <IconTile tone="brand">
                <Folder size={20} color={colors['brand-text']} />
              </IconTile>
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="text-base font-inter-semibold text-primary-text">{source.displayName}</Text>
                {summaryText && (
                  <Text className="font-sans text-xs text-secondary-text">{summaryText}</Text>
                )}
                {sourceAccess[source.id] === false && (
                  <Text accessibilityRole="alert" className="font-sans text-sm text-danger-text">
                    {t('onboarding.sourceUnavailable')}
                  </Text>
                )}
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('onboarding.removeSource', { name: source.displayName })}
                onPress={() => onRemove(source)}
                className="h-10 w-10 items-center justify-center rounded-full bg-surface-2 active:opacity-75"
              >
                <Trash2 size={18} color={colors['danger-text']} />
              </Pressable>
            </View>
            {(excludedCount > 0 || supportsDirectoryExplorer) && (
              <View className="flex-row items-center justify-between gap-2 border-t border-border-subtle pt-2.5">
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
          </RichCard>
        );
      })}
    </View>
  );
}
