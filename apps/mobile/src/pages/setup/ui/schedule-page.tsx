import { useTranslation } from 'react-i18next';
import { CalendarClock, Check, Zap } from 'lucide-react-native';
import { Platform, Pressable, View } from 'react-native';
import { Text } from '../../../shared/ui/text';
import type { BackupSetupModel } from '../../../features/backup-setup/model/use-backup-setup';
import { BackupSinceCard } from '../../../features/backup-setup/ui/backup-since-card';
import { NoticeBox, RichCard, StepsBar } from '../../../shared/ui/rich';
import { WheelTimePicker } from '../../../shared/ui/wheel-time-picker';
import { MobileSurface } from '../../../widgets/mobile-surface/ui';
import { useThemeColors } from '../../../shared/theme/theme-provider';

export function SchedulePage({ model: m, onBack, onSaved }: { model: BackupSetupModel; onBack: () => void; onSaved: () => void }) {
  const colors = useThemeColors();
  const { t } = useTranslation();
  const save = async () => { if (await m.saveSchedule()) onSaved(); };
  const options = [
    ...(m.supportsLive
      ? [{
          id: 'live',
          selected: m.backupMode === 'live',
          icon: Zap,
          label: t(m.backupMode === 'live' ? 'onboarding.liveSelected' : 'onboarding.live'),
          onPress: () => m.setBackupMode('live'),
        }]
      : []),
    ...([12, 24] as const).map((hours) => {
      const selected = m.backupMode === 'scheduled' && m.intervalHours === hours;
      return {
        id: `every-${hours}`,
        selected,
        icon: CalendarClock,
        label: t(selected ? 'onboarding.everyHoursSelected' : 'onboarding.everyHours', { hours }),
        onPress: () => { m.setBackupMode('scheduled'); m.setIntervalHours(hours); },
      };
    }),
  ];

  return (
    <MobileSurface
      headerTop={<StepsBar current={2} />}
      title={t('ui.schedule.title')}
      onBack={onBack}
      footer={
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('onboarding.saveSchedule')}
          onPress={() => { void save(); }}
          className="min-h-[48px] w-full flex-row items-center justify-center gap-2 rounded-2xl border border-brand/40 bg-surface-2 px-5 py-3 active:opacity-85"
        >
          <Check size={18} color={colors['brand-text']} />
          <Text className="min-w-0 shrink text-center text-sm font-inter-semibold text-brand-text">
            {t('onboarding.saveSchedule')}
          </Text>
        </Pressable>
      }
    >
      <Text className="font-sans text-sm leading-5 text-secondary-text">
        {t(m.supportsLive ? (Platform.OS === 'ios' ? 'computer.iosSchedulePreference' : 'computer.androidSchedulePreference') : 'computer.schedulePreference')}
      </Text>
      <View className="gap-2.5">
        {options.map((option) => {
          const OptionIcon = option.icon;
          return (
            <Pressable
              key={option.id}
              accessibilityRole="radio"
              accessibilityLabel={option.label}
              accessibilityState={{ selected: option.selected, checked: option.selected }}
              onPress={option.onPress}
              className={`min-h-[60px] flex-row items-center gap-3 rounded-2xl border bg-surface-1 p-4 active:opacity-80 ${option.selected ? 'border-action' : 'border-border-subtle'}`}
            >
              <OptionIcon size={20} color={option.selected ? colors['brand-text'] : colors['text-secondary']} />
              <Text className="min-w-0 flex-1 text-sm font-inter-semibold text-primary-text">{option.label}</Text>
              <View className={`h-5 w-5 rounded-full border-4 ${option.selected ? 'border-action bg-background' : 'border-border-strong bg-surface-2'}`} />
            </Pressable>
          );
        })}
      </View>

      {m.backupMode === 'live' ? (
        <NoticeBox>
          <Text className="font-sans text-sm leading-5 text-secondary-text">{t('onboarding.liveDescription')}</Text>
        </NoticeBox>
      ) : (
        <RichCard className="gap-2 p-4">
          <Text className="text-sm font-inter-medium text-primary-text">{t('onboarding.localStartTime')}</Text>
          <WheelTimePicker
            label={t('onboarding.localStartTime')}
            onChange={m.setLocalTime}
            value={m.localTime}
          />
        </RichCard>
      )}

      <BackupSinceCard backupSince={m.backupSince} onChange={m.updateBackupSince} />

      {m.message && (
        <NoticeBox tone="danger">
          <Text accessibilityRole="alert" className="font-sans text-sm text-danger-text">{m.message}</Text>
        </NoticeBox>
      )}
    </MobileSurface>
  );
}
