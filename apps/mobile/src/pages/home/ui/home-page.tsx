import { useContext, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { History, Lock, Pause, Play, RefreshCw } from 'lucide-react-native';
import { Linking, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { Text } from '../../../shared/ui/text';
import { RichCard } from '../../../shared/ui/rich';
import { HeroEmptyVisual } from '../../../shared/ui/hero-empty-visual';
import { LimitedPhotoNotice } from '../../../shared/ui/limited-photo-notice';
import type { GalleryPage } from '../../../shared/api/gallery';
import { formatBytes } from '../../../shared/lib/format-bytes';
import { useThemeColors } from '../../../shared/theme/theme-provider';
import type { NavigateMobile } from '../../../shared/model/mobile-navigation';
import { markFirstBackupOrPairingCompleted, maybeShowInterstitial, updateAdBackupActive } from '../../../shared/ads/interstitial-manager';
import { homeStatus, otherTargetState, targetProgressText, type HomeState, type StatusProgress } from '../model/home-status';
import { useHeroPhotos } from '../model/use-hero-photos';
import { useHomeStatus } from '../model/use-home-status';
import { HeroMosaic, HeroMosaicSkeleton, type HeroPhoto } from './hero-mosaic';
import { ConfiguredHomeSection, SetupHomeSection, type StatusTarget } from './status-sections';

interface StatusViewProps {
  state: HomeState;
  progress?: StatusProgress;
  targets: StatusTarget[];
  sourceCount: number;
  paused: boolean;
  working: boolean;
  navigate: NavigateMobile;
  run: () => void;
  pause: () => void;
  resume: () => void;
  // The action drives only the PC queue and the original WebDAV run; other destinations start from their own card.
  action?: boolean;
  heroPhotos?: HeroPhoto[];
  heroPermission?: GalleryPage['permission'] | null;
  heroLoading?: boolean;
  onManageLimited?: () => void;
  pcFolderPending?: { name?: string } | null;
  pcRevoked?: { name?: string } | null;
  icloudPending?: { local: number; pending: number } | null;
}

const styles = StyleSheet.create({
  fadeContainer: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 76 },
});

export function HomePage({ sourceCount, navigate }: { sourceCount: number; navigate: NavigateMobile }) {
  const { t, i18n } = useTranslation();
  const model = useHomeStatus(sourceCount);
  const { transfer, webdav, pcSelected, others } = model;
  const { heroPhotos, heroPermission, heroLoading, manageLimited: handleManageLimited } = useHeroPhotos(sourceCount);

  const manualBackupRef = useRef(false);
  const prevHomeStateRef = useRef<HomeState>(model.state);
  useEffect(() => {
    updateAdBackupActive(model.state === 'syncing' || model.state === 'connecting');
    if (prevHomeStateRef.current === 'syncing' && model.state === 'safe') {
      void markFirstBackupOrPairingCompleted();
      if (manualBackupRef.current) { manualBackupRef.current = false; void maybeShowInterstitial('manual_backup_complete'); }
    } else if (model.state !== 'syncing' && model.state !== 'safe') manualBackupRef.current = false;
    prevHomeStateRef.current = model.state;
  }, [model.state]);

  // Resume only restarts automatic runs; a paused manual WebDAV or other-target run starts again.
  // Never both at once on PC/WebDAV: the automatic run would then fail with backup_busy.
  const manualPaused = transfer.queue?.automaticPaused !== true && webdav.status?.run?.state === 'paused' && !webdav.status.run.automatic;
  const hasBaseTarget = pcSelected === true || webdav.status?.enabled === true;
  const otherPaused = others.some(target => target.enabled && target.run?.state === 'paused');
  const runAll = () => { manualBackupRef.current = true; if (hasBaseTarget) void transfer.run(); void model.otherControls?.run(); };
  const pauseAll = () => { if (hasBaseTarget) void transfer.pause(); void model.otherControls?.pause(); };
  const resumeAll = () => { if (hasBaseTarget) void (manualPaused ? transfer.run() : transfer.resumeAutomatic()); if (otherPaused) void model.otherControls?.run(); };
  const pcFolderPending = pcSelected && model.pcScope?.state === 'not_approved' ? { name: model.pcName ?? undefined } : null;
  const pcRevoked = pcSelected && model.pcScope?.state === 'revoked' ? { name: model.pcName ?? undefined } : null;
  const revokedPausedRef = useRef(false);
  useEffect(() => {
    if (!pcRevoked) { revokedPausedRef.current = false; return; }
    const needsPause = transfer.queue?.automaticPaused !== true && (transfer.queue?.running || transfer.queue?.automaticRun?.state === 'waiting');
    if (needsPause && !revokedPausedRef.current) { revokedPausedRef.current = true; void transfer.pause(); }
  }, [pcRevoked, transfer]);
  const isRevokedPaused = transfer.queue?.automaticPaused === true;
  const icloudPending = !transfer.queue?.running && (transfer.queue?.icloudPendingCount ?? 0) > 0
    ? { local: transfer.queue?.localCompletedCount ?? 0, pending: transfer.queue?.icloudPendingCount ?? 0 } : null;
  const targets: StatusTarget[] = [];
  if (pcSelected) targets.push({ id: 'pc', label: model.pcName || t('computer.title'), kind: 'pc', page: 'computer',
    state: pcRevoked ? 'revoked' : pcFolderPending ? 'folderPending' : homeStatus({ sourceCount, pcSelected, pcScopeState: model.pcScope?.state ?? null, queue: transfer.queue, webdav: { configured: false, enabled: false, running: false }, pcError: transfer.error }).state,
    progressText: transfer.queue?.running && (transfer.queue.photoTotalCount ?? 0) > 0
      ? `${transfer.queue.photoCompletedCount ?? 0} / ${transfer.queue.photoTotalCount}`
      : transfer.queue?.running && transfer.queue.totalBytes !== undefined && BigInt(transfer.queue.totalBytes) > 0n
        ? `${formatBytes(transfer.queue.acknowledgedBytes ?? '0', i18n.language)} / ${formatBytes(transfer.queue.totalBytes, i18n.language)}` : undefined });
  if (webdav.status?.configured) targets.push({ id: webdav.status.targetId ?? 'webdav', label: webdav.status.config ? new URL(webdav.status.config.endpoint).hostname : t('onboarding.webdavTitle'), kind: 'nas', provider: 'webdav', page: 'storage',
    state: webdav.status.enabled ? homeStatus({ sourceCount, pcSelected: false, queue: null, webdav: webdav.status, webdavError: webdav.error ?? transfer.webdavActionError }).state : 'disabled',
    progressText: targetProgressText(webdav.status.running, webdav.status.run, i18n.language) });
  for (const target of others) targets.push({ id: target.id, label: target.label, kind: target.kind, provider: target.provider, page: 'connections', state: target.enabled ? otherTargetState(target) : 'disabled',
    progressText: targetProgressText(target.running || target.run?.state === 'running', target.run, i18n.language) });
  return <StatusView state={model.state} progress={model.progress} targets={targets} sourceCount={sourceCount}
    paused={isRevokedPaused || webdav.status?.run?.state === 'paused' || otherPaused} working={transfer.working || webdav.working || model.otherControls?.working === true}
    navigate={navigate} run={runAll} pause={pauseAll} resume={resumeAll}
    heroPhotos={heroPhotos} heroPermission={heroPermission} heroLoading={heroLoading} onManageLimited={handleManageLimited} pcFolderPending={pcFolderPending} pcRevoked={pcRevoked} icloudPending={icloudPending} />;
}

export function StatusView({
  state, progress, targets, sourceCount, paused, working, navigate, run, pause, resume,
  action = true, heroPhotos = [], heroPermission = null, heroLoading = false, onManageLimited, pcFolderPending = null, pcRevoked = null, icloudPending = null,
}: StatusViewProps) {
  const { t, i18n } = useTranslation();
  const c = useThemeColors();
  const insets = useContext(SafeAreaInsetsContext);
  const { height } = useWindowDimensions();
  const tallViewport = height - (insets?.bottom ?? 0) >= 800;
  const primary = state === 'setup';
  const showResume = paused && state !== 'safe';
  const showPause = state === 'syncing' || state === 'connecting' || state === 'retry_wait';
  const buttonBrand = primary || state === 'safe' || state === 'error' || state === 'attention';
  const button = primary ? () => navigate(sourceCount ? 'computer' : 'sources') : showPause ? pause : state === 'attention' ? () => navigate('activity') : showResume ? resume : run;
  const label = primary ? t(sourceCount ? 'statusUi.chooseTarget' : 'statusUi.chooseSources') : showPause ? t('statusUi.pause') : state === 'attention' ? t('statusUi.review') : showResume ? t('statusUi.resume') : t('statusUi.backupNow');
  const Icon = showPause ? Pause : showResume ? Play : RefreshCw;
  const heroDotClass = state === 'error' ? 'bg-danger' : state === 'attention' || state === 'connecting' || state === 'retry_wait' ? 'bg-attention' : state === 'safe' || state === 'syncing' ? 'bg-brand' : 'bg-tertiary-text';
  const activeDestinations = targets.filter((target) => target.state !== 'disabled').map((target) => target.kind);
  const filledSegments = progress ? Math.max(1, Math.min(12, Math.round((progress.percent / 100) * 12))) : 0;

  return (
    <ScrollView className="flex-1 bg-background" contentContainerClassName="gap-3.5 px-4 pt-3" contentContainerStyle={{ paddingBottom: Math.max((insets?.bottom ?? 0) + 104, 128) }}>
      <View className="min-h-11 flex-row items-center justify-between gap-3 px-1">
        <Text className="text-xl font-inter-semibold text-primary-text">{t('statusUi.title')}</Text>
        {!primary && (
          <Pressable
            className="h-10 w-10 items-center justify-center rounded-full border border-border-subtle bg-surface-2 active:opacity-80"
            accessibilityRole="button"
            accessibilityLabel={t('statusUi.history')}
            onPress={() => navigate('activity')}
          >
            <History size={19} color={c['text-primary']} />
          </Pressable>
        )}
      </View>

      <RichCard>
        <View className="relative bg-surface-2">
          {heroPhotos.length > 0 ? (
            <HeroMosaic photos={heroPhotos} dimmed={primary} tall={tallViewport} />
          ) : heroLoading ? (
            <HeroMosaicSkeleton tall={tallViewport} />
          ) : (
            <HeroEmptyVisual
              visual={
                primary || heroPermission === 'denied'
                  ? { kind: 'reason', reason: 'lock' }
                  : state === 'syncing' || state === 'connecting'
                    ? { kind: 'path' }
                    : { kind: 'reason', reason: 'folder' }
              }
              state={state}
              destinations={activeDestinations}
              className={tallViewport ? 'aspect-[1.5] w-full' : 'aspect-[1.9] w-full'}
            />
          )}
          <View pointerEvents="none" style={styles.fadeContainer}>
            <Svg width="100%" height={76} viewBox="0 0 100 76" preserveAspectRatio="none" accessible={false}>
              <Defs>
                <LinearGradient id="heroFade" x1="0" y1="0" x2="0" y2="1">
                  <Stop offset="0" stopColor={c['surface-1']} stopOpacity="0" />
                  <Stop offset="0.55" stopColor={c['surface-1']} stopOpacity="0.65" />
                  <Stop offset="1" stopColor={c['surface-1']} stopOpacity="1" />
                </LinearGradient>
              </Defs>
              <Rect x={0} y={0} width={100} height={76} fill="url(#heroFade)" />
            </Svg>
          </View>
          <View className="absolute left-3 top-3 flex-row items-center gap-2 rounded-full border border-border-subtle bg-background/90 px-3 py-1.5">
            <View className={`h-[7px] w-[7px] rounded-full ${heroDotClass}`} />
            <Text className="font-inter-medium text-xs text-primary-text">
              {primary ? t('statusUi.chipSetup') : t(`statusUi.states.${state}`)}
            </Text>
          </View>
          {primary && heroPhotos.length > 0 && (
            <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
              <View className="flex-row items-center gap-2 rounded-full border border-border-subtle bg-surface-1/95 px-4 py-2">
                <Lock size={14} color={c['brand-text']} />
                <Text className="text-xs font-inter-semibold text-primary-text">{t('statusUi.setupWaitingPill')}</Text>
              </View>
            </View>
          )}
        </View>

        <View className={tallViewport ? 'gap-2.5 px-5 pb-5 pt-2' : 'gap-2 px-5 pb-4 pt-1'} accessibilityLiveRegion="polite">
          <Text accessibilityRole="header" className="text-[24px] font-inter-semibold leading-7 text-primary-text">
            {t(`statusUi.states.${state}`)}
          </Text>
          <Text className="font-sans text-sm leading-5 text-secondary-text">
            {pcFolderPending && state === 'waiting' && !showResume
              ? t('statusUi.lines.folderPending', { name: pcFolderPending.name || t('computer.unnamedPc') })
              : t(`statusUi.lines.${state}`)}
          </Text>

          {(() => {
            const notice = heroLoading
              ? null
              : heroPermission === 'denied'
                ? { title: 'statusUi.heroNoPermTitle', body: 'statusUi.heroNoPermBody', cta: 'statusUi.heroOpenSettings', action: () => { void Linking.openSettings(); } }
                : primary && heroPhotos.length === 0
                  ? { title: 'statusUi.heroNoPermTitle', body: 'statusUi.heroNoPermBody', cta: 'statusUi.heroAllow', action: () => navigate('sources') }
                  : !primary && sourceCount > 0 && heroPhotos.length === 0
                    ? { title: 'statusUi.heroNoPhotosTitle', body: 'statusUi.heroNoPhotosBody', cta: 'statusUi.heroAddFolder', action: () => navigate('sources') }
                    : null;
            if (!notice) return null;
            return (
              <View className="mt-2 flex-row items-center gap-3 rounded-2xl bg-surface-2 p-3.5">
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text className="text-sm font-inter-semibold text-primary-text">{t(notice.title)}</Text>
                  <Text className="font-sans text-xs text-secondary-text">{t(notice.body)}</Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t(notice.cta)}
                  onPress={notice.action}
                  className="min-h-9 shrink-0 justify-center rounded-full border border-border-strong bg-surface-1 px-3.5 py-1.5 active:opacity-80"
                >
                  <Text className="text-xs font-inter-semibold text-primary-text">{t(notice.cta)}</Text>
                </Pressable>
              </View>
            );
          })()}

          {progress && (
            <View className="mt-2 gap-2">
              <View
                accessible
                accessibilityRole="progressbar"
                accessibilityLabel={t('statusUi.progressLabel')}
                accessibilityValue={{ min: 0, max: 100, now: Math.round(progress.percent) }}
                className="flex-row gap-1"
              >
                {Array.from({ length: 12 }, (_, index) => (
                  <View
                    key={index}
                    className={`h-1.5 flex-1 rounded-full ${index < filledSegments ? 'bg-brand' : 'bg-surface-2'}`}
                  />
                ))}
              </View>
              <Text className="font-sans text-xs text-tertiary-text">
                {progress.targetLabel ? `${progress.targetLabel} · ` : ''}
                {t(`statusUi.progress.${progress.kind}`, {
                  completed: progress.kind === 'bytes' ? formatBytes(progress.completed, i18n.language) : progress.completed,
                  total: progress.kind === 'bytes' ? formatBytes(progress.total, i18n.language) : progress.total,
                })}
              </Text>
              {heroPermission === 'limited' && <LimitedPhotoNotice compact onManage={onManageLimited} />}
            </View>
          )}

          {!progress && heroPermission === 'limited' && !primary && sourceCount > 0 && (
            <View className="mt-1">
              <LimitedPhotoNotice compact onManage={onManageLimited} />
            </View>
          )}

          {!primary && action && (
            <Pressable
              className={`mt-2 min-h-12 w-full flex-row items-center justify-center gap-2 rounded-full border px-4 py-2.5 ${buttonBrand ? 'border-button-brand bg-button-brand' : 'border-border-strong bg-surface-2'} ${working ? 'opacity-50' : ''}`}
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityState={{ disabled: working }}
              disabled={working}
              onPress={button}
            >
              <Icon size={16} color={buttonBrand ? c['on-brand'] : c['text-primary']} />
              <Text className={`text-sm font-inter-semibold ${buttonBrand ? 'text-on-brand' : 'text-primary-text'}`}>{label}</Text>
            </Pressable>
          )}
        </View>
      </RichCard>

      {primary ? (
        <SetupHomeSection
          sourceCount={sourceCount}
          targetsCount={targets.length}
          label={label}
          working={working}
          onPrimary={button}
          navigate={navigate}
        />
      ) : (
        <ConfiguredHomeSection state={state} targets={targets} navigate={navigate} pcFolderPending={pcFolderPending} pcRevoked={pcRevoked} icloudPending={icloudPending} />
      )}
    </ScrollView>
  );
}
