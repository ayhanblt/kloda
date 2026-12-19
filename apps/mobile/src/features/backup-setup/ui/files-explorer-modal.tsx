import { useContext } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  File as FileIcon,
  Folder,
  LayoutGrid,
  List,
  Search,
  X,
} from 'lucide-react-native';
import { FlashList } from '@shopify/flash-list';
import { ActivityIndicator, Modal, Pressable, TextInput, View } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import type { NativeDirectoryEntry } from '../../../../modules/native/src/KlodaSyncRuntimeModule';
import { formatBytes } from '../../../shared/lib/format-bytes';
import { useThemeColors } from '../../../shared/theme/theme-provider';
import { Text } from '../../../shared/ui/text';
import { type ExplorerSortBy, useDirectoryExplorer } from '../model/use-directory-explorer';

export function FilesExplorerModal({
  visible,
  sourceId,
  sourceName,
  exclusions,
  onToggleExclusion,
  onClose,
}: {
  visible: boolean;
  sourceId: string | null;
  sourceName: string;
  exclusions: string[];
  onToggleExclusion: (sourceId: string, relativePath: string) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const colors = useThemeColors();
  const insets = useContext(SafeAreaInsetsContext) ?? { top: 0, bottom: 0, left: 0, right: 0 };
  const explorer = useDirectoryExplorer({
    sourceId: visible ? sourceId : null,
    exclusions,
    onToggleExclusion,
  });

  const sortOptions: { id: ExplorerSortBy; label: string }[] = [
    { id: 'name', label: t('ui.sources.explorerSortName') },
    { id: 'date', label: t('ui.sources.explorerSortDate') },
    { id: 'size', label: t('ui.sources.explorerSortSize') },
  ];

  const renderEntry = ({ item }: { item: NativeDirectoryEntry }) => {
    const excluded = explorer.isExcluded(item.relativePath);
    const directExcluded = explorer.isDirectlyExcluded(item.relativePath);
    const toggleLabel = excluded
      ? t('ui.sources.explorerInclude', { name: item.name })
      : t('ui.sources.explorerExclude', { name: item.name });
    const meta = item.isDirectory
      ? t('ui.sources.explorerFolder')
      : formatBytes(item.sizeBytes, i18n.language);

    if (explorer.viewMode === 'grid') {
      return (
        <View className="flex-1 p-1.5">
          <View className={`rounded-2xl border p-3 ${excluded ? 'border-border-subtle bg-surface-2 opacity-70' : 'border-border-subtle bg-surface-1'}`}>
            <View className="mb-2 flex-row items-center justify-between">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={toggleLabel}
                onPress={() => explorer.toggleExclude(item.relativePath)}
                className={`h-7 w-7 items-center justify-center rounded-lg border ${excluded ? 'border-border-strong bg-surface-1' : 'border-brand bg-brand'}`}
              >
                {!excluded && <Check size={14} color={colors['on-brand']} />}
              </Pressable>
              {item.isDirectory
                ? <Folder size={22} color={excluded ? colors['text-tertiary'] : colors['brand-text']} />
                : <FileIcon size={20} color={colors['text-secondary']} />}
            </View>
            <Pressable
              disabled={!item.isDirectory}
              accessibilityRole={item.isDirectory ? 'button' : undefined}
              onPress={() => explorer.openFolder(item)}
              className="gap-0.5"
            >
              <Text numberOfLines={2} className="text-xs font-inter-semibold text-primary-text">
                {item.name}
              </Text>
              <Text numberOfLines={1} className="font-sans text-[11px] text-secondary-text">
                {directExcluded ? t('ui.sources.explorerExcludedHint') : meta}
              </Text>
            </Pressable>
          </View>
        </View>
      );
    }

    return (
      <View className={`mx-4 mb-2 flex-row items-center gap-3 rounded-2xl border px-3 py-2.5 ${excluded ? 'border-border-subtle bg-surface-2 opacity-75' : 'border-border-subtle bg-surface-1'}`}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={toggleLabel}
          accessibilityState={{ checked: !excluded }}
          onPress={() => explorer.toggleExclude(item.relativePath)}
          className={`h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${excluded ? 'border-border-strong bg-surface-1' : 'border-brand bg-brand'}`}
        >
          {!excluded && <Check size={15} color={colors['on-brand']} />}
        </Pressable>
        <Pressable
          disabled={!item.isDirectory}
          accessibilityRole={item.isDirectory ? 'button' : undefined}
          onPress={() => explorer.openFolder(item)}
          className="min-w-0 flex-1 flex-row items-center gap-2.5 active:opacity-75"
        >
          <View className="h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-surface-2">
            {item.isDirectory
              ? <Folder size={18} color={excluded ? colors['text-tertiary'] : colors['brand-text']} />
              : <FileIcon size={17} color={colors['text-secondary']} />}
          </View>
          <View className="min-w-0 flex-1 gap-0.5">
            <Text numberOfLines={1} className="text-sm font-inter-medium text-primary-text">
              {item.name}
            </Text>
            <Text numberOfLines={1} className="font-sans text-xs text-secondary-text">
              {excluded ? t('ui.sources.explorerExcludedHint') : meta}
            </Text>
          </View>
          {item.isDirectory && <ChevronRight size={16} color={colors['text-tertiary']} />}
        </Pressable>
      </View>
    );
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View className="flex-1 bg-background" style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}>
        <View className="flex-row items-center justify-between border-b border-border-subtle px-4 py-3">
          <View className="min-w-0 flex-1 pr-2">
            <Text numberOfLines={1} className="text-base font-inter-semibold text-primary-text">
              {sourceName || t('ui.sources.explorerTitle')}
            </Text>
            <Text className="font-sans text-xs text-secondary-text">{t('ui.sources.explorerTitle')}</Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('ui.sources.explorerClose')}
            onPress={onClose}
            className="h-10 w-10 items-center justify-center rounded-full bg-surface-2 active:opacity-75"
          >
            <X size={18} color={colors['text-primary']} />
          </Pressable>
        </View>

        <View className="gap-2.5 px-4 py-3">
          <View className="flex-row flex-wrap items-center gap-1">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('ui.sources.explorerRoot')}
              onPress={() => explorer.navigateToCrumb(-1)}
              className="rounded-lg bg-surface-2 px-2 py-1 active:opacity-75"
            >
              <Text className="text-xs font-inter-medium text-primary-text">{t('ui.sources.explorerRoot')}</Text>
            </Pressable>
            {explorer.pathStack.map((crumb, index) => (
              <View key={crumb.relativePath} className="flex-row items-center gap-1">
                <ChevronRight size={12} color={colors['text-tertiary']} />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={crumb.label}
                  onPress={() => explorer.navigateToCrumb(index)}
                  className="rounded-lg bg-surface-2 px-2 py-1 active:opacity-75"
                >
                  <Text className="text-xs font-inter-medium text-primary-text">{crumb.label}</Text>
                </Pressable>
              </View>
            ))}
          </View>

          <View className="flex-row items-center gap-2 rounded-2xl border border-border-subtle bg-surface-1 px-3 py-2">
            <Search size={16} color={colors['text-tertiary']} />
            <TextInput
              value={explorer.searchQuery}
              onChangeText={explorer.setSearchQuery}
              placeholder={t('ui.sources.explorerSearch')}
              placeholderTextColor={colors['text-tertiary']}
              className="min-w-0 flex-1 font-sans text-sm text-primary-text"
            />
          </View>

          <View className="flex-row items-center justify-between gap-2">
            <View className="flex-row items-center gap-1.5">
              {sortOptions.map((option) => {
                const active = explorer.sortBy === option.id;
                return (
                  <Pressable
                    key={option.id}
                    accessibilityRole="button"
                    accessibilityLabel={option.label}
                    onPress={() => explorer.toggleSort(option.id)}
                    className={`flex-row items-center gap-1 rounded-xl border px-2.5 py-1.5 active:opacity-80 ${active ? 'border-action bg-action' : 'border-border-subtle bg-surface-1'}`}
                  >
                    <Text className={`text-xs font-inter-medium ${active ? 'text-on-action' : 'text-secondary-text'}`}>
                      {option.label}
                    </Text>
                    {active && (explorer.sortDir === 'asc'
                      ? <ArrowUp size={12} color={colors['on-action']} />
                      : <ArrowDown size={12} color={colors['on-action']} />)}
                  </Pressable>
                );
              })}
            </View>
            <View className="flex-row items-center gap-1 rounded-xl border border-border-subtle bg-surface-1 p-0.5">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('ui.sources.explorerViewList')}
                onPress={() => explorer.setViewMode('list')}
                className={`h-8 w-8 items-center justify-center rounded-lg ${explorer.viewMode === 'list' ? 'bg-surface-2' : ''}`}
              >
                <List size={15} color={explorer.viewMode === 'list' ? colors['text-primary'] : colors['text-tertiary']} />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('ui.sources.explorerViewGrid')}
                onPress={() => explorer.setViewMode('grid')}
                className={`h-8 w-8 items-center justify-center rounded-lg ${explorer.viewMode === 'grid' ? 'bg-surface-2' : ''}`}
              >
                <LayoutGrid size={15} color={explorer.viewMode === 'grid' ? colors['text-primary'] : colors['text-tertiary']} />
              </Pressable>
            </View>
          </View>
        </View>

        {explorer.loading ? (
          <View className="flex-1 items-center justify-center gap-2 px-6">
            <ActivityIndicator color={colors['brand-text']} />
            <Text className="font-sans text-sm text-secondary-text">{t('ui.sources.explorerLoading')}</Text>
          </View>
        ) : (
          <FlashList
            key={explorer.viewMode}
            data={explorer.entries}
            keyExtractor={(item) => item.relativePath}
            numColumns={explorer.viewMode === 'grid' ? 2 : 1}
            renderItem={renderEntry}
            ListEmptyComponent={
              <View className="items-center justify-center px-6 py-12">
                <Text className="text-center font-sans text-sm text-secondary-text">
                  {t('ui.sources.explorerEmpty')}
                </Text>
              </View>
            }
          />
        )}
      </View>
    </Modal>
  );
}
