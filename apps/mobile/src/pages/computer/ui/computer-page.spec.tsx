import { writeFileSync } from 'node:fs';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import { ComputerPage } from './computer-page';
import { PairingError, pairing } from '../../../shared/api/pairing';
import { i18n } from '../../../shared/i18n';

jest.mock('sonner-native', () => ({ toast: { error: jest.fn(), success: jest.fn() } }));
jest.mock('../../../shared/api/backup-destinations', () => ({
  backupDestinations: { pcEnabled: jest.fn().mockResolvedValue(true), setPcEnabled: jest.fn().mockResolvedValue(false) },
}));
jest.mock('../../../shared/api/pairing', () => ({
  ...jest.requireActual('../../../shared/api/pairing'),
  pairing: {
    status: jest.fn(),
    pcScopeStatus: jest.fn(),
    scan: jest.fn(),
    approve: jest.fn(),
    deny: jest.fn(),
    cancel: jest.fn(),
    resume: jest.fn(),
    removePairing: jest.fn(),
    resetLocalPairing: jest.fn(),
    close: jest.fn().mockResolvedValue(undefined),
  },
}));

const initialAppState = AppState.currentState;
const complete = {
  phase: 'complete' as const,
  recordId: 'AAAAAAAAAAAAAAAAAAAAAA',
  peerFingerprint: 'fixture-pc-fingerprint',
  peerName: 'Ayhan Mac mini',
};
const callbacks = { onBack: jest.fn(), onActivity: jest.fn() };

beforeEach(() => {
  AppState.currentState = 'active';
  jest.mocked(pairing.status).mockReset();
  jest.mocked(pairing.pcScopeStatus!).mockReset();
  jest.clearAllMocks();
  jest.mocked(pairing.pcScopeStatus!).mockResolvedValue({ state: 'approved', peerName: 'Ayhan Mac mini' });
  jest.spyOn(AppState, 'addEventListener').mockImplementation(() => ({ remove: jest.fn() }));
});
afterEach(() => { AppState.currentState = initialAppState; jest.restoreAllMocks(); });

it('shows PC name, calm folder-approval prompt, collapsible fingerprint, and no WebDAV button', async () => {
  jest.mocked(pairing.status).mockResolvedValue(complete);
  jest.mocked(pairing.pcScopeStatus!).mockResolvedValueOnce({ state: 'not_approved', peerName: 'Ayhan Mac mini' });
  const surface = await render(<ComputerPage {...callbacks} />);
  await waitFor(() => expect(surface.getByText('Ayhan Mac mini')).toBeTruthy());
  expect(surface.getByText(i18n.t('computer.scopePendingTitle'))).toBeTruthy();
  expect(surface.queryByText(i18n.t('computer.advanced'))).toBeNull();
  expect(surface.queryByText(complete.peerFingerprint)).toBeNull();

  await fireEvent.press(surface.getByText(i18n.t('computer.securityDetails')));
  expect(surface.getByText(complete.peerFingerprint)).toBeTruthy();

  await fireEvent.press(surface.getByText(i18n.t('transfer.title')));
  expect(callbacks.onActivity).toHaveBeenCalledTimes(1);
  await surface.unmount();
});

it('removes old trust after a failed refresh and stops on background', async () => {
  jest.mocked(pairing.status).mockResolvedValueOnce(complete).mockRejectedValueOnce({ code: 'native_unsupported' });
  jest.mocked(pairing.pcScopeStatus!).mockResolvedValue({ state: 'unreachable', peerName: 'Ayhan Mac mini' });
  const surface = await render(<ComputerPage {...callbacks} />);
  await waitFor(() => expect(surface.getByText('Ayhan Mac mini')).toBeTruthy());
  await fireEvent.press(surface.getByText(i18n.t('pairing.refresh')));
  await waitFor(() => expect(surface.getByText(i18n.t('pairing.errors.native_unsupported'))).toBeTruthy());
  expect(surface.queryByText('Ayhan Mac mini')).toBeNull();
  await surface.unmount();

  let changed!: (state: AppStateStatus) => void;
  const subscription = jest.spyOn(AppState, 'addEventListener').mockImplementation((_e, cb) => {
    changed = cb; return { remove: jest.fn() };
  });
  let resolve!: (value: typeof complete) => void;
  jest.mocked(pairing.status).mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  const bgSurface = await render(<ComputerPage {...callbacks} />);
  await act(async () => { AppState.currentState = 'background'; changed('background'); resolve(complete); });
  expect(bgSurface.queryByText('Ayhan Mac mini')).toBeNull();
  expect(bgSurface.getByText(i18n.t('computer.inactive'))).toBeTruthy();
  await bgSurface.unmount();
  subscription.mockRestore();
});

it('rejects incomplete evidence and renders across all three locales', async () => {
  jest.mocked(pairing.status).mockResolvedValueOnce({ phase: 'complete', repairRequired: false });
  const surface = await render(<ComputerPage {...callbacks} />);
  await waitFor(() => expect(surface.getByText(i18n.t('pairing.errors.outcome_unknown'))).toBeTruthy());
  expect(surface.queryByText(i18n.t('computer.paired'))).toBeNull();
  await surface.unmount();

  const original = i18n.language;
  try {
    for (const locale of ['tr', 'en', 'de']) {
      await i18n.changeLanguage(locale);
      jest.mocked(pairing.status).mockResolvedValue(complete);
      const view = await render(<ComputerPage {...callbacks} />);
      await waitFor(() => expect(view.getByText(i18n.t('computer.paired'))).toBeTruthy());
      if (process.env.KLODA_UI_EVIDENCE) writeFileSync(`${process.env.KLODA_UI_EVIDENCE}/computer-${locale}.json`, JSON.stringify(view.toJSON()));
      await view.unmount();
    }
  } finally { await i18n.changeLanguage(original); }
});

it('allows removing access and resetting local pairing when status fails with continuity_lost', async () => {
  jest.mocked(pairing.status).mockRejectedValue(new PairingError('continuity_lost'));
  jest.mocked(pairing.resetLocalPairing!).mockResolvedValue({ phase: 'idle' });
  const view = await render(<ComputerPage {...callbacks} />);
  const resetButton = await view.findByText(i18n.t('pairing.resetLocal.button'));
  await fireEvent.press(resetButton);
  expect(view.getByText(i18n.t('pairing.resetLocal.title'))).toBeTruthy();
  const confirmButtons = view.getAllByRole('button', { name: i18n.t('pairing.resetLocal.button') });
  await fireEvent.press(confirmButtons[confirmButtons.length - 1]!);
  await waitFor(() => expect(pairing.resetLocalPairing).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(view.getByText(i18n.t('computer.pairTitle'))).toBeTruthy());
  await view.unmount();
});

it('transitions from active pairing approval to Step 2 FolderScopeModal and falls back to the prominent banner on dismiss', async () => {
  const reserved = {
    phase: 'reserved' as const,
    operationId: 'op-1',
    peerFingerprint: 'fixture-pc-fingerprint',
    peerName: 'Ayhan Mac mini',
  };
  jest.mocked(pairing.status).mockResolvedValueOnce(reserved).mockResolvedValue(complete);
  jest.mocked(pairing.pcScopeStatus!).mockResolvedValue({ state: 'not_approved', peerName: 'Ayhan Mac mini' });

  jest.useFakeTimers();
  try {
    const surface = await render(<ComputerPage {...callbacks} />);
    await waitFor(() => expect(surface.getByText(i18n.t('pairing.stepProgress', { current: 1, total: 2 }))).toBeTruthy());

    await act(async () => {
      jest.advanceTimersByTime(1600);
      await Promise.resolve();
    });

    await waitFor(() => expect(surface.getByText(i18n.t('pairing.stepProgress', { current: 2, total: 2 }))).toBeTruthy());
    expect(surface.getByText(i18n.t('computer.pairedBadge', { name: 'Ayhan Mac mini' }))).toBeTruthy();
    expect(surface.getByText(i18n.t('computer.scopeListening'))).toBeTruthy();

    await fireEvent.press(surface.getByText(i18n.t('computer.scopeDismissForNow')));
    expect(surface.queryByText(i18n.t('pairing.stepProgress', { current: 2, total: 2 }))).toBeNull();
    expect(surface.getByText(i18n.t('computer.scopePendingBadge'))).toBeTruthy();
    expect(surface.getByText(i18n.t('computer.scopePendingTitle'))).toBeTruthy();
    await surface.unmount();
  } finally {
    jest.useRealTimers();
  }
});

it('shows one-tap clear-and-reconnect card when PC revoked pairing and returns to scan button screen', async () => {
  jest.mocked(pairing.status).mockResolvedValue(complete);
  jest.mocked(pairing.pcScopeStatus!).mockResolvedValue({ state: 'revoked', peerName: 'Ayhan Mac mini' });
  jest.mocked(pairing.removePairing).mockResolvedValue({ phase: 'idle' });

  const surface = await render(<ComputerPage {...callbacks} />);
  await waitFor(() => expect(surface.getByText(i18n.t('computer.scopeRevokedTitle', { name: 'Ayhan Mac mini' }))).toBeTruthy());
  expect(surface.getByText(i18n.t('computer.scopeRevoked'))).toBeTruthy();

  await fireEvent.press(surface.getByText(i18n.t('computer.clearRevokedAction')));
  await waitFor(() => expect(pairing.removePairing).toHaveBeenCalledWith(complete.recordId, true));
  await waitFor(() => expect(surface.getByText(i18n.t('pairing.startScan'))).toBeTruthy());
  await surface.unmount();
});
