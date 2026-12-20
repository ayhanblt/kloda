import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { i18n } from '../../shared/i18n';
import { DesktopWelcome } from './DesktopWelcome';

function renderWelcome(overrides?: Partial<{ onStart: () => void; onSkip: () => void; onAccess: () => void }>) {
  const onStart = overrides?.onStart ?? vi.fn();
  const onSkip = overrides?.onSkip ?? vi.fn();
  const onAccess = overrides?.onAccess ?? vi.fn();
  render(<DesktopWelcome onAccess={onAccess} onSkip={onSkip} onStart={onStart} />);
  return { onStart, onSkip, onAccess };
}

describe('DesktopWelcome', () => {
  afterEach(async () => {
    cleanup();
    await i18n.changeLanguage('tr');
  });

  it('shows step 1/4 initially with welcomeTitle, welcomeDescription, and disabled Previous button', () => {
    renderWelcome();
    expect(screen.getByText(i18n.t('ui.introStepCounter', { current: 1, total: 4 }))).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(i18n.t('ui.welcomeTitle'));
    expect(screen.getByText(i18n.t('ui.welcomeDescription'))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: i18n.t('ui.introBack') })).toBeDisabled();
    expect(screen.getByRole('button', { name: i18n.t('ui.introNext') })).toBeEnabled();
    expect(screen.queryByText(i18n.t('ui.introPermissionNote'))).not.toBeInTheDocument();
  });

  it('advances through all 4 steps via Next and displays introPermissionNote only on step 4', () => {
    renderWelcome();
    const next = screen.getByRole('button', { name: i18n.t('ui.introNext') });

    fireEvent.click(next);
    expect(screen.getByText(i18n.t('ui.introStepCounter', { current: 2, total: 4 }))).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(i18n.t('ui.introStep2Title'));
    expect(screen.getByText(i18n.t('ui.introStep2Body'))).toBeInTheDocument();
    expect(screen.queryByText(i18n.t('ui.introPermissionNote'))).not.toBeInTheDocument();

    fireEvent.click(next);
    expect(screen.getByText(i18n.t('ui.introStepCounter', { current: 3, total: 4 }))).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(i18n.t('ui.introStep3Title'));
    expect(screen.getByText(i18n.t('ui.introStep3Body'))).toBeInTheDocument();
    expect(screen.queryByText(i18n.t('ui.introPermissionNote'))).not.toBeInTheDocument();

    fireEvent.click(next);
    expect(screen.getByText(i18n.t('ui.introStepCounter', { current: 4, total: 4 }))).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(i18n.t('ui.introStep4Title'));
    expect(screen.getByText(i18n.t('ui.introStep4Body'))).toBeInTheDocument();
    expect(screen.getByText(i18n.t('ui.introPermissionNote'))).toBeInTheDocument();
    expect(next).toBeDisabled();
  });

  it('navigates via Previous button, dot indicators, and ArrowLeft/ArrowRight keys', () => {
    renderWelcome();
    const intro = screen.getByRole('region', { name: i18n.t('ui.brand') });

    fireEvent.click(screen.getByRole('button', { name: i18n.t('ui.introStepCounter', { current: 3, total: 4 }) }));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(i18n.t('ui.introStep3Title'));

    fireEvent.click(screen.getByRole('button', { name: i18n.t('ui.introBack') }));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(i18n.t('ui.introStep2Title'));

    fireEvent.keyDown(intro, { key: 'ArrowRight' });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(i18n.t('ui.introStep3Title'));

    fireEvent.keyDown(intro, { key: 'ArrowLeft' });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(i18n.t('ui.introStep2Title'));
  });

  it('invokes onStart, onSkip, and onAccess callbacks', () => {
    const { onStart, onSkip, onAccess } = renderWelcome();
    fireEvent.click(screen.getByRole('button', { name: i18n.t('receiver.accessAction') }));
    fireEvent.click(screen.getByRole('button', { name: i18n.t('ui.startSetup') }));
    fireEvent.click(screen.getByRole('button', { name: i18n.t('ui.skipSetup') }));
    expect(onAccess).toHaveBeenCalledOnce();
    expect(onStart).toHaveBeenCalledOnce();
    expect(onSkip).toHaveBeenCalledOnce();
  });

  it.each(['tr', 'en', 'de'])('renders all 4 steps translated in %s without raw key fallbacks', async (language) => {
    await i18n.changeLanguage(language);
    renderWelcome();
    const expectedTitles = [
      i18n.t('ui.welcomeTitle'),
      i18n.t('ui.introStep2Title'),
      i18n.t('ui.introStep3Title'),
      i18n.t('ui.introStep4Title'),
    ];
    for (let idx = 0; idx < expectedTitles.length; idx += 1) {
      if (idx > 0) {
        fireEvent.click(screen.getByRole('button', { name: i18n.t('ui.introNext') }));
      }
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(expectedTitles[idx]);
      expect(screen.queryByText(/ui\.intro/)).not.toBeInTheDocument();
    }
    expect(screen.getByText(i18n.t('ui.introPermissionNote'))).toBeInTheDocument();
  });
});
