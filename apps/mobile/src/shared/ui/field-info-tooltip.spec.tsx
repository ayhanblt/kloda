import { fireEvent, render } from '@testing-library/react-native';
import { i18n } from '../i18n';
import de from '../i18n/locales/de.json';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import { FieldLabel } from './field-info-tooltip';

function leafKeys(value: unknown, prefix = ''): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return prefix ? [prefix] : [];
  return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => {
    const next = prefix ? `${prefix}.${k}` : k;
    return v && typeof v === 'object' && !Array.isArray(v) ? leafKeys(v, next) : [next];
  }).sort();
}

describe('FieldLabel', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('tr');
  });

  it('renders optional badge and toggles floating tooltip popover near tapped pageY', async () => {
    const info = 'Paylaşıma açılan kök klasör adı.';
    const view = await render(<FieldLabel label="Paylaşım" optional info={info} />);
    expect(view.getByText('Paylaşım')).toBeTruthy();
    expect(view.getByText(i18n.t('ui.common.optional'))).toBeTruthy();
    expect(view.queryByText(info)).toBeNull();

    await fireEvent.press(
      view.getByRole('button', { name: i18n.t('ui.common.fieldInfo', { label: 'Paylaşım' }) }),
      { nativeEvent: { pageY: 520 } },
    );
    const body = view.getByText(info);
    expect(body).toBeTruthy();
    const popover = view.getByTestId('field-info-popover');
    const popoverStyle = Array.isArray(popover.props.style)
      ? Object.assign({}, ...popover.props.style)
      : popover.props.style;
    expect(popoverStyle?.top).toBeGreaterThan(500);

    await fireEvent.press(body);
    expect(view.queryByText(info)).toBeNull();
    await view.unmount();
  });

  it('keeps TR/EN/DE key parity for updated UX namespaces', () => {
    const sections = [
      ['ui.common', tr.ui.common, en.ui.common, de.ui.common],
      ['ui.conn.placeholders', tr.ui.conn.placeholders, en.ui.conn.placeholders, de.ui.conn.placeholders],
      ['ui.conn.hints', tr.ui.conn.hints, en.ui.conn.hints, de.ui.conn.hints],
      ['ui.conn.info', tr.ui.conn.info, en.ui.conn.info, de.ui.conn.info],
      ['onboarding.webdavPlaceholders', tr.onboarding.webdavPlaceholders, en.onboarding.webdavPlaceholders, de.onboarding.webdavPlaceholders],
      ['desktopDownload', tr.desktopDownload, en.desktopDownload, de.desktopDownload],
      ['destinations.smb', tr.destinations.smb, en.destinations.smb, de.destinations.smb],
      ['destinations.sftp', tr.destinations.sftp, en.destinations.sftp, de.destinations.sftp],
      ['destinations.ftps', tr.destinations.ftps, en.destinations.ftps, de.destinations.ftps],
      ['destinations.s3.placeholders', tr.destinations.s3.placeholders, en.destinations.s3.placeholders, de.destinations.s3.placeholders],
    ] as const;

    for (const [, trVal, enVal, deVal] of sections) {
      expect(leafKeys(trVal)).toEqual(leafKeys(enVal));
      expect(leafKeys(deVal)).toEqual(leafKeys(enVal));
    }
  });
});
