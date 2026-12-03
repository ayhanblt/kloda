import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { nativeRuntime, restoreNativeRuntime } from './native-runtime.fixture';
import { App } from './App';
import { i18n } from '../shared/i18n';
import { loadIntroSeen } from '../shared/model/intro-storage';
import { smb } from '../shared/api/smb';

jest.mock('../shared/model/intro-storage', () => ({
  loadIntroSeen: jest.fn().mockResolvedValue(true),
  saveIntroSeen: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../shared/api/webdav-settings', () => ({
  loadWebDavSettings: jest.fn().mockResolvedValue(null),
  testAndSaveWebDavSettings: jest.fn(),
}));

describe('App navigation stack', () => {
  afterAll(restoreNativeRuntime);
  beforeEach(() => { jest.clearAllMocks(); });

  it('pops through real navigation history on Back instead of jumping straight to home', async () => {
    void nativeRuntime;
    const surface = await render(<App />);
    await fireEvent.press(surface.getByText(i18n.t('ui.common.skip')));
    await fireEvent.press(surface.getByRole('tab', { name: i18n.t('statusUi.targets') }));
    await fireEvent.press(surface.getByText(i18n.t('ui.conn.add')));
    await fireEvent.press(surface.getByRole('button', { name: i18n.t('ui.providers.smb') }));
    await waitFor(() => expect(surface.getByText(i18n.t('ui.common.back'))).toBeTruthy());
    await fireEvent.press(surface.getByText(i18n.t('ui.common.back')));
    await waitFor(() => expect(surface.getByText(i18n.t('ui.conn.clouds'))).toBeTruthy());
    await fireEvent.press(surface.getByText(i18n.t('ui.common.back')));
    await waitFor(() => expect(surface.getByText(i18n.t('ui.conn.computers'))).toBeTruthy());
    await surface.unmount();
  });

  it('skips intro and setup to open home directly when a backup destination is configured', async () => {
    jest.mocked(loadIntroSeen).mockResolvedValueOnce(false);
    jest.spyOn(smb, 'status').mockResolvedValueOnce({ supported: true, configured: true, enabled: true, running: false });
    const surface = await render(<App />);
    await waitFor(() => expect(surface.getByRole('tab', { name: i18n.t('statusUi.title') }).props.accessibilityState.selected).toBe(true));
    expect(surface.queryByRole('header', { name: i18n.t('ui.setup.introTitle') })).toBeNull();
    expect(surface.queryByText(i18n.t('ui.setup.start'))).toBeNull();
    await surface.unmount();
  });
});
