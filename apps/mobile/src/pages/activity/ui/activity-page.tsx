import { FolderSync, Pause } from 'lucide-react-native';
import { useContext, useEffect, useState } from 'react';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { ActivityFilterMenu, ActivityJournalPanel, ActivitySegments } from './activity-journal-panel';
import { activityNowJobs, type ActivityFilter, type ActivityTab } from '../../../features/file-transfer/model/activity-journal';
import { SmbItemsPanel } from './smb-items-panel';
import { SftpItemsPanel } from './sftp-items-panel';
import { FtpsItemsPanel } from './ftps-items-panel';
import { WebDavBackupsPanel } from './webdav-backups-panel';
import { WebDavReviewPanel } from './webdav-review-panel';
import { useWebDavBackup } from '../../../features/backup-setup/model/use-webdav-backup';
import { useTranslation } from 'react-i18next';
import { Alert, BackHandler, ScrollView, View, useWindowDimensions } from 'react-native';
import { Text } from '../../../shared/ui/text';
import { NativeSafeArea } from '../../../shared/ui/native-safe-area';
import { useFileTransfer } from '../../../features/file-transfer/model/use-file-transfer';
import { PairingButton } from '../../../features/pairing/ui/pairing-button';
import { ByteProgress } from '../../../shared/ui/byte-progress';
import { BackLink, IconTile, RichCard } from '../../../shared/ui/rich';
import { OwnBackups } from '../../../widgets/own-backups/own-backups';
import { formatBytes } from '../../../shared/lib/format-bytes';
import { useThemeColors } from '../../../shared/theme/theme-provider';

// `target`: the Backups view opened from one destination card shows only that destination's backups (18B/5r), titled
// with `targetLabel` (the provider's translation key) and returning to the Destinations tab.
export function ActivityPage({ onBack, view = 'activity', embedded = false, target, targetLabel }: { onBack: () => void; view?: 'activity' | 'backups'; embedded?: boolean; target?: string; targetLabel?: string }) {
  const colors = useThemeColors();
  const { t, i18n } = useTranslation();
  const insets = useContext(SafeAreaInsetsContext);
  const transfer = useFileTransfer();
  const webdav = useWebDavBackup();
  const { queue, error, working, peer, run, pause, resumeAutomatic, restoring, cancelRestore } = transfer;
  const Surface = embedded ? View : NativeSafeArea;
  const targetName = target && targetLabel ? t(targetLabel) : undefined;
  const [tab, setTab] = useState<ActivityTab>('now');
  const [filter, setFilter] = useState<ActivityFilter>('all');
  // Now stays mounted while History is shown: unmounting its provider panels would cancel their native requests.
  const past = view === 'activity' && tab === 'past';
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { onBack(); return true; });
    return () => subscription.remove();
  }, [onBack]);
  const { fontScale, height } = useWindowDimensions();
  const scrollChrome = fontScale > 1.3 || height < 600;
  const header = (
    <View className={scrollChrome ? 'gap-2' : `flex-row justify-between gap-4 px-4 pt-3 pb-2 ${past ? 'items-start' : 'items-center'}`}>
        <BackLink label={t(targetName ? 'ui.conn.backToTargets' : 'pairing.back')} onPress={onBack} />
        {past ? <ActivityFilterMenu filter={filter} onFilter={setFilter} /> : !embedded && <Text className={scrollChrome ? 'shrink text-base font-semibold text-primary-text' : 'shrink text-right text-base font-semibold text-primary-text'}>{t('pairing.brand')}</Text>}
      </View>
  );
  const controls = (view === 'activity' && !past) || restoring ? (
    <View
      className={scrollChrome ? 'gap-2.5 pt-3' : 'gap-2.5 border-t border-border-subtle bg-background px-4 pt-2.5'}
      style={scrollChrome ? undefined : { paddingBottom: embedded ? Math.max((insets?.bottom ?? 0) + 84, 96) : Math.max((insets?.bottom ?? 0) + 12, 16) }}
    >
        {restoring && <PairingButton label={t('transfer.backups.cancel')} size="sm" variant="secondary" onPress={() => { void cancelRestore(); }} />}
        {view === 'activity' && !past && <View className="flex-row gap-2.5">
          <View className="flex-1">
            {queue?.automaticPaused === true
              ? <PairingButton size="sm" label={t('transfer.continueAutomatic')} variant="secondary" disabled={working} onPress={() => { void resumeAutomatic(); }} />
              : <PairingButton size="sm" label={t('transfer.pause')} variant="secondary" disabled={working || !(queue?.running || queue?.automaticPaused === false)} icon={<Pause color={colors['text-primary']} size={16} />} onPress={() => { void pause(); }} />}
          </View>
          <View className="flex-1">
            <PairingButton size="sm" variant="primary" label={t('transfer.syncNow')} disabled={working} icon={<FolderSync size={16} />} onPress={() => { void run(); }} />
          </View>
        </View>}
      </View>
  ) : null;
  const transportErrorCodes = new Set([
    'lan_unavailable', 'connection_closed', 'wifi_required',
    'cellular_disabled', 'remote_unavailable', 'turn_quota_exceeded',
  ]);
  const latestRunSucceeded = queue?.run?.state === 'finished' && !queue.run.errorCode;
  const shownErrorCodes = new Set<string>();
  const showErrorCode = (code: string | undefined | null) => {
    if (!code || shownErrorCodes.has(code)) return false;
    if (latestRunSucceeded && transportErrorCodes.has(code)) return false;
    shownErrorCodes.add(code);
    return true;
  };
  return (
    <Surface className="flex-1 bg-background">
      {!scrollChrome && header}
      <ScrollView
        contentContainerClassName="gap-4 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: embedded && (!controls || scrollChrome) ? Math.max((insets?.bottom ?? 0) + 104, 128) : 32 }}
      >
        {scrollChrome && header}
        <Text accessibilityRole="header" className="text-[28px] font-inter-semibold leading-9 text-primary-text">{targetName ? t('destinations.restore.targetTitle', { name: targetName }) : t(view === 'backups' ? 'transfer.backups.title' : 'transfer.title')}</Text>
        {view === 'activity' && <ActivitySegments tab={tab} onChange={setTab} />}
        {past && <ActivityJournalPanel queue={queue} error={error} filter={filter} />}
        <View className={past ? 'hidden' : 'gap-4'} accessibilityElementsHidden={past} importantForAccessibility={past ? 'no-hide-descendants' : 'auto'}>
        {view === 'activity' && (webdav.status?.configured || transfer.webdavActionError || (webdav.error && webdav.error !== 'native_unsupported')) && <RichCard className="gap-3 p-5">
          <Text accessibilityRole="header" className="text-lg font-inter-semibold text-primary-text">{t('destinations.webdav')}</Text>
          {webdav.status && <Text className="font-sans text-sm text-secondary-text">{t(webdav.status.enabled ? 'destinations.enabled' : 'destinations.disabled')}</Text>}
          {webdav.status?.run && <>
            <Text accessibilityLiveRegion="polite" className="font-sans text-sm text-secondary-text">{t(`destinations.states.${webdav.status.run.state}`)}</Text>
            <Text className="font-sans text-sm text-secondary-text">{t('destinations.itemCounts', { files: webdav.status.run.counts.completedFiles, totalFiles: webdav.status.run.counts.files, photos: webdav.status.run.counts.completedPhotos, totalPhotos: webdav.status.run.counts.photos })}</Text>
            <Text className="font-sans text-sm text-secondary-text">{t('destinations.attempts', { access: webdav.status.run.attempts, os: webdav.status.run.osAttempts })}</Text>
          </>}
          {(transfer.webdavActionError || webdav.error || webdav.status?.run?.errorCode || webdav.status?.automaticError) && <Text accessibilityRole="alert" className="font-sans text-sm text-danger-text">{t(`transfer.errors.${transfer.webdavActionError ?? webdav.error ?? webdav.status?.run?.errorCode ?? webdav.status?.automaticError}`, { defaultValue: t('transfer.errors.outcome_unknown') })}</Text>}
        </RichCard>}
        {view === 'activity' && <><WebDavReviewPanel configured={Boolean(webdav.status?.configured)} /><SmbItemsPanel issues /><SftpItemsPanel issues /><FtpsItemsPanel issues /></>}
        {view === 'activity' && <Text accessibilityRole="header" className="text-lg font-inter-semibold text-primary-text">{t('destinations.pc')}</Text>}
        {!targetName && <Text className="font-sans text-xs leading-4 text-tertiary-text">{t(view === 'backups' ? 'transfer.backups.description' : 'transfer.description')}</Text>}
        {view === 'activity' && <>
        <RichCard className="gap-3 p-5">
          <IconTile tone="brand"><FolderSync color={colors['brand-text']} size={22} /></IconTile>
          <Text className="text-lg font-inter-semibold text-primary-text">{t(queue?.run?.state === 'retry_wait' ? 'transfer.retryWaiting' : queue?.running ? 'transfer.running' : 'transfer.waiting')}</Text>
          {queue?.transportMode && <Text className="font-sans text-xs font-inter-medium text-brand-text">{t(`transfer.transport.${queue.transportMode}`)}</Text>}
          {peer && <Text selectable className="font-sans text-sm leading-5 text-secondary-text">{t('transfer.peer', { fingerprint: peer })}</Text>}
          {queue?.run && <View accessibilityLiveRegion="polite">
            <Text className="font-sans text-sm leading-5 text-secondary-text">{t('transfer.runAttempt', { attempt: queue.run.attempts })}</Text>
            <Text className="font-sans text-sm leading-5 text-secondary-text">{t(`transfer.runStates.${queue.run.state}`)}</Text>
            {queue.run.retryAt && <Text className="font-sans text-sm leading-5 text-secondary-text">{t('transfer.retryAt', { time: new Date(Number(queue.run.retryAt)).toLocaleString() })}</Text>}
            {showErrorCode(queue.run.errorCode) && <Text accessibilityRole="alert" className="font-sans text-sm leading-5 text-danger-text">
              {t(`transfer.errors.${queue.run.errorCode}`, { defaultValue: t('transfer.errors.outcome_unknown') })}
            </Text>}
          </View>}
          {queue?.automaticRun && <View accessibilityLiveRegion="polite">
            <Text className="font-sans text-sm leading-5 text-secondary-text">{t('transfer.osAttempt', { attempt: queue.automaticRun.attempts })}</Text>
            {(queue.automaticRun.accessAttempts ?? 0) > 0 && <Text className="font-sans text-sm leading-5 text-secondary-text">{t('transfer.runAttempt', { attempt: queue.automaticRun.accessAttempts })}</Text>}
            <Text className="font-sans text-sm leading-5 text-secondary-text">{t(queue.automaticRun.accessAttempts !== undefined && queue.automaticRun.state === 'exhausted'
              ? 'transfer.runStates.needs_attention'
              : queue.automaticRun.accessAttempts !== undefined && queue.automaticRun.state === 'waiting' && queue.automaticRun.errorCode !== 'os_interrupted'
                ? 'transfer.retryWaiting' : `transfer.osStates.${queue.automaticRun.state}`)}</Text>
            {queue.automaticRun.retryAt && <Text className="font-sans text-sm leading-5 text-secondary-text">{t('transfer.retryAt', { time: new Date(Number(queue.automaticRun.retryAt)).toLocaleString() })}</Text>}
            {showErrorCode(queue.automaticRun.errorCode) && <Text accessibilityRole="alert" className="font-sans text-sm leading-5 text-danger-text">{t(`transfer.errors.${queue.automaticRun.errorCode}`, { defaultValue: t('transfer.errors.outcome_unknown') })}</Text>}
          </View>}
          {queue?.notificationsEnabled === false && <Text accessibilityLiveRegion="polite" className="font-sans text-sm leading-5 text-secondary-text">{t('transfer.notificationsDisabled')}</Text>}
          {queue?.automaticPaused === true && <Text accessibilityLiveRegion="polite" className="font-sans text-sm leading-5 text-secondary-text">{t('transfer.automaticPaused')}</Text>}
          {showErrorCode(queue?.automaticError) && <Text accessibilityRole="alert" className="font-sans text-sm leading-5 text-danger-text">{t(`transfer.errors.${queue?.automaticError}`, { defaultValue: t('transfer.errors.outcome_unknown') })}</Text>}
          {queue && <Text className="font-sans text-sm leading-5 text-secondary-text">{t('transfer.count', { count: queue.totalJobs })}</Text>}
          {!queue && !error && <Text className="font-sans text-sm leading-5 text-secondary-text">{t('pairing.loading')}</Text>}
          {showErrorCode(error) && <Text accessibilityRole="alert" className="font-sans text-sm leading-5 text-danger-text">{t(`transfer.errors.${error}`, { defaultValue: t('transfer.errors.outcome_unknown') })}</Text>}
        </RichCard>
        {view === 'activity' && queue?.automaticPaused !== undefined && <Text className="px-1 font-sans text-xs leading-4 text-tertiary-text">{t('transfer.pauseExplanation')}</Text>}
        {queue && activityNowJobs(queue).map((job) => {
          const percent = job.totalBytes !== undefined && BigInt(job.totalBytes) > 0n
            ? Number(BigInt(job.acknowledgedBytes) * 100n / BigInt(job.totalBytes)) : 0;
          return (
            <RichCard key={job.id} className="gap-3 p-5">
              <Text className="text-lg font-inter-semibold text-primary-text">{job.name}</Text>
              <Text className="font-sans text-sm leading-5 text-secondary-text">{t(`transfer.states.${job.state}`)}</Text>
              <Text className="font-sans text-sm leading-5 text-secondary-text">
                {t('transfer.bytes', {
                  acknowledged: formatBytes(job.acknowledgedBytes, i18n.language),
                  total: job.totalBytes !== undefined ? formatBytes(job.totalBytes, i18n.language) : t('transfer.unknownBytes'),
                })}
              </Text>
              {job.totalBytes !== undefined && BigInt(job.totalBytes) > 0n && (
                <ByteProgress label={job.name} percent={percent} />
              )}
              {job.state === 'owner_deleted' && <PairingButton label={t('transfer.rebackup')} variant="secondary" disabled={working || !!queue?.running}
                onPress={() => Alert.alert(t('transfer.rebackup'), t('transfer.rebackupConfirm'), [
                  { text: t('pairing.cancel'), style: 'cancel' },
                  { text: t('transfer.rebackup'), onPress: () => { void run(job); } },
                ], { cancelable: true })} />}
              {job.errorCode && !(transportErrorCodes.has(job.errorCode) && shownErrorCodes.has(job.errorCode)) && (
                <Text accessibilityRole="alert" className="font-sans text-sm leading-5 text-danger-text">{t(`transfer.errors.${job.errorCode}`, { defaultValue: t('transfer.errors.outcome_unknown') })}</Text>
              )}
            </RichCard>
          );
        })}
        {queue?.hasMore && <Text className="font-sans text-xs leading-4 text-tertiary-text">{t('transfer.more', { count: queue.totalJobs })}</Text>}
        </>}
        {view === 'backups' && error && <Text accessibilityRole="alert" className="font-sans text-sm leading-5 text-danger-text">{t(`transfer.errors.${error}`, { defaultValue: t('transfer.errors.outcome_unknown') })}</Text>}
        {view === 'backups' && (target ? <WebDavBackupsPanel target={target} name={targetName} /> : <><WebDavBackupsPanel /><SmbItemsPanel /><SftpItemsPanel /><FtpsItemsPanel /></>)}
        {((view === 'backups' && !target) || !embedded) && <OwnBackups transfer={transfer} />}
        </View>
        {scrollChrome && controls}
      </ScrollView>
      {!scrollChrome && controls}
    </Surface>
  );
}
