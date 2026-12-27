import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bell, BookOpen, Bug, Clock3, ExternalLink, FileText, Folder, Globe, HardDrive, Image as ImageIcon, Info, KeyRound, Languages, Laptop, LifeBuoy, RotateCcw, Scale, Shield, ShieldCheck, Signal } from 'lucide-react-native';
import { Linking, Modal, Platform, Pressable, ScrollView, View } from 'react-native';
import { ConfirmModal } from '../../../shared/ui/confirm-modal';
import { Text } from '../../../shared/ui/text';
import type { NavigateMobile } from '../../../shared/model/mobile-navigation';
import { IconTile, ListRow, PillSegmented, RichCard, SectionLabel } from '../../../shared/ui/rich';
import { PairingButton } from '../../../features/pairing/ui/pairing-button';
import { loadCellularBackup, loadRemotePcAccess, saveCellularBackup, saveRemotePcAccess } from '../../../shared/api/network-policy';
import { configuredAppVersion } from '../../../shared/config/app-version';
import { LEGAL_URLS, OPEN_SOURCE_NOTICES } from '../../../shared/config/legal';
import { buildCrashReport, type SanitizedCrashReport } from '../../../shared/lib/crash-report';
import { CrashReportModal } from '../../../shared/ui/crash-report-modal';
import { useTheme, type ThemePreference, useThemeColors } from '../../../shared/theme/theme-provider';
import { MobileSurface } from '../../../widgets/mobile-surface/ui';

export function SettingsPage({ navigate }: { navigate: NavigateMobile }) {
  const colors = useThemeColors();
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const activeLanguage = i18n.resolvedLanguage?.split('-')[0] ?? 'tr';
  const [cellular, setCellular] = useState(false);
  const [remotePcAccess, setRemotePcAccess] = useState(true);
  const [licensesOpen, setLicensesOpen] = useState(false);
  const [manualReport, setManualReport] = useState<SanitizedCrashReport | null>(null);
  const [cellularConfirm, setCellularConfirm] = useState(false);
  const openLegalUrl = (url: string) => { void Linking.openURL(url).catch(() => undefined); };

  useEffect(() => {
    let alive = true;
    void loadCellularBackup().then((enabled) => {
      if (alive) setCellular(enabled);
    });
    void loadRemotePcAccess().then((enabled) => {
      if (alive) setRemotePcAccess(enabled);
    });
    return () => { alive = false; };
  }, []);

  const persistCellular = (next: boolean) => {
    setCellular(next);
    void saveCellularBackup(next).catch(() => { setCellular(!next); });
  };

  const toggleRemotePcAccess = () => {
    const next = !remotePcAccess;
    setRemotePcAccess(next);
    void saveRemotePcAccess(next).catch(() => { setRemotePcAccess(!next); });
  };

  const toggleCellular = () => {
    if (cellular) {
      persistCellular(false);
      return;
    }
    setCellularConfirm(true);
  };

  return (
    <MobileSurface title={t('ui.settings.title')} onBack={() => navigate('home')}>
      <SectionLabel title={t('ui.settings.backup')} />
      <RichCard className="p-1">
        <ListRow icon={<Folder size={19} color={colors['text-primary']} />} title={t('ui.sources.title')} onPress={() => navigate('sources')} />
        <ListRow divider icon={<Clock3 size={19} color={colors['text-primary']} />} title={t('ui.schedule.title')} onPress={() => navigate('schedule')} />
        <ListRow divider icon={<HardDrive size={19} color={colors['text-primary']} />} title={t('ui.nav.backups')} onPress={() => navigate('backups')} />
        <ListRow divider icon={<KeyRound size={19} color={colors['text-primary']} />} title={t('recovery.settingsEntry')} onPress={() => navigate('recovery')} />
        <Pressable
          accessibilityRole="switch"
          accessibilityLabel={t('ui.settings.cellular')}
          accessibilityHint={t('ui.settings.cellularDesc')}
          accessibilityState={{ checked: cellular, disabled: false }}
          aria-checked={cellular}
          onPress={toggleCellular}
          className="min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-2.5 py-2.5 active:opacity-80"
        >
          <IconTile><Signal size={19} color={colors['text-primary']} /></IconTile>
          <View className="flex-1">
            <Text className="font-inter-medium text-base text-primary-text">{t('ui.settings.cellular')}</Text>
            <Text className="font-sans text-sm leading-5 text-secondary-text">{t('ui.settings.cellularDesc')}</Text>
          </View>
          <View className={`h-6 w-10 justify-center rounded-full border ${cellular ? 'border-brand bg-brand' : 'border-border-strong bg-surface-2'}`}>
            <View className={`h-4 w-4 rounded-full ${cellular ? 'ml-5 bg-white' : 'ml-0.5 bg-border-strong'}`} />
          </View>
        </Pressable>
        <Pressable
          accessibilityRole="switch"
          accessibilityLabel={t('ui.settings.remotePcAccess')}
          accessibilityHint={t('ui.settings.remotePcAccessDesc')}
          accessibilityState={{ checked: remotePcAccess, disabled: false }}
          aria-checked={remotePcAccess}
          onPress={toggleRemotePcAccess}
          className="min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-2.5 py-2.5 active:opacity-80"
        >
          <IconTile><Globe size={19} color={colors['text-primary']} /></IconTile>
          <View className="flex-1">
            <Text className="font-inter-medium text-base text-primary-text">{t('ui.settings.remotePcAccess')}</Text>
            <Text className="font-sans text-sm leading-5 text-secondary-text">{t('ui.settings.remotePcAccessDesc')}</Text>
          </View>
          <View className={`h-6 w-10 justify-center rounded-full border ${remotePcAccess ? 'border-brand bg-brand' : 'border-border-strong bg-surface-2'}`}>
            <View className={`h-4 w-4 rounded-full ${remotePcAccess ? 'ml-5 bg-white' : 'ml-0.5 bg-border-strong'}`} />
          </View>
        </Pressable>
      </RichCard>

      <SectionLabel title={t('ui.settings.privacy')} />
      <RichCard className="p-1">
        <ListRow
          icon={<ImageIcon size={19} color={colors['text-primary']} />}
          title={t('ui.settings.photoAccess')}
          subtitle={t('ui.settings.photoAccessDesc')}
          accessibilityLabel={t('ui.settings.photoAccess')}
          accessibilityHint={t('ui.settings.photoAccessDesc')}
          onPress={() => navigate('sources')}
        />
        <ListRow
          divider
          icon={<Bell size={19} color={colors['text-primary']} />}
          title={t('ui.settings.notifications')}
          subtitle={t('ui.settings.notificationsDesc')}
          accessibilityLabel={t('ui.settings.notifications')}
          accessibilityHint={t('ui.settings.notificationsDesc')}
          onPress={() => navigate('activity')}
        />
      </RichCard>

      <RichCard className="gap-3 p-4">
        <Text accessibilityRole="header" className="text-base font-inter-semibold text-primary-text">{t('statusUi.appearance')}</Text>
        <PillSegmented
          accessibilityLabel={t('statusUi.appearance')}
          value={theme.preference}
          onChange={theme.setPreference}
          options={(['system', 'dark', 'light'] as ThemePreference[]).map((value) => ({
            id: value,
            label: t(`statusUi.${value}`),
          }))}
        />
        <View className="mt-2 flex-row items-center gap-2">
          <Languages size={17} color={colors['text-secondary']} />
          <Text accessibilityRole="header" className="text-base font-inter-semibold text-primary-text">{t('ui.language')}</Text>
        </View>
        <PillSegmented
          accessibilityLabel={t('ui.language')}
          value={activeLanguage}
          onChange={(language) => { void i18n.changeLanguage(language); }}
          options={['tr', 'en', 'de'].map((language) => ({
            id: language,
            label: t(`statusUi.languageNames.${language}`),
          }))}
        />
      </RichCard>

      <SectionLabel title={t('ui.settings.background')} />
      <RichCard className="gap-3 p-4">
        <IconTile tone="brand"><ShieldCheck size={20} color={colors['brand-text']} /></IconTile>
        <Text className="font-sans text-sm leading-5 text-secondary-text">{t(Platform.OS === 'ios' ? 'computer.iosBackground' : 'computer.androidBackground')}</Text>
        <PairingButton variant="secondary" label={t('transfer.title')} onPress={() => navigate('activity')} />
      </RichCard>

      <PairingButton
        variant="secondary"
        icon={<RotateCcw size={18} color={colors['text-primary']} />}
        label={t('ui.settings.rerunSetup')}
        onPress={() => navigate('intro')}
      />

      <SectionLabel title={t('ui.settings.about')} />
      <RichCard className="p-1">
        <ListRow
          icon={<Laptop size={19} color={colors['text-primary']} />}
          title={t('desktopDownload.settingsTitle')}
          subtitle={t('desktopDownload.settingsSubtitle')}
          trailing={<ExternalLink size={16} color={colors['text-tertiary']} />}
          onPress={() => openLegalUrl(LEGAL_URLS.download)}
        />
        <ListRow
          divider
          icon={<LifeBuoy size={19} color={colors['text-primary']} />}
          title={t('ui.settings.support')}
          trailing={<ExternalLink size={16} color={colors['text-tertiary']} />}
          onPress={() => openLegalUrl(LEGAL_URLS.support)}
        />
        <ListRow
          divider
          icon={<Shield size={19} color={colors['text-primary']} />}
          title={t('ui.settings.privacyPolicy')}
          trailing={<ExternalLink size={16} color={colors['text-tertiary']} />}
          onPress={() => openLegalUrl(LEGAL_URLS.privacy)}
        />
        <ListRow
          divider
          icon={<FileText size={19} color={colors['text-primary']} />}
          title={t('ui.settings.termsOfService')}
          trailing={<ExternalLink size={16} color={colors['text-tertiary']} />}
          onPress={() => openLegalUrl(LEGAL_URLS.terms)}
        />
        <ListRow
          divider
          icon={<BookOpen size={19} color={colors['text-primary']} />}
          title={t('ui.settings.documentation')}
          trailing={<ExternalLink size={16} color={colors['text-tertiary']} />}
          onPress={() => openLegalUrl(LEGAL_URLS.docs)}
        />
        <ListRow
          divider
          icon={<Bug size={19} color={colors['text-primary']} />}
          title={t('ui.settings.reportProblem')}
          onPress={() => setManualReport(buildCrashReport({ error: 'Manual diagnostic report', context: 'settings-manual' }))}
        />
        <ListRow
          divider
          icon={<Scale size={19} color={colors['text-primary']} />}
          title={t('ui.settings.licenses')}
          onPress={() => setLicensesOpen(true)}
        />
        <View
          accessible
          accessibilityLabel={`${t('ui.settings.configVersion')}: ${configuredAppVersion() ?? t('ui.settings.versionUnknown')}`}
          className="min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-2.5 py-2.5"
        >
          <IconTile><Info size={19} color={colors['text-primary']} /></IconTile>
          <Text className="flex-1 font-inter-medium text-base text-primary-text">{t('ui.settings.configVersion')}</Text>
          <Text className="font-sans text-sm text-secondary-text">{configuredAppVersion() ?? t('ui.settings.versionUnknown')}</Text>
        </View>
      </RichCard>

      <CrashReportModal report={manualReport} onDismiss={() => setManualReport(null)} />

      {licensesOpen && (
        <Modal animationType="slide" visible onRequestClose={() => setLicensesOpen(false)}>
          <View className="flex-1 bg-background px-5 pb-8 pt-12">
            <View className="mb-4 flex-row items-center justify-between gap-3">
              <Text accessibilityRole="header" className="text-xl font-inter-semibold text-primary-text">
                {t('ui.settings.licensesTitle')}
              </Text>
              <PairingButton size="sm" variant="secondary" label={t('ui.settings.close')} onPress={() => setLicensesOpen(false)} />
            </View>
            <ScrollView className="flex-1 rounded-2xl border border-border-subtle bg-surface-1 p-4">
              <Text selectable className="font-sans text-xs leading-5 text-secondary-text">
                {OPEN_SOURCE_NOTICES}
              </Text>
            </ScrollView>
          </View>
        </Modal>
      )}
      <ConfirmModal
        visible={cellularConfirm}
        tone="attention"
        title={t('ui.settings.cellularWarningTitle')}
        description={t('ui.settings.cellularWarningBody')}
        onClose={() => setCellularConfirm(false)}
        actions={[
          { label: t('ui.settings.cellularWarningConfirm'), variant: 'primary', onPress: () => { setCellularConfirm(false); persistCellular(true); } },
          { label: t('ui.settings.cellularWarningCancel'), variant: 'secondary', onPress: () => setCellularConfirm(false) },
        ]}
      />
    </MobileSurface>
  );
}
