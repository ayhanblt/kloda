import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { InvitationQr } from './InvitationQr';
import { i18n } from '../../shared/i18n';

describe('InvitationQr', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('renders high-contrast white/black SVG with >= 4 module quiet zone', () => {
    render(<InvitationQr payload="kloda-pair:test-payload-123456" remainingMs={60000} />);
    const svg = screen.getByRole('img', { name: i18n.t('pairing.qrAlt') });
    const viewBox = svg.getAttribute('viewBox') ?? '';
    expect(viewBox.startsWith('-4 -4 ')).toBe(true);
    const rects = svg.querySelectorAll('rect');
    expect(rects[0]?.getAttribute('fill')).toBe('#ffffff');
    const blackModules = Array.from(rects).filter((rect) => rect.getAttribute('fill') === '#000000');
    expect(blackModules.length).toBeGreaterThan(10);
  });

  it('opens enlarged QR modal and closes via close button or Escape', () => {
    render(<InvitationQr payload="kloda-pair:test-payload-123456" remainingMs={60000} />);
    fireEvent.click(screen.getByRole('button', { name: i18n.t('pairing.qrEnlarge') }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getAllByRole('img', { name: i18n.t('pairing.qrAlt') })).toHaveLength(2);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: i18n.t('pairing.qrEnlarge') }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: i18n.t('pairing.qrCloseEnlarged') }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('hides QR and closes enlarged modal on expiry', () => {
    vi.useFakeTimers();
    render(<InvitationQr payload="kloda-pair:test-payload-123456" remainingMs={1000} />);
    fireEvent.click(screen.getByRole('button', { name: i18n.t('pairing.qrEnlarge') }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(i18n.t('pairing.qrUnavailable'));
  });
});
