import { useTranslation } from 'react-i18next';
import { Camera, FileText, FolderPlus, MessageCircle } from 'lucide-react-native';
import { Platform, Pressable, View } from 'react-native';
import type { DirectoryShortcutPreset } from '../../../../modules/native/src/KlodaSyncRuntimeModule';
import { useThemeColors } from '../../../shared/theme/theme-provider';
import { Text } from '../../../shared/ui/text';

interface ShortcutOption {
  preset: DirectoryShortcutPreset;
  labelKey: string;
  icon: 'documents' | 'whatsapp' | 'dcim' | 'custom';
}

const ANDROID_SHORTCUTS: ShortcutOption[] = [
  { preset: 'documents', labelKey: 'ui.sources.shortcutDocuments', icon: 'documents' },
  { preset: 'whatsapp', labelKey: 'ui.sources.shortcutWhatsapp', icon: 'whatsapp' },
  { preset: 'dcim', labelKey: 'ui.sources.shortcutDcim', icon: 'dcim' },
  { preset: 'custom', labelKey: 'ui.sources.shortcutCustom', icon: 'custom' },
];

export function FilesShortcuts({
  onSelectPreset,
}: {
  onSelectPreset: (preset: DirectoryShortcutPreset) => void;
}) {
  const { t } = useTranslation();
  const colors = useThemeColors();

  if (Platform.OS !== 'android') {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('onboarding.chooseFolder')}
        onPress={() => onSelectPreset('custom')}
        className="min-h-[56px] w-full flex-row items-center justify-center gap-2.5 rounded-2xl border border-border-subtle bg-surface-2 px-4 py-3 active:opacity-80"
      >
        <FolderPlus size={20} color={colors['text-primary']} />
        <Text className="text-sm font-inter-semibold text-primary-text">{t('onboarding.chooseFolder')}</Text>
      </Pressable>
    );
  }

  return (
    <View className="gap-2.5">
      <Text className="px-1 font-inter-semibold text-xs uppercase tracking-wide text-secondary-text">
        {t('ui.sources.shortcutsTitle')}
      </Text>
      <View className="flex-row flex-wrap gap-2">
        {ANDROID_SHORTCUTS.map((item) => {
          const label = t(item.labelKey);
          const IconComponent = item.icon === 'documents'
            ? FileText
            : item.icon === 'whatsapp'
              ? MessageCircle
              : item.icon === 'dcim'
                ? Camera
                : FolderPlus;
          return (
            <Pressable
              key={item.preset}
              accessibilityRole="button"
              accessibilityLabel={label}
              onPress={() => onSelectPreset(item.preset)}
              className="min-h-[52px] basis-[48%] grow flex-row items-center gap-2.5 rounded-2xl border border-border-subtle bg-surface-2 px-3.5 py-2.5 active:opacity-80"
            >
              <View className="h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-surface-1">
                <IconComponent size={16} color={item.preset === 'custom' ? colors['text-primary'] : colors['brand-text']} />
              </View>
              <Text numberOfLines={2} className="min-w-0 flex-1 text-xs font-inter-semibold text-primary-text">
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
