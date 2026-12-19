import { nativeRuntime } from '../../../app/native-runtime.fixture';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { Platform } from 'react-native';
import { i18n } from '../../../shared/i18n';
import de from '../../../shared/i18n/locales/de.json';
import en from '../../../shared/i18n/locales/en.json';
import tr from '../../../shared/i18n/locales/tr.json';
import { useBackupSetup } from '../../../features/backup-setup/model/use-backup-setup';
import { SourcePage } from './source-page';

function Harness() {
  const model = useBackupSetup();
  return <SourcePage model={model} onBack={jest.fn()} onNext={jest.fn()} />;
}

function renderSourcePage() {
  return render(<Harness />);
}

describe('SourcePage v1.0.2', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    jest.replaceProperty(Platform, 'OS', 'android');
    await i18n.changeLanguage('tr');
    nativeRuntime.loadDirectorySources.mockResolvedValue([]);
    nativeRuntime.loadPhotoSources.mockResolvedValue([]);
    nativeRuntime.loadPhotoAlbums.mockResolvedValue([]);
    nativeRuntime.listMediaBuckets.mockResolvedValue([]);
    nativeRuntime.validateDirectorySources.mockResolvedValue([]);
    nativeRuntime.getDirectorySummary.mockResolvedValue({ itemCount: 0, totalBytes: 0, truncated: false });
    nativeRuntime.getDirectoryExclusions.mockResolvedValue([]);
    nativeRuntime.listDirectory.mockResolvedValue([]);
    nativeRuntime.albumCoverPreview.mockResolvedValue(null);
    nativeRuntime.albumPreviewPage.mockResolvedValue({ items: [], hasMore: false });
    nativeRuntime.albumPreviewThumb.mockResolvedValue(null);
  });

  it('maintains TR/EN/DE key parity for ui.sources', () => {
    const enKeys = Object.keys(en.ui.sources).sort();
    const trKeys = Object.keys(tr.ui.sources).sort();
    const deKeys = Object.keys(de.ui.sources).sort();
    expect(trKeys).toEqual(enKeys);
    expect(deKeys).toEqual(enKeys);
  });

  it('renders Android folder shortcuts and forwards preset to pickDirectory', async () => {
    nativeRuntime.pickDirectory.mockResolvedValueOnce({
      id: 'dir-wa',
      kind: 'directory',
      displayName: 'WhatsApp Media',
      reference: 'content://wa',
    });
    const { getByRole } = await renderSourcePage();
    await fireEvent.press(getByRole('radio', { name: i18n.t('ui.sources.files') }));
    await fireEvent.press(getByRole('button', { name: i18n.t('ui.sources.shortcutWhatsapp') }));
    await waitFor(() => {
      expect(nativeRuntime.pickDirectory).toHaveBeenCalledWith('source', 'whatsapp');
    });
  });

  it('shows folder summary, excluded badge, and toggles exclusion in FilesExplorerModal', async () => {
    nativeRuntime.loadDirectorySources.mockResolvedValueOnce([
      { id: 'dir-1', kind: 'directory', displayName: 'Documents' },
    ]);
    nativeRuntime.getDirectorySummary.mockResolvedValueOnce({
      itemCount: 42,
      totalBytes: 1024 * 1024 * 5,
      truncated: false,
    });
    nativeRuntime.getDirectoryExclusions.mockResolvedValueOnce(['old']);
    nativeRuntime.listDirectory.mockResolvedValue([
      { name: 'Invoices', relativePath: 'Invoices', isDirectory: true, sizeBytes: 0, lastModified: 1700000000, mimeType: '' },
      { name: 'notes.txt', relativePath: 'notes.txt', isDirectory: false, sizeBytes: 2048, lastModified: 1700000100, mimeType: 'text/plain' },
    ]);

    const { getByText, getByRole, getByPlaceholderText } = await renderSourcePage();
    await fireEvent.press(getByRole('radio', { name: i18n.t('ui.sources.files') }));

    await waitFor(() => {
      expect(getByText(/42/)).toBeTruthy();
      expect(getByText(i18n.t('ui.sources.excludedBadge', { count: 1 }))).toBeTruthy();
      expect(nativeRuntime.getDirectorySummary).toHaveBeenCalledWith('dir-1', '');
    });

    await fireEvent.press(getByRole('button', { name: i18n.t('ui.sources.browseContents') }));
    await waitFor(() => expect(getByText('notes.txt')).toBeTruthy());

    await fireEvent.changeText(getByPlaceholderText(i18n.t('ui.sources.explorerSearch')), 'notes');
    expect(getByText('notes.txt')).toBeTruthy();

    await fireEvent.press(getByRole('button', { name: i18n.t('ui.sources.explorerExclude', { name: 'notes.txt' }) }));
    await waitFor(() => {
      expect(nativeRuntime.setDirectoryExclusions).toHaveBeenCalledWith('dir-1', ['old', 'notes.txt']);
    });

    await fireEvent.press(getByRole('button', { name: i18n.t('ui.sources.explorerViewGrid') }));
    await fireEvent.press(getByRole('button', { name: i18n.t('ui.sources.explorerClose') }));
  });

  it('loads media buckets inside PhotoAlbumsModal, supports search and empty state, and opens preview inside the same modal', async () => {
    nativeRuntime.listMediaBuckets.mockResolvedValueOnce([]);
    const empty = await renderSourcePage();
    await fireEvent.press(empty.getByRole('button', { name: new RegExp(i18n.t('onboarding.choosePhotoAlbum'), 'i') }));
    await waitFor(() => {
      expect(empty.getByText(i18n.t('ui.sources.albumEmpty'))).toBeTruthy();
    });
    await empty.unmount();

    nativeRuntime.listMediaBuckets.mockResolvedValueOnce([
      { id: 'bucket-cam', displayName: 'Camera', itemCount: 18, coverAssetId: 'asset-1' },
      { id: 'bucket-fav', displayName: 'Favorites', itemCount: 5, coverAssetId: 'asset-2' },
    ]);
    nativeRuntime.albumCoverPreview.mockResolvedValue('file:///tmp/cover.jpg');
    nativeRuntime.albumPreviewPage.mockResolvedValueOnce({
      items: [{ id: 'a1', name: 'IMG_001.jpg', width: 100, height: 100, video: false }],
      hasMore: false,
    });
    nativeRuntime.albumPreviewThumb.mockResolvedValueOnce('file:///tmp/thumb.jpg');

    const { getByRole, getByText, getByPlaceholderText, queryByRole } = await renderSourcePage();
    await fireEvent.press(getByRole('button', { name: new RegExp(i18n.t('onboarding.choosePhotoAlbum'), 'i') }));

    await waitFor(() => {
      expect(getByRole('button', { name: /^Camera$/i })).toBeTruthy();
      expect(getByText(i18n.t('ui.sources.albumItems', { count: 18 }))).toBeTruthy();
    });

    await fireEvent.changeText(getByPlaceholderText(i18n.t('ui.sources.albumSearchPlaceholder')), 'Cam');
    expect(getByRole('button', { name: /^Camera$/i })).toBeTruthy();
    expect(queryByRole('button', { name: /^Favorites$/i })).toBeNull();

    await fireEvent.press(getByRole('button', { name: i18n.t('ui.sources.previewAlbum', { name: 'Camera' }) }));
    await waitFor(() => {
      expect(nativeRuntime.albumCoverPreview).toHaveBeenCalledWith('bucket-cam');
      expect(nativeRuntime.albumPreviewPage).toHaveBeenCalledWith('bucket-cam', 0);
      expect(getByRole('button', { name: i18n.t('ui.sources.albumPreviewBack') })).toBeTruthy();
    });
  });
});
