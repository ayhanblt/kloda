import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { ReceiverHome } from './ReceiverHome';
import { i18n } from '../../shared/i18n';
import type { BackgroundStatus, IncomingActivityPage } from '../../shared/api/desktop';

function setupMock(activeTransfers: number, activity: IncomingActivityPage) {
  const status: BackgroundStatus = {
    receiver: { available: true, activeTransfers },
    backup: { active: false, failed: false },
    autostart: { enabled: false, supported: true },
    autostartChoice: false,
    canHide: true,
    environmentLimited: false,
    shutdownError: false,
  };
  window.kloda = {
    background: {
      status: vi.fn().mockResolvedValue(status),
      activity: vi.fn().mockResolvedValue(activity),
      setAutostart: vi.fn(),
      quit: vi.fn(),
    },
    devices: { list: vi.fn().mockResolvedValue({ items: [] }), approveBackup: vi.fn(), revokeBackup: vi.fn() },
    pairing: {
      status: vi.fn(), createInvitation: vi.fn(), approve: vi.fn(), deny: vi.fn(), cancel: vi.fn(),
      resume: vi.fn(), approveBackup: vi.fn(), revokeBackup: vi.fn(), close: vi.fn(),
    },
    getDraft: vi.fn(), getProgress: vi.fn(), pickSources: vi.fn(), saveSchedule: vi.fn(),
    saveStorage: vi.fn(), startSync: vi.fn(), testStorage: vi.fn(),
  };
}

afterEach(() => { cleanup(); window.kloda = undefined; });

it('treats stale 100% receiving rows as completed when no live receiver transfer exists', async () => {
  setupMock(0, {
    receiverAvailable: true,
    items: [
      { id: 'stale-1', deviceFingerprint: 'peer-A', name: 'Ayhan_Bulut.pdf', receivedBytes: '632977', totalBytes: '632977', state: 'receiving' },
      { id: 'done-1', deviceFingerprint: 'peer-A', name: 'photo.jpg', receivedBytes: '100', totalBytes: '100', state: 'completed' },
    ],
  });
  render(<ReceiverHome liveTransfers={0} onNavigate={vi.fn()} />);
  expect(await screen.findByText(i18n.t('ui.homeTransfersDone', { count: 1 }))).toBeInTheDocument();
  expect(screen.getByText(i18n.t('ui.filterCompleted'))).toBeInTheDocument();
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  expect(screen.queryByText(i18n.t('ui.homeTransfersActive', { count: 1, name: 'Ayhan_Bulut.pdf' }))).not.toBeInTheDocument();
});

it('shows active transfer progress when a live receiver connection exists', async () => {
  setupMock(1, {
    receiverAvailable: true,
    items: [
      { id: 'live-1', deviceFingerprint: 'peer-A', name: 'photo.jpg', receivedBytes: '50', totalBytes: '100', state: 'receiving' },
    ],
  });
  render(<ReceiverHome liveTransfers={1} onNavigate={vi.fn()} />);
  expect(await screen.findByText(i18n.t('ui.homeTransfersActive', { count: 1, name: 'photo.jpg' }))).toBeInTheDocument();
  expect(screen.getByText(i18n.t('ui.filterActive'))).toBeInTheDocument();
  expect(screen.getByRole('progressbar')).toHaveAttribute('value', '50');
});
