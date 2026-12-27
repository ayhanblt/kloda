import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowRight, FolderOpen, Images, Lock, ShieldCheck, Trash2 } from 'lucide-react-native';
import { Pressable, View } from 'react-native';
import type { NativeDirectorySource } from '../../../../modules/native/src/KlodaSyncRuntimeModule';
import type { BackupSetupModel } from '../../../features/backup-setup/model/use-backup-setup';
import { useMediaBuckets } from '../../../features/backup-setup/model/use-media-buckets';
import { BackupSinceCard } from '../../../features/backup-setup/ui/backup-since-card';
import { DirectorySourceList } from '../../../features/backup-setup/ui/directory-source-list';
import { FilesExplorerModal } from '../../../features/backup-setup/ui/files-explorer-modal';
import { FilesShortcuts } from '../../../features/backup-setup/ui/files-shortcuts';
import { PhotoAlbumsModal } from '../../../features/backup-setup/ui/photo-albums-modal';
import { PairingButton } from '../../../features/pairing/ui/pairing-button';
import { useThemeColors } from '../../../shared/theme/theme-provider';
import { DeniedPhotoNotice } from '../../../shared/ui/denied-photo-notice';
import { HeroEmptyVisual } from '../../../shared/ui/hero-empty-visual';
import { LimitedPhotoNotice } from '../../../shared/ui/limited-photo-notice';
import { IconTile, NoticeBox, PillSegmented, RichCard, StepsBar } from '../../../shared/ui/rich';
import { Text } from '../../../shared/ui/text';
import { MobileSurface } from '../../../widgets/mobile-surface/ui';

export function SourcePage({ model: m, onBack, onNext }: { model: BackupSetupModel; onBack: () => void; onNext: () => void }) {
  const colors = useThemeColors();
  const { t } = useTranslation();
  const [tab, setTab] = useState<'photos' | 'files'>('photos');
  const [albumsModalOpen, setAlbumsModalOpen] = useState(false);
  const [explorerSource, setExplorerSource] = useState<NativeDirectorySource | null>(null);
  const photoSources = m.sources.filter((source) => source.kind === 'photos');
  const directorySources = m.sources.filter((source): source is NativeDirectorySource => source.kind === 'directory');
  const selectedPhotoNames = useMemo(() => new Set(m.sources.map((s) => s.displayName)), [m.sources]);
  const media = useMediaBuckets(m.photoAlbums);

  const openAlbumsModal = () => {
    setAlbumsModalOpen(true);
    m.sourceAction(m.loadPhotoAlbums);
  };

  const toggleAlbumSelection = (album: (typeof m.photoAlbums)[number]) => {
    const existing = photoSources.find((source) => source.displayName === album.displayName);
    if (existing) {
      m.sourceAction(() => m.removeSource(existing));
    } else {
      m.sourceAction(() => m.selectPhotoAlbum(album));
    }
  };

  return (
    <MobileSurface
      headerTop={<StepsBar current={1} />}
      title={t('ui.sources.title')}
      description={t('ui.sources.subtitle')}
      onBack={onBack}
      footer={
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('ui.common.next')}
          onPress={onNext}
          className="min-h-[64px] w-full flex-row items-center gap-3 rounded-2xl bg-button-brand px-5 py-3 active:opacity-85"
        >
          <View className="min-w-0 flex-1 gap-0.5">
            <Text className="text-base font-inter-semibold text-on-brand">{t('ui.common.next')}</Text>
            <Text className="font-sans text-xs text-on-brand opacity-80">
              {t('ui.sources.selectedCount', { count: m.sources.length })}
            </Text>
          </View>
          <View className="h-9 w-9 items-center justify-center rounded-full bg-on-action/15">
            <ArrowRight size={18} color={colors['on-brand']} />
          </View>
        </Pressable>
      }
    >
      <PillSegmented
        accessibilityLabel={t('ui.sources.title')}
        value={tab}
        onChange={setTab}
        options={[
          { id: 'photos', label: t('ui.sources.photos') },
          { id: 'files', label: t('ui.sources.files') },
        ]}
      />

      {tab === 'photos' ? (
        <View className="gap-3">
          {m.photoPermission === 'denied' && <DeniedPhotoNotice />}
          {photoSources.length === 0 ? (
            <RichCard className="gap-4 p-4">
              <HeroEmptyVisual visual={{ kind: 'reason', reason: 'lock' }} className="aspect-[2] w-full rounded-2xl" />
              <View className="items-center gap-1 px-2">
                <Text className="text-center text-base font-inter-semibold text-primary-text">
                  {t('ui.sources.permissionTitle')}
                </Text>
                <Text className="max-w-[300px] text-center font-sans text-sm leading-5 text-secondary-text">
                  {t('ui.sources.permissionBody')}
                </Text>
              </View>
              <View className="gap-2.5">
                {m.supportsPhotos && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('onboarding.choosePhotoLibrary')}
                    onPress={() => m.sourceAction(m.selectPhotoLibrary)}
                    className="min-h-[64px] w-full flex-row items-center gap-3 rounded-2xl bg-action px-4 py-3 active:opacity-85"
                  >
                    <View className="h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-on-action/15">
                      <Images size={20} color={colors['on-action']} />
                    </View>
                    <Text className="min-w-0 flex-1 text-sm font-inter-semibold text-on-action">
                      {t('onboarding.choosePhotoLibrary')}
                    </Text>
                    <ArrowRight size={18} color={colors['on-action']} />
                  </Pressable>
                )}
                {m.supportsAlbums && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('onboarding.choosePhotoAlbum')}
                    onPress={openAlbumsModal}
                    className="min-h-[64px] w-full flex-row items-center gap-3 rounded-2xl border border-border-subtle bg-surface-2 px-4 py-3 active:opacity-80"
                  >
                    <View className="h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-surface-1">
                      <Lock size={19} color={colors['text-secondary']} />
                    </View>
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Text className="text-sm font-inter-medium text-primary-text">
                        {t('onboarding.choosePhotoAlbum')}
                      </Text>
                      <Text className="font-sans text-xs text-secondary-text">
                        {t('ui.sources.loadAlbumsHint')}
                      </Text>
                    </View>
                  </Pressable>
                )}
              </View>
            </RichCard>
          ) : (
            <View className="gap-2.5">
              <NoticeBox tone="ok" icon={<ShieldCheck size={18} color={colors['brand-text']} />}>
                <Text className="font-sans text-sm leading-5 text-primary-text">{t('onboarding.sourcesSelected')}</Text>
              </NoticeBox>
              {m.photoPermission === 'limited' && (
                <LimitedPhotoNotice onManage={m.supportsLimitedPhotoPicker ? () => m.sourceAction(m.manageLimitedPhotos) : undefined} />
              )}
              {photoSources.map((source) => (
                <RichCard key={source.id} className="p-3.5">
                  <View className="flex-row items-center gap-3">
                    <IconTile tone="brand">
                      <Images size={20} color={colors['brand-text']} />
                    </IconTile>
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Text className="text-base font-inter-semibold text-primary-text">{source.displayName}</Text>
                      <Text className="font-sans text-xs text-secondary-text">{t('onboarding.folderSelected')}</Text>
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('onboarding.removeSource', { name: source.displayName })}
                      onPress={() => m.sourceAction(() => m.removeSource(source))}
                      className="h-10 w-10 items-center justify-center rounded-full bg-surface-2 active:opacity-75"
                    >
                      <Trash2 size={18} color={colors['danger-text']} />
                    </Pressable>
                  </View>
                </RichCard>
              ))}
              <View className="gap-2.5">
                {m.supportsPhotos && (
                  <PairingButton
                    variant="secondary"
                    icon={<Images size={18} color={colors['text-primary']} />}
                    onPress={() => m.sourceAction(m.selectPhotoLibrary)}
                    label={t('onboarding.choosePhotoLibrary')}
                  />
                )}
                {m.supportsAlbums && (
                  <PairingButton
                    variant="secondary"
                    icon={<FolderOpen size={18} color={colors['text-primary']} />}
                    onPress={openAlbumsModal}
                    label={t('onboarding.choosePhotoAlbum')}
                  />
                )}
              </View>
            </View>
          )}

          {/* Albüm listesi ayrı tam ekran PhotoAlbumsModal içinde gösterilir */}
        </View>
      ) : (
        <View className="gap-3">
          <RichCard className="gap-3 p-4">
            {directorySources.length === 0 && (
              <HeroEmptyVisual visual={{ kind: 'reason', reason: 'folder' }} className="aspect-[2.2] w-full rounded-2xl" />
            )}
            <FilesShortcuts onSelectPreset={(preset) => m.sourceAction(() => m.selectDirectory(preset))} />
          </RichCard>
        </View>
      )}

      <DirectorySourceList
        sources={directorySources}
        showSectionLabel={tab === 'photos'}
        folderSummaries={m.folderSummaries}
        exclusions={m.exclusions}
        sourceAccess={m.sourceAccess}
        supportsDirectoryExplorer={m.supportsDirectoryExplorer}
        onRemove={(source) => m.sourceAction(() => m.removeSource(source))}
        onBrowse={setExplorerSource}
      />

      <BackupSinceCard backupSince={m.backupSince} onChange={m.updateBackupSince} />

      {m.message ? (
        <NoticeBox tone="danger">
          <Text accessibilityRole="alert" className="font-sans text-sm text-danger-text">{m.message}</Text>
        </NoticeBox>
      ) : null}

      <NoticeBox icon={<ShieldCheck size={18} color={colors['brand-text']} />}>
        <Text className="font-sans text-xs leading-5 text-secondary-text">{t('ui.sources.privacyNote')}</Text>
      </NoticeBox>

      <FilesExplorerModal
        visible={explorerSource !== null}
        sourceId={explorerSource?.id ?? null}
        sourceName={explorerSource?.displayName ?? ''}
        exclusions={explorerSource ? (m.exclusions[explorerSource.id] ?? []) : []}
        onToggleExclusion={m.toggleExclusion}
        onClose={() => setExplorerSource(null)}
      />

      <PhotoAlbumsModal
        visible={albumsModalOpen}
        loading={m.albumsLoading}
        albums={m.photoAlbums}
        selectedNames={selectedPhotoNames}
        coverUris={media.coverUris}
        canPreview={media.canPreview}
        previewAlbum={media.previewAlbum}
        previewItems={media.previewItems}
        previewHasMore={media.previewHasMore}
        previewLoading={media.previewLoading}
        previewThumbs={media.previewThumbs}
        onRequestThumb={media.requestThumb}
        onLoadMorePreview={media.loadMorePreview}
        onPreviewAlbum={media.openPreview}
        onClosePreview={media.closePreview}
        onToggleAlbum={toggleAlbumSelection}
        photoPermission={m.photoPermission}
        onManageLimitedPhotos={m.supportsLimitedPhotoPicker ? () => m.sourceAction(m.manageLimitedPhotos) : undefined}
        onClose={() => {
          media.closePreview();
          setAlbumsModalOpen(false);
        }}
      />
    </MobileSurface>
  );
}
