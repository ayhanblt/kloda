import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';

import { PairingPage } from './PairingPage';
import { i18n } from '../../shared/i18n';
import type { DesktopPairingBridge } from '../../shared/api/pairing';

describe('PairingPage issue reporting', () => {
  afterEach(() => {
    cleanup();
    window.kloda = undefined;
    toast.dismiss();
    vi.restoreAllMocks();
  });

  it('opens in-app CrashReportDialog on reportable module errors and attaches 10s toast action', async () => {
    const diagnosticLine = 'KLODA_STARTUP stage=Storage operation=Some(OpenDir) code=storage_failure win32=Some(32)';
    const openExternal = vi.fn().mockResolvedValue(undefined);
    const toastErrorSpy = vi.spyOn(toast, 'error');

    const bridge: DesktopPairingBridge = {
      status: vi.fn().mockRejectedValue({ code: 'storage_failure' }),
      createInvitation: vi.fn().mockRejectedValue({ code: 'storage_failure' }),
      approve: vi.fn(), deny: vi.fn(), cancel: vi.fn(), resume: vi.fn(),
      approveBackup: vi.fn(), revokeBackup: vi.fn(), close: vi.fn().mockResolvedValue(undefined),
      diagnostic: vi.fn().mockResolvedValue({
        appVersion: '1.0.2', platform: 'win32', arch: 'x64',
        errorCode: 'storage_failure', diagnostic: diagnosticLine,
      }),
    };
    window.kloda = {
      pairing: bridge,
      openExternal,
      getDraft: vi.fn(), pickSources: vi.fn(), saveSchedule: vi.fn(),
      getProgress: vi.fn().mockResolvedValue(null),
      saveStorage: vi.fn(), startSync: vi.fn(), testStorage: vi.fn(),
    };

    render(<PairingPage />);
    const troubleBtn = await screen.findByRole('button', { name: i18n.t('pairing.havingTrouble') });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    expect(toastErrorSpy).toHaveBeenCalledWith(
      i18n.t('pairing.errors.storage_failure'),
      expect.objectContaining({
        id: 'pairing-error-storage_failure',
        duration: 10000,
        action: expect.objectContaining({ label: i18n.t('pairing.reportIssue') }),
      }),
    );

    fireEvent.click(troubleBtn);
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(i18n.t('crashReport.title'));
    expect(dialog).toHaveTextContent('Kloda Desktop v1.0.2 (win32/x64)');
    expect(dialog).toHaveTextContent('Error code: storage_failure');
    expect(dialog).toHaveTextContent(diagnosticLine);
    expect(openExternal).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: i18n.t('crashReport.openGithub') }));
    await waitFor(() => expect(openExternal).toHaveBeenCalledOnce());
    expect(openExternal.mock.calls[0]?.[0]).toContain('https://github.com/ayhanblt/kloda/issues/new?');
  });

  it.each(['cancelled', 'invitation_expired', 'lan_unavailable'] as const)(
    'does not show report button or toast action for user/network state %s',
    async (errorCode) => {
      const toastErrorSpy = vi.spyOn(toast, 'error');
      const bridge: DesktopPairingBridge = {
        status: vi.fn().mockResolvedValue({ phase: 'idle' }),
        createInvitation: vi.fn().mockRejectedValue({ code: errorCode }),
        approve: vi.fn(), deny: vi.fn(), cancel: vi.fn(), resume: vi.fn(),
        approveBackup: vi.fn(), revokeBackup: vi.fn(), close: vi.fn().mockResolvedValue(undefined),
      };
      window.kloda = {
        pairing: bridge,
        getDraft: vi.fn(), pickSources: vi.fn(), saveSchedule: vi.fn(),
        getProgress: vi.fn().mockResolvedValue(null),
        saveStorage: vi.fn(), startSync: vi.fn(), testStorage: vi.fn(),
      };

      render(<PairingPage />);
      const createBtn = await screen.findByRole('button', { name: i18n.t('pairing.createInvitation') });
      fireEvent.click(createBtn);

      await waitFor(() => {
        expect(toastErrorSpy).toHaveBeenCalledWith(
          i18n.t(`pairing.errors.${errorCode}`),
          expect.objectContaining({ id: `pairing-error-${errorCode}` }),
        );
      });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: i18n.t('pairing.havingTrouble') })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: i18n.t('pairing.reportIssue') })).not.toBeInTheDocument();
    },
  );

  it('places icon-only enlarge button on subtitle row, countdown and secretWarning in quickpanel', async () => {
    const bridge: DesktopPairingBridge = {
      status: vi.fn().mockResolvedValue({
        phase: 'open',
        operationId: 'op-qr-1',
        qr: 'kloda-pair:test-payload-123456',
        remainingMs: 109000,
      }),
      createInvitation: vi.fn(), approve: vi.fn(), deny: vi.fn(), cancel: vi.fn(),
      resume: vi.fn(), approveBackup: vi.fn(), revokeBackup: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    };
    window.kloda = {
      pairing: bridge,
      getDraft: vi.fn(), pickSources: vi.fn(), saveSchedule: vi.fn(),
      getProgress: vi.fn().mockResolvedValue(null),
      saveStorage: vi.fn(), startSync: vi.fn(), testStorage: vi.fn(),
    };

    render(<PairingPage />);
    const enlargeBtn = await screen.findByRole('button', { name: i18n.t('pairing.qrEnlarge') });
    expect(enlargeBtn).toHaveAttribute('title', i18n.t('pairing.qrEnlarge'));
    expect(enlargeBtn.textContent).toBe('');
    expect(screen.getByText('1:49')).toBeInTheDocument();
    const quickpanel = screen.getByRole('complementary');
    expect(within(quickpanel).getByText(i18n.t('pairing.secretWarning'))).toBeInTheDocument();

    fireEvent.click(enlargeBtn);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getAllByTestId('kloda-qr-logo')).toHaveLength(2);
  });
});
