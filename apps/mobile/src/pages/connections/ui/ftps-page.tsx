import { useState } from 'react';
import { Keyboard, View, TextInput } from 'react-native';
import { ConfirmModal } from '../../../shared/ui/confirm-modal';
import { useTranslation } from 'react-i18next';
import { MobilePanel, MobileSurface } from '../../../widgets/mobile-surface/ui';
import { FieldLabel } from '../../../shared/ui/field-info-tooltip';
import { useThemeColors } from '../../../shared/theme/theme-provider';
import { Text } from '../../../shared/ui/text';
import { PairingButton } from '../../../features/pairing/ui/pairing-button';
import { useFtpsBackup } from '../../../features/backup-setup/model/use-ftps-backup';

export function FtpsPage({ onBack }: { onBack: () => void }) {
  const { t } = useTranslation(), m = useFtpsBackup(), colors = useThemeColors();
  const [confirmRemove, setConfirmRemove] = useState(false);
  const ready = m.status?.supported === true;
  const fields = { address:'server',port:'port',root:'folder',username:'username',hostname:'hostname',password:'password' } as const;
  const infoKeys: Partial<Record<keyof typeof fields, string>> = { hostname: 'destinations.ftps.info.hostname' };
  const hintKeys: Partial<Record<keyof typeof fields, string>> = { address: 'destinations.ftps.hints.address', root: 'destinations.ftps.hints.root', hostname: 'destinations.ftps.hints.hostname' };
  return <MobileSurface title={t('ui.providers.ftp')} description={t('destinations.ftps.scope')} onBack={onBack}>
    <MobilePanel>
      <Text className="font-sans text-sm text-secondary-text">{t('destinations.ftps.trustHint')}</Text>
      {!ready && <Text accessibilityRole="alert" className="font-sans text-sm text-secondary-text">{t('ui.integrationUnavailable')}</Text>}
      {Object.entries(fields).map(([key,label]) => {
        const fieldKey = key as keyof typeof fields;
        const fieldLabel = t(label === 'password' ? 'onboarding.password' : `ui.providerFields.${label}`);
        const info = infoKeys[fieldKey];
        const hint = hintKeys[fieldKey];
        return <View className="gap-1.5" key={key}>
          <FieldLabel label={fieldLabel} info={info ? t(info) : undefined} />
          <TextInput accessibilityLabel={fieldLabel} placeholder={t(`destinations.ftps.placeholders.${key}`)} placeholderTextColor={colors['text-tertiary']}
            keyboardType={key === 'port' ? 'number-pad' : 'default'} editable={ready && !m.working} secureTextEntry={key === 'password'} autoCapitalize="none" autoCorrect={false}
            className="font-sans min-h-[48px] rounded-xl border border-border-subtle bg-surface-1 p-3 text-base text-primary-text"
            value={m.form[fieldKey]} onChangeText={value => m.edit(fieldKey,value)} />
          {hint && <Text className="font-sans text-xs leading-4 text-brand-text">{t(hint)}</Text>}
        </View>;
      })}
      <Text className="font-sans text-sm text-secondary-text">{t('destinations.ftps.enableHint')}</Text>
      <PairingButton disabled={!ready || m.working} label={t('destinations.ftps.saveEnable')} onPress={() => { Keyboard.dismiss(); void m.action('save'); }} />
      {m.status?.configured && <>
        <Text accessibilityLiveRegion="polite" className="font-sans text-sm text-secondary-text">{t(m.status.enabled ? 'destinations.enabled' : 'destinations.disabled')}</Text>
        <PairingButton variant="secondary" disabled={m.working} label={t(m.status.enabled ? 'destinations.disable' : 'destinations.enableSaved')} onPress={() => { void m.action(m.status?.enabled ? 'disable' : 'enable'); }} />
        {m.status.enabled && <PairingButton variant="secondary" disabled={m.working} label={t(m.status.running ? 'destinations.ftps.pause' : 'destinations.ftps.run')} onPress={() => { void m.action(m.status?.running ? 'pause' : 'run'); }} />}
        <PairingButton variant="destructive" disabled={m.working} label={t('ui.conn.remove')} onPress={() => setConfirmRemove(true)} />
      </>}
      {m.status?.run && <>
        <Text className="font-sans text-sm text-secondary-text">{t('destinations.ftps.lastRun')}</Text>
        <Text accessibilityLiveRegion="polite" className="font-sans text-sm text-secondary-text">{t(`destinations.states.${m.status.run.state}`)}</Text>
        <Text className="font-sans text-sm text-secondary-text">{t('destinations.itemCounts',{ files:m.status.run.counts.completedFiles,totalFiles:m.status.run.counts.files,photos:m.status.run.counts.completedPhotos,totalPhotos:m.status.run.counts.photos })}</Text>
        <Text className="font-sans text-sm text-secondary-text">{t('destinations.attempts',{ access:m.status.run.attempts,os:m.status.run.osAttempts })}</Text>
        {m.status.run.retryAt && <Text className="font-sans text-sm text-secondary-text">{t('transfer.retryAt',{ time:new Date(Number(m.status.run.retryAt)).toLocaleString() })}</Text>}
      </>}
      {(m.error || m.status?.run?.errorCode || m.status?.automaticError) && <Text accessibilityRole="alert" className="font-sans text-sm text-danger-text">{t(`destinations.ftps.errors.${m.error ?? m.status?.run?.errorCode ?? m.status?.automaticError}`,{ defaultValue:t(`transfer.errors.${m.error ?? m.status?.run?.errorCode ?? m.status?.automaticError}`,{ defaultValue:t('transfer.errors.outcome_unknown') }) })}</Text>}
    </MobilePanel>
    <ConfirmModal visible={confirmRemove} tone="danger" title={t('ui.conn.removeTitle')} description={t('ui.conn.removeBody')} onClose={() => setConfirmRemove(false)} actions={[
      { label: t('ui.conn.remove'), variant: 'destructive', onPress: () => { setConfirmRemove(false); void m.action('remove'); } },
      { label: t('ui.conn.cancel'), variant: 'secondary', onPress: () => setConfirmRemove(false) },
    ]} />
  </MobileSurface>;
}
