import { Alert, Platform } from 'react-native';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { ActivityPage } from './activity-page';
import { fileTransfer, type FileJob, type FileQueue } from '../../../shared/api/file-transfer';
import { i18n } from '../../../shared/i18n';

jest.mock('../../../shared/api/backup-destinations', () => ({
  backupDestinations: {
    status: jest.fn().mockResolvedValue({ configured: false, enabled: false, running: false }),
    pcSelected: jest.fn().mockResolvedValue(true),
    pcEnabled: jest.fn().mockResolvedValue(true),
    run: jest.fn(),
  },
}));
jest.mock('../../../shared/api/file-transfer', () => ({
  photoManifestPrefix: 'kloda-photo-v1-',
  fileTransfer: {
    requestNotifications: jest.fn().mockResolvedValue(true),
    status: jest.fn(),
    run: jest.fn(),
    rebackup: jest.fn(),
    skipBlocked: jest.fn(),
    retryBlocked: jest.fn(),
    pause: jest.fn(),
    resumeAutomatic: jest.fn(),
    list: jest.fn(),
    restore: jest.fn(),
    cancelRestore: jest.fn().mockResolvedValue(true),
    photoStatus: jest.fn().mockResolvedValue({ state: 'idle', total: '0', completed: '0', review: '0' }),
    restorePhotos: jest.fn(),
  },
}));
jest.mock('../../../shared/api/pairing', () => ({
  pairing: {
    status: jest.fn().mockResolvedValue({
      phase: 'complete',
      recordId: 'AAAAAAAAAAAAAAAAAAAAAA',
      peerFingerprint: 'isolated-public-fixture',
    }),
  },
}));

const blockedJob: FileJob = {
  id: 'BBBBBBBBBBBBBBBBBBBBBB',
  sourceId: 'source-1',
  recordId: 'AAAAAAAAAAAAAAAAAAAAAA',
  name: 'blocked.jpg',
  state: 'blocked',
  acknowledgedBytes: '0',
  totalBytes: '1024',
  errorCode: 'source_changed',
};
const blockedQueue: FileQueue = {
  running: false,
  jobs: [blockedJob],
  totalJobs: '1',
  hasMore: false,
};

afterEach(() => { jest.restoreAllMocks(); });

it('shows Retry and Skip on Android blocked jobs, calls retry directly, and confirms skip', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  jest.mocked(fileTransfer.status).mockResolvedValue(blockedQueue);
  jest.mocked(fileTransfer.retryBlocked).mockResolvedValue(blockedQueue);
  jest.mocked(fileTransfer.skipBlocked).mockResolvedValue({
    ...blockedQueue,
    jobs: [{ ...blockedJob, state: 'skipped' }],
  });
  const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);

  const surface = await render(<ActivityPage onBack={() => undefined} />);
  await waitFor(() => expect(surface.getByText('blocked.jpg')).toBeTruthy());
  expect(surface.getByText(i18n.t('transfer.blockedBanner', { count: 1 }))).toBeTruthy();

  await fireEvent.press(surface.getByRole('button', { name: i18n.t('transfer.retryBlocked') }));
  await waitFor(() => expect(fileTransfer.retryBlocked).toHaveBeenCalledWith('AAAAAAAAAAAAAAAAAAAAAA', blockedJob.id));

  await fireEvent.press(surface.getByRole('button', { name: i18n.t('transfer.skipBlocked') }));
  expect(alertSpy).toHaveBeenCalledWith(
    i18n.t('transfer.skipBlockedConfirmTitle'),
    i18n.t('transfer.skipBlockedConfirmBody'),
    expect.any(Array),
    { cancelable: true },
  );
  const buttons = alertSpy.mock.calls[0]?.[2];
  const confirmButton = buttons?.find((b) => b.text === i18n.t('transfer.skipBlocked'));
  confirmButton?.onPress?.();
  await waitFor(() => expect(fileTransfer.skipBlocked).toHaveBeenCalledWith(blockedJob.id));

  await surface.unmount();
});

it('hides Android blocked Retry and Skip actions on iOS', async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  jest.mocked(fileTransfer.status).mockResolvedValue(blockedQueue);

  const surface = await render(<ActivityPage onBack={() => undefined} />);
  await waitFor(() => expect(surface.getByText('blocked.jpg')).toBeTruthy());
  expect(surface.queryByRole('button', { name: i18n.t('transfer.retryBlocked') })).toBeNull();
  expect(surface.queryByRole('button', { name: i18n.t('transfer.skipBlocked') })).toBeNull();

  await surface.unmount();
});
