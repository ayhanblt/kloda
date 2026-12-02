import { Alert, Keyboard, View, TextInput } from 'react-native';
import { useTranslation } from 'react-i18next';
import { MobilePanel, MobileSurface } from '../../../widgets/mobile-surface/ui';
import { Text } from '../../../shared/ui/text';
import { PairingButton } from '../../../features/pairing/ui/pairing-button';
import { useFtpsBackup } from '../../../features/backup-setup/model/use-ftps-backup';

export function FtpsPage({ onBack }: { onBack: () => void }) {
  const { t } = useTranslation(), m = useFtpsBackup();
  const ready = m.status?.supported === true;
  const fields = { address:'server',port:'port',root:'folder',username:'username',hostname:'hostname',password:'password' } as const;
  return <MobileSurface title={t('ui.providers.ftp')} description={t('destinations.ftps.scope')} onBack={onBack}>
    <MobilePanel>
      <Text className="font-sans text-sm text-secondary-text">{t('destinations.ftps.trustHint')}</Text>
      {!ready && <Text accessibilityRole="alert" className="font-sans text-sm text-secondary-text">{t('ui.integrationUnavailable')}</Text>}
      {Object.entries(fields).map(([key,label]) => <View className="gap-2" key={key}>
        <Text className="text-sm font-inter-medium text-primary-text">{t(label === 'password' ? 'onboarding.password' : `ui.providerFields.${label}`)}</Text>
        <TextInput accessibilityLabel={t(label === 'password' ? 'onboarding.password' : `ui.providerFields.${label}`)} editable={ready && !m.working} secureTextEntry={key === 'password'} autoCapitalize="none" autoCorrect={false}
          className="font-sans min-h-[48px] rounded-xl border border-border-subtle bg-surface-1 p-3 text-base text-primary-text"
          value={m.form[key as keyof typeof fields]} onChangeText={value => m.edit(key as keyof typeof fields,value)} />
      </View>)}
      <Text className="font-sans text-sm text-secondary-text">{t('destinations.ftps.enableHint')}</Text>
      <PairingButton disabled={!ready || m.working} label={t('destinations.ftps.saveEnable')} onPress={() => { Keyboard.dismiss(); void m.action('save'); }} />
      {m.status?.configured && <>
        <Text accessibilityLiveRegion="polite" className="font-sans text-sm text-secondary-text">{t(m.status.enabled ? 'destinations.enabled' : 'destinations.disabled')}</Text>
        <PairingButton variant="secondary" disabled={m.working} label={t(m.status.enabled ? 'destinations.disable' : 'destinations.enableSaved')} onPress={() => { void m.action(m.status?.enabled ? 'disable' : 'enable'); }} />
        {m.status.enabled && <PairingButton variant="secondary" disabled={m.working} label={t(m.status.running ? 'destinations.ftps.pause' : 'destinations.ftps.run')} onPress={() => { void m.action(m.status?.running ? 'pause' : 'run'); }} />}
        <PairingButton variant="destructive" disabled={m.working} label={t('ui.conn.remove')} onPress={() => Alert.alert(t('ui.conn.removeTitle'), t('ui.conn.removeBody'), [
          { text: t('ui.conn.cancel'), style: 'cancel' },
          { text: t('ui.conn.remove'), style: 'destructive', onPress: () => { void m.action('remove'); } },
        ], { cancelable: true })} />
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
  </MobileSurface>;
}
