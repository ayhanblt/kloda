import { useTranslation } from 'react-i18next';
import { CalendarClock, Clock3, Layers, RefreshCw, ShieldCheck } from 'lucide-react-native';
import { Pressable, View } from 'react-native';
import { useThemeColors } from '../../../shared/theme/theme-provider';
import { NoticeBox, RichCard } from '../../../shared/ui/rich';
import { Text } from '../../../shared/ui/text';

function formatCutoff(epochMs: number, language: string): string {
  try {
    return new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(epochMs));
  } catch {
    return new Date(epochMs).toLocaleString();
  }
}

export function BackupSinceCard({
  backupSince,
  onChange,
}: {
  backupSince: number | null;
  onChange: (next: number | null) => void;
}) {
  const colors = useThemeColors();
  const { t, i18n } = useTranslation();
  const mode = backupSince === null ? 'all' : 'since';
  const formattedCutoff = backupSince !== null ? formatCutoff(backupSince, i18n.resolvedLanguage || i18n.language || 'tr') : '';

  const options = [
    {
      id: 'all' as const,
      selected: mode === 'all',
      icon: Layers,
      label: t('ui.backupSince.allItems'),
      hint: t('ui.backupSince.allItemsHint'),
      onPress: () => { if (backupSince !== null) onChange(null); },
    },
    {
      id: 'since' as const,
      selected: mode === 'since',
      icon: Clock3,
      label: t('ui.backupSince.fromNowOn'),
      hint: t('ui.backupSince.fromNowOnHint'),
      onPress: () => { if (backupSince === null) onChange(Date.now()); },
    },
  ];

  return (
    <RichCard className="gap-3 p-4">
      <View className="flex-row items-center gap-2.5">
        <CalendarClock size={18} color={colors['brand-text']} />
        <Text className="flex-1 text-sm font-inter-semibold text-primary-text">
          {t('ui.backupSince.title')}
        </Text>
      </View>

      <View accessibilityRole="radiogroup" accessibilityLabel={t('ui.backupSince.title')} className="gap-2">
        {options.map((option) => {
          const OptionIcon = option.icon;
          return (
            <Pressable
              key={option.id}
              accessibilityRole="radio"
              accessibilityLabel={option.label}
              accessibilityState={{ selected: option.selected, checked: option.selected }}
              onPress={option.onPress}
              className={`min-h-[60px] flex-row items-center gap-3 rounded-2xl border p-3.5 active:opacity-80 ${option.selected ? 'border-action bg-surface-2' : 'border-border-subtle bg-background'}`}
            >
              <OptionIcon size={18} color={option.selected ? colors['brand-text'] : colors['text-secondary']} />
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="text-sm font-inter-semibold text-primary-text">{option.label}</Text>
                <Text className="font-sans text-xs leading-4 text-secondary-text">{option.hint}</Text>
              </View>
              <View className={`h-5 w-5 shrink-0 rounded-full border-4 ${option.selected ? 'border-action bg-background' : 'border-border-strong bg-surface-2'}`} />
            </Pressable>
          );
        })}
      </View>

      {backupSince !== null && (
        <View className="gap-2.5">
          <NoticeBox tone="ok" icon={<ShieldCheck size={18} color={colors['brand-text']} />}>
            <View className="gap-1">
              <Text className="font-sans text-xs leading-5 text-primary-text">
                {t('ui.backupSince.activeNotice', { date: formattedCutoff })}
              </Text>
              <Text className="font-sans text-xs leading-5 text-secondary-text">
                {t('ui.backupSince.reversibleNote')}
              </Text>
            </View>
          </NoticeBox>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('ui.backupSince.resetNow')}
            onPress={() => onChange(Date.now())}
            className="min-h-[40px] self-start flex-row items-center gap-1.5 rounded-xl bg-surface-2 px-3 py-2 active:opacity-80"
          >
            <RefreshCw size={14} color={colors['brand-text']} />
            <Text className="text-xs font-inter-semibold text-primary-text">
              {t('ui.backupSince.resetNow')}
            </Text>
          </Pressable>
        </View>
      )}
    </RichCard>
  );
}
