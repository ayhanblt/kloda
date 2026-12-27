import { fireEvent, render } from '@testing-library/react-native';

import { i18n } from '../../../shared/i18n';
import type { PairingSnapshot } from '../model/pairing-controller';
import { PairingModal } from './pairing-modal';

const baseHandlers = () => ({
  onCancel: jest.fn(),
  onResume: jest.fn(),
  onRefresh: jest.fn(),
  onLeave: jest.fn(),
  onResetLocal: jest.fn(),
  onDecide: jest.fn(),
});

const fullFingerprint = 'S21T9b0e7byhUQwnVBYp_uGvjrZDrT7zphlLqJKI6Bg';

describe('PairingModal', () => {
  afterEach(async () => {
    await i18n.changeLanguage('tr');
  });

  it('renders focused Step 1 waiting view with truncated expandable fingerprint and no resume/refresh buttons', async () => {
    const handlers = baseHandlers();
    const snapshot: PairingSnapshot = {
      status: {
        phase: 'reserved',
        operationId: 'op-1',
        peerName: 'Ayhan Mac mini',
        peerFingerprint: fullFingerprint,
        recordId: 'rec-1',
      },
      error: null,
      action: null,
      uncertain: false,
      scanLocked: true,
    };

    const surface = await render(<PairingModal snapshot={snapshot} {...handlers} />);
    expect(surface.getByText(i18n.t('pairing.stepProgress', { current: 1, total: 2 }))).toBeTruthy();
    expect(surface.getByLabelText(i18n.t('pairing.working'))).toBeTruthy();
    expect(surface.getByText('Ayhan Mac mini')).toBeTruthy();
    expect(surface.getByText('S21T9b0e7byh…LqJKI6Bg')).toBeTruthy();
    expect(surface.queryByText(fullFingerprint)).toBeNull();
    expect(surface.queryByText(i18n.t('pairing.resume'))).toBeNull();
    expect(surface.queryByText(i18n.t('pairing.refresh'))).toBeNull();
    expect(surface.getByText(i18n.t('pairing.autoContinueHint'))).toBeTruthy();

    await fireEvent.press(surface.getByText(i18n.t('pairing.showFullFingerprint')));
    expect(surface.getByText(fullFingerprint)).toBeTruthy();
    expect(surface.getByText(i18n.t('pairing.hideFullFingerprint'))).toBeTruthy();

    await fireEvent.press(surface.getByText(i18n.t('pairing.cancel')));
    expect(handlers.onCancel).toHaveBeenCalledTimes(1);
    await surface.unmount();
  });

  it('shows refresh and error alert in uncertain/error states', async () => {
    const handlers = baseHandlers();
    const snapshot: PairingSnapshot = {
      status: { phase: 'pending', operationId: 'op-2', recordId: 'rec-2' },
      error: 'outcome_unknown',
      action: null,
      uncertain: true,
      scanLocked: true,
    };

    const surface = await render(<PairingModal snapshot={snapshot} {...handlers} />);
    expect(surface.getByText(i18n.t('pairing.unknownTitle'))).toBeTruthy();
    expect(surface.getByText(i18n.t('pairing.errors.outcome_unknown'))).toBeTruthy();
    expect(surface.getByText(i18n.t('pairing.refresh'))).toBeTruthy();
    await surface.unmount();
  });

  it('shows repair decision buttons when repairRequired is true', async () => {
    const handlers = baseHandlers();
    const snapshot: PairingSnapshot = {
      status: {
        phase: 'connecting',
        repairRequired: true,
        operationId: 'op-3',
        candidateGeneration: 'gen-1',
        peerFingerprint: fullFingerprint,
      },
      error: null,
      action: null,
      uncertain: false,
      scanLocked: true,
    };

    const surface = await render(<PairingModal snapshot={snapshot} {...handlers} />);
    expect(surface.getByText(i18n.t('pairing.repairTitle'))).toBeTruthy();
    expect(surface.getByText(i18n.t('pairing.pairAgain'))).toBeTruthy();
    expect(surface.getByText(i18n.t('pairing.denyRepair'))).toBeTruthy();
    await surface.unmount();
  });

  it.each(['tr', 'en', 'de'])('renders Step 1 waiting view translated in %s without raw keys', async (locale) => {
    await i18n.changeLanguage(locale);
    const snapshot: PairingSnapshot = {
      status: { phase: 'pending', operationId: 'op-4', peerFingerprint: fullFingerprint },
      error: null,
      action: null,
      uncertain: false,
      scanLocked: true,
    };
    const surface = await render(<PairingModal snapshot={snapshot} {...baseHandlers()} />);
    expect(surface.getByText(i18n.t('pairing.stepProgress', { current: 1, total: 2 }))).toBeTruthy();
    expect(surface.getByText(i18n.t('pairing.autoContinueHint'))).toBeTruthy();
    expect(surface.queryByText(/pairing\.\w/)).toBeNull();
    await surface.unmount();
  });

  it.each(['tr', 'en', 'de'])('shows progress copy and hides refresh while removing pairing in %s', async (locale) => {
    await i18n.changeLanguage(locale);
    const snapshot: PairingSnapshot = {
      status: { phase: 'complete', recordId: 'rec-1', peerName: 'Ayhan Mac mini', peerFingerprint: fullFingerprint },
      error: null,
      action: 'remove',
      uncertain: false,
      scanLocked: true,
    };
    const surface = await render(<PairingModal snapshot={snapshot} {...baseHandlers()} />);
    expect(surface.getByText(i18n.t('pairing.unpairWorking.title'))).toBeTruthy();
    expect(surface.getByText(i18n.t('pairing.unpairWorking.description'))).toBeTruthy();
    expect(surface.queryByText(i18n.t('pairing.unpair.title'))).toBeNull();
    expect(surface.getByLabelText(i18n.t('pairing.working'))).toBeTruthy();
    expect(surface.queryByText(i18n.t('pairing.refresh'))).toBeNull();
    expect(surface.queryByText(/pairing\.\w/)).toBeNull();
    await surface.unmount();
  });
});
