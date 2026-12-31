import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowRight, ShieldCheck } from 'lucide-react-native';
import { Pressable } from 'react-native';
import type { NativeDirectorySource } from '../../../../modules/native/src/KlodaSyncRuntimeModule';
import type { BackupSetupModel } from '../../../features/backup-setup/model/use-backup-setup';
import { useMediaBuckets } from '../../../features/backup-setup/model/use-media-buckets';
import { BackupSinceCard } from '../../../features/backup-setup/ui/backup-since-card';
import { FilesExplorerModal } from '../../../features/backup-setup/ui/files-explorer-modal';
import { FilesShortcuts } from '../../../features/backup-setup/ui/files-shortcuts';
import { PhotoAlbumsModal } from '../../../features/backup-setup/ui/photo-albums-modal';
import { PhotoSourceOptions } from '../../../features/backup-setup/ui/photo-source-options';
import { SelectedSourcesCard } from '../../../features/backup-setup/ui/selected-sources-card';
import { useThemeColors } from '../../../shared/theme/theme-provider';
import { DeniedPhotoNotice } from '../../../shared/ui/denied-photo-notice';
import { HeroEmptyVisual } from '../../../shared/ui/hero-empty-visual';
import { LimitedPhotoNotice } from '../../../shared/ui/limited-photo-notice';
import { NoticeBox, PillSegmented, RichCard, StepsBar } from '../../../shared/ui/rich';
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
  const albumsPreloadedRef = useRef(false);

  useEffect(() => {
    if (albumsPreloadedRef.current || photoSources.length === 0 || !m.supportsAlbums) return;
    albumsPreloadedRef.current = true;
    void m.loadPhotoAlbums();
  }, [photoSources.length, m.supportsAlbums, m.loadPhotoAlbums]);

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
          className="min-h-[48px] w-full flex-row items-center justify-center gap-2 rounded-2xl border border-brand/40 bg-surface-2 px-5 py-3 active:opacity-85"
        >
          <Text className="text-sm font-inter-semibold text-brand-text">{t('ui.common.next')}</Text>
          <ArrowRight size={17} color={colors['brand-text']} />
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

      {m.photoPermission === 'denied' && tab === 'photos' && <DeniedPhotoNotice />}
      {m.photoPermission === 'limited' && tab === 'photos' && (
        <LimitedPhotoNotice onManage={m.supportsLimitedPhotoPicker ? () => m.sourceAction(m.manageLimitedPhotos) : undefined} />
      )}

      <SelectedSourcesCard
        photoSources={photoSources}
        directorySources={directorySources}
        photoAlbums={m.photoAlbums}
        coverUris={media.coverUris}
        folderSummaries={m.folderSummaries}
        exclusions={m.exclusions}
        sourceAccess={m.sourceAccess}
        supportsDirectoryExplorer={m.supportsDirectoryExplorer}
        onRemove={(source) => m.sourceAction(() => m.removeSource(source))}
        onBrowse={setExplorerSource}
      />

      {tab === 'photos' ? (
        <RichCard className="gap-3.5 p-4">
          {photoSources.length === 0 && (
            <HeroEmptyVisual visual={{ kind: 'reason', reason: 'camera' }} className="aspect-[2.2] w-full rounded-2xl" />
          )}
          <PhotoSourceOptions
            supportsPhotos={m.supportsPhotos}
            supportsAlbums={m.supportsAlbums}
            onSelectLibrary={() => m.sourceAction(m.selectPhotoLibrary)}
            onOpenAlbums={openAlbumsModal}
          />
          {photoSources.length === 0 && m.photoPermission === 'undetermined' && (
            <Text className="px-1 text-center font-sans text-xs leading-5 text-secondary-text">
              {t('ui.sources.permissionBody')}
            </Text>
          )}
        </RichCard>
      ) : (
        <RichCard className="gap-3 p-4">
          {directorySources.length === 0 && (
            <HeroEmptyVisual visual={{ kind: 'reason', reason: 'folder' }} className="aspect-[2.2] w-full rounded-2xl" />
          )}
          <FilesShortcuts onSelectPreset={(preset) => m.sourceAction(() => m.selectDirectory(preset))} />
        </RichCard>
      )}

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
