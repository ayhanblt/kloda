import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';

import { App } from './App';
import { i18n } from '../shared/i18n';

describe('App', () => {
  beforeEach(() => { window.history.replaceState(null, '', '#/backup'); });
  afterEach(() => { cleanup(); vi.useRealTimers(); window.kloda = undefined; window.location.hash = ''; toast.dismiss(); });

  it('blocks storage setup until a source is selected', async () => {
    window.kloda = {
      getDraft: vi.fn().mockResolvedValue({ intervalHours: 12, localTime: '12:00', sources: [], storage: null, storageTested: false }),
      getProgress: vi.fn().mockResolvedValue(null),
      pickSources: vi.fn().mockResolvedValue([{ displayName: 'DCIM', id: 'source-1' }]),
      saveSchedule: vi.fn(), saveStorage: vi.fn(), startSync: vi.fn(), testStorage: vi.fn(),
    };
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: i18n.t('onboarding.continue') }));
    expect(await screen.findByText(i18n.t('onboarding.sourceRequired'))).toHaveAttribute('role', 'alert');
    fireEvent.click(screen.getByRole('button', { name: i18n.t('onboarding.chooseFolders') }));
    expect(await screen.findByText('DCIM')).toBeInTheDocument();
  });

  it('preserves the WebDAV form while navigating to the actual pairing route and back', async () => {
    window.kloda = {
      getProgress: vi.fn().mockResolvedValue(null),
      getDraft: vi.fn().mockResolvedValue({
        intervalHours: 12, localTime: '12:00', sources: [{ displayName: 'Documents', id: 'source-1' }],
        storage: null, storageTested: false,
      }),
      pickSources: vi.fn(), saveSchedule: vi.fn().mockResolvedValue(undefined),
      saveStorage: vi.fn(), startSync: vi.fn(), testStorage: vi.fn(),
    };
    render(<App />);
    await screen.findByText('Documents');
    fireEvent.click(screen.getByRole('button', { name: i18n.t('onboarding.continue') }));
    const endpoint = await screen.findByRole('textbox', { name: i18n.t('onboarding.endpoint') });
    fireEvent.change(endpoint, { target: { value: 'https://personal.example/webdav' } });
    fireEvent.click(screen.getByRole('button', { name: i18n.t('pairing.pairingNavigation') }));
    expect(window.location.hash).toBe('#/pairing');
    await waitFor(() => expect(screen.getAllByText(i18n.t('pairing.errors.native_unsupported')).length).toBeGreaterThan(0));
    expect(screen.queryByRole('textbox', { name: i18n.t('onboarding.endpoint') })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: i18n.t('receiver.advancedNavigation') }));
    expect(window.location.hash).toBe('#/backup');
    expect(screen.getByRole('textbox', { name: i18n.t('onboarding.endpoint') })).toHaveValue('https://personal.example/webdav');
  });

  it('requires a fresh connection test after editing the destination and ignores an older pending test', async () => {
    let finishTest!: () => void;
    const pendingTest = new Promise<void>((resolve) => { finishTest = resolve; });
    window.kloda = {
      getDraft: vi.fn().mockResolvedValue({
        intervalHours: 24, localTime: '23:59', sources: [{ displayName: 'Documents', id: 'source-1' }],
        storage: { endpoint: 'https://fixture.example', targetPath: 'fixture', username: 'fixture' }, storageTested: true,
      }),
      getProgress: vi.fn().mockResolvedValue(null), pickSources: vi.fn(),
      saveSchedule: vi.fn().mockResolvedValue(undefined), saveStorage: vi.fn().mockResolvedValue(undefined),
      testStorage: vi.fn().mockReturnValueOnce(pendingTest).mockResolvedValue({ ok: true }), startSync: vi.fn(),
    };
    render(<App />);
    await screen.findByText('Documents');
    fireEvent.click(screen.getByRole('button', { name: i18n.t('onboarding.continue') }));
    const endpoint = await screen.findByRole('textbox', { name: i18n.t('onboarding.endpoint') });
    const start = screen.getByRole('button', { name: i18n.t('onboarding.startBackup') });
    expect(start).toBeEnabled();
    fireEvent.change(endpoint, { target: { value: 'https://changed.example' } });
    expect(start).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: i18n.t('onboarding.testConnection') }));
    await waitFor(() => expect(window.kloda?.testStorage).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByLabelText(i18n.t('onboarding.password')), { target: { value: 'public-fixture-password' } });
    await act(async () => { finishTest(); await pendingTest; });
    expect(start).toBeDisabled();
    expect(screen.queryByText(i18n.t('onboarding.verified'))).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: i18n.t('onboarding.testConnection') }));
    await waitFor(() => expect(start).toBeEnabled());
  });

  it('does not let a late running snapshot replace a finished manual run', async () => {
    const completed = { id: 'run-1', status: 'completed' as const, bytesTransferred: 20, bytesTotal: 20, completedFiles: 2, totalFiles: 2 };
    const running = { ...completed, status: 'running' as const, bytesTransferred: 10, completedFiles: 1 };
    let resolveSnapshot!: (value: typeof running) => void;
    let resolveSync!: (value: typeof completed) => void;
    const lateSnapshot = new Promise<typeof running>((resolve) => { resolveSnapshot = resolve; });
    const sync = new Promise<typeof completed>((resolve) => { resolveSync = resolve; });
    window.kloda = {
      getDraft: vi.fn().mockResolvedValue({
        intervalHours: 24, localTime: '23:59', sources: [{ displayName: 'Documents', id: 'source-1' }],
        storage: { endpoint: 'https://fixture.example', targetPath: 'fixture', username: 'fixture' }, storageTested: true,
      }),
      getProgress: vi.fn().mockResolvedValueOnce(completed).mockResolvedValueOnce(running)
        .mockReturnValueOnce(lateSnapshot).mockResolvedValue(completed),
      pickSources: vi.fn(), saveSchedule: vi.fn(), saveStorage: vi.fn(), testStorage: vi.fn(),
      startSync: vi.fn().mockReturnValue(sync),
    };
    render(<App />);
    await screen.findByText(i18n.t('onboarding.filesSynced', { completed: 1, total: 2 }));
    vi.useFakeTimers();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    fireEvent.click(screen.getByRole('button', { name: i18n.t('onboarding.syncNow') }));
    await act(async () => { resolveSync(completed); await sync; });
    expect(screen.getByText(i18n.t('onboarding.filesSynced', { completed: 2, total: 2 }))).toBeInTheDocument();
    await act(async () => { resolveSnapshot(running); await lateSnapshot; });
    expect(screen.getByText(i18n.t('onboarding.filesSynced', { completed: 2, total: 2 }))).toBeInTheDocument();
    expect(screen.queryByText(i18n.t('onboarding.filesSynced', { completed: 1, total: 2 }))).not.toBeInTheDocument();
  });

  it('G23-03/08 opens the receiver from the D13 tray and shows D12 version on the same status poller', async () => {
    const status = vi.fn().mockResolvedValue({
      receiver: { available: true, activeTransfers: 0 }, backup: { active: false, failed: false },
      autostart: { enabled: false, supported: true }, autostartChoice: false, canHide: true,
      environmentLimited: false, shutdownError: false, appVersion: '0.0.0',
    });
    const background = { status, setAutostart: vi.fn(), quit: vi.fn() };
    window.kloda = {
      getProgress: vi.fn().mockResolvedValue(null), background,
      getDraft: vi.fn().mockResolvedValue({ intervalHours: 12, localTime: '12:00', sources: [], storage: null, storageTested: false }),
      pickSources: vi.fn(), saveSchedule: vi.fn(), saveStorage: vi.fn(), startSync: vi.fn(), testStorage: vi.fn(),
    };
    window.history.replaceState(null, '', '#/tray');
    render(<App />);
    expect(screen.getByRole('heading', { level: 1, name: i18n.t('ui.tray') })).toBeInTheDocument();
    const menu = screen.getByRole('group', { name: i18n.t('tray.menuLabel') });
    await waitFor(() => expect(within(menu).getByRole('status')).toHaveTextContent(i18n.t('tray.state.listening')));
    fireEvent.click(within(menu).getByRole('button', { name: i18n.t('tray.open') }));
    expect(window.location.hash).toBe('#/receiver');
    expect(screen.queryByRole('group', { name: i18n.t('tray.menuLabel') })).not.toBeInTheDocument();
    await act(async () => { window.location.hash = '#/settings'; await Promise.resolve(); });
    expect(await screen.findByText('0.0.0')).toBeInTheDocument();
    expect(screen.getByText(i18n.t('background.closeHides'))).toBeInTheDocument();
    const order = (name: string) => screen.getByText(name).compareDocumentPosition.bind(screen.getByText(name));
    const after = (first: string, second: string) => expect(order(first)(screen.getByText(second)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    after(i18n.t('background.title'), i18n.t('appearance.general'));
    after(i18n.t('appearance.general'), i18n.t('appearance.title'));
    after(i18n.t('appearance.title'), i18n.t('ui.language'));
    after(i18n.t('ui.language'), i18n.t('background.version'));
    after(i18n.t('background.version'), i18n.t('background.quit'));
    const radios = screen.getAllByRole('radio').map((radio) => (radio as HTMLInputElement).value);
    expect(radios).toEqual(['system', 'light', 'dark', 'tr', 'en', 'de']);
    const themeGroup = screen.getByRole('radiogroup', { name: i18n.t('appearance.title') });
    expect(themeGroup.closest('.pairing-card')).not.toBeNull();
    expect(themeGroup).toHaveAccessibleDescription(i18n.t('appearance.systemHint'));
    expect(screen.getByRole('radiogroup', { name: i18n.t('ui.language') }).closest('.pairing-card')).toBeNull();
    const heading = screen.getByRole('heading', { level: 2, name: i18n.t('background.title') });
    expect(heading.closest('.pairing-card')).toBeNull();
    expect(heading.nextElementSibling).toHaveClass('desktop-background');
    expect(screen.getAllByRole('button', { name: i18n.t('background.quit') })).toHaveLength(1);
    expect(status).toHaveBeenCalledOnce();
    expect(background.quit).not.toHaveBeenCalled();
    expect(background.setAutostart).not.toHaveBeenCalled();
  });

  it.each(['approve', 'deny', 'cancel'] as const)('keeps a reserved candidate mounted across Back and navigation until %s resolves', async (decision) => {
    const reserved = {
      phase: 'reserved' as const, operationId: 'AAAAAAAAAAAAAAAAAAAAAA', candidateGeneration: '1',
      peerFingerprint: 'ab'.repeat(32), remainingMs: 120000,
    };
    let resolveDecision!: (status: { phase: 'invalid' }) => void;
    const result = new Promise<{ phase: 'invalid' }>((resolve) => { resolveDecision = resolve; });
    const pairing = {
      status: vi.fn().mockResolvedValue(reserved), createInvitation: vi.fn(),
      approve: vi.fn().mockReturnValue(result), deny: vi.fn().mockReturnValue(result),
      cancel: vi.fn().mockReturnValue(result), resume: vi.fn(), close: vi.fn().mockResolvedValue(undefined),
      approveBackup: vi.fn(), revokeBackup: vi.fn(),
    };
    window.kloda = {
      getProgress: vi.fn().mockResolvedValue(null),
      getDraft: vi.fn().mockResolvedValue({ intervalHours: 12, localTime: '12:00', sources: [], storage: null, storageTested: false }),
      pickSources: vi.fn(), saveSchedule: vi.fn(), saveStorage: vi.fn(), startSync: vi.fn(), testStorage: vi.fn(),
      pairing,
    };
    window.history.replaceState(null, '', '#/backup');
    render(<App />);
    await screen.findByRole('button', { name: i18n.t('onboarding.continue') });
    fireEvent.click(screen.getByRole('button', { name: i18n.t('pairing.pairingNavigation') }));
    await screen.findByRole('dialog');
    const backup = screen.getByRole('button', { name: i18n.t('receiver.advancedNavigation') });
    expect(backup).toBeDisabled();
    fireEvent.click(backup);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await act(async () => {
      const changed = new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
      window.history.back();
      await changed;
    });
    expect(window.location.hash).toBe('#/pairing');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(pairing.close).not.toHaveBeenCalled();
    await act(async () => {
      const changed = new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
      window.location.hash = '#/tray';
      await changed;
    });
    expect(window.location.hash).toBe('#/pairing');
    expect(screen.queryByRole('group', { name: i18n.t('tray.menuLabel') })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    const label = decision === 'cancel' ? 'pairing.cancelInvitation' : `pairing.${decision}`;
    const decisionButton = within(screen.getByRole('dialog')).getByRole('button', { name: i18n.t(label) });
    fireEvent.click(decisionButton);
    await waitFor(() => expect(pairing[decision]).toHaveBeenCalled());
    expect(decisionButton).toBeDisabled();
    expect(backup).toBeDisabled();
    expect(pairing.close).not.toHaveBeenCalled();
    await act(async () => { resolveDecision({ phase: 'invalid' }); await result; });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: i18n.t('receiver.advancedNavigation') }));
    expect(window.location.hash).toBe('#/backup');
    await waitFor(() => expect(pairing.close).toHaveBeenCalledOnce());
  });

  it('skips welcome and opens receiver directly when hash is empty and a paired device or storage exists', async () => {
    window.history.replaceState(null, '', '/');
    window.kloda = {
      devices: { list: vi.fn().mockResolvedValue({ items: [{ recordId: 'rec-1', peerFingerprint: 'fp-1', trust: 'complete', backupScope: { state: 'approved' } }] }), approveBackup: vi.fn(), revokeBackup: vi.fn() },
      getDraft: vi.fn().mockResolvedValue({ intervalHours: 12, localTime: '12:00', sources: [], storage: null, storageTested: false }),
      getProgress: vi.fn().mockResolvedValue(null),
      pickSources: vi.fn(), saveSchedule: vi.fn(), saveStorage: vi.fn(), startSync: vi.fn(), testStorage: vi.fn(),
    };
    render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: i18n.t('receiver.title') })).toBeInTheDocument();
    expect(window.location.hash).toBe('#/receiver');
  });
});
