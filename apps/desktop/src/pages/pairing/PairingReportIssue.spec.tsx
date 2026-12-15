import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

  it('opens a pre-filled path-free GitHub issue and copies diagnostic on pairing errors', async () => {
    const diagnosticLine = 'KLODA_STARTUP stage=Storage operation=Some(OpenDir) code=storage_failure win32=Some(32)';
    const openExternal = vi.fn().mockResolvedValue(undefined);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    const bridge: DesktopPairingBridge = {
      status: vi.fn().mockRejectedValue({ code: 'storage_failure' }),
      createInvitation: vi.fn().mockRejectedValue({ code: 'storage_failure' }),
      approve: vi.fn(), deny: vi.fn(), cancel: vi.fn(), resume: vi.fn(),
      approveBackup: vi.fn(), revokeBackup: vi.fn(), close: vi.fn().mockResolvedValue(undefined),
      diagnostic: vi.fn().mockResolvedValue({
        appVersion: '1.0.1', platform: 'win32', arch: 'x64',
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
    expect(await screen.findByRole('alert')).toHaveTextContent(i18n.t('pairing.errors.storage_failure'));

    fireEvent.click(screen.getByRole('button', { name: i18n.t('pairing.reportIssue') }));
    await waitFor(() => expect(openExternal).toHaveBeenCalledOnce());
    const url = openExternal.mock.calls[0]?.[0] as string;
    expect(url).toContain('https://github.com/ayhanblt/kloda/issues/new?');
    const decoded = decodeURIComponent(url);
    expect(decoded).toContain('[Desktop Pairing] storage_failure');
    expect(decoded).toContain('Kloda Desktop v1.0.1 (win32/x64)');
    expect(decoded).toContain(diagnosticLine);

    fireEvent.click(screen.getByRole('button', { name: i18n.t('pairing.copyDiagnostic') }));
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    const copied = writeText.mock.calls[0]?.[0] as string;
    expect(copied).toContain('Error code: storage_failure');
    expect(copied).toContain(diagnosticLine);
    expect(await screen.findByRole('button', { name: i18n.t('pairing.diagnosticCopied') })).toBeInTheDocument();
  });

  it('does not render report buttons when pairing status is healthy', async () => {
    const bridge: DesktopPairingBridge = {
      status: vi.fn().mockResolvedValue({ phase: 'idle' }),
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
    expect(await screen.findByRole('button', { name: i18n.t('pairing.createInvitation') })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: i18n.t('pairing.reportIssue') })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: i18n.t('pairing.copyDiagnostic') })).not.toBeInTheDocument();
  });

  it('places icon-only enlarge button on subtitle row and shows formatted m:ss countdown in quickpanel', async () => {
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

    fireEvent.click(enlargeBtn);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getAllByTestId('kloda-qr-logo')).toHaveLength(2);
  });
});
