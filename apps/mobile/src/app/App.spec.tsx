import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { Platform } from 'react-native';
import * as ReactNative from 'react-native';
import { nativeRuntime, restoreNativeRuntime } from './native-runtime.fixture';
import { App } from './App';
import { loadWebDavSettings, testAndSaveWebDavSettings } from '../shared/api/webdav-settings';
import { i18n } from '../shared/i18n';
import { webDavFailure } from '../shared/api/webdav-diagnostics';
import { loadIntroSeen, saveIntroSeen } from '../shared/model/intro-storage';

jest.mock('../shared/model/intro-storage', () => ({
  loadIntroSeen: jest.fn().mockResolvedValue(true),
  saveIntroSeen: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../shared/api/webdav-settings', () => ({
  loadWebDavSettings: jest.fn().mockResolvedValue(null),
  testAndSaveWebDavSettings: jest.fn().mockImplementation(async (value: { endpoint: string; targetPath: string; username: string }) => ({ config: { endpoint: value.endpoint, targetPath: value.targetPath, username: value.username }, testedAt: '2026-10-28T00:00:00.000Z' })),
}));


async function renderSetup() {
  const surface = await render(<App />);
  await fireEvent.press(surface.getByText(i18n.t('ui.setup.start')));
  return surface;
}

async function openWebDavFromSetup(surface: Awaited<ReturnType<typeof render>>) {
  await fireEvent.press(surface.getByText(i18n.t('ui.common.next')));
  await fireEvent.press(surface.getByText(i18n.t('onboarding.saveSchedule')));
  await fireEvent.press(surface.getByRole('tab', { name: i18n.t('statusUi.targets') }));
  await fireEvent.press(surface.getByText(i18n.t('ui.conn.add')));
  await fireEvent.press(surface.getByRole('button', { name: i18n.t('ui.providers.webdav') }));
}

describe('App', () => {
  afterAll(restoreNativeRuntime);
  beforeEach(() => { jest.clearAllMocks(); });
  afterEach(() => { jest.restoreAllMocks(); });

  it('discards a successful stale probe before saving credentials and permits only a fresh form result', async () => {
    nativeRuntime.loadDirectorySources.mockResolvedValueOnce([{ id: 'source-1', kind: 'directory', displayName: 'Documents' }]);
    let finishProbe!: () => void;
    const oldProbe = new Promise<Awaited<ReturnType<typeof testAndSaveWebDavSettings>>>((resolve) => { finishProbe = () => resolve({ config: { endpoint: 'https://fixture.example', targetPath: 'Kloda', username: 'fixture' }, testedAt: null }); });
    jest.mocked(testAndSaveWebDavSettings).mockReturnValueOnce(oldProbe);
    const surface = await renderSetup();
    const { getByText, getByLabelText, queryAllByText } = surface;
    await waitFor(() => expect(getByText('Documents')).toBeTruthy());
    await openWebDavFromSetup(surface);
    await waitFor(() => expect(getByLabelText(i18n.t('onboarding.endpoint'))).toBeTruthy());
    await fireEvent.changeText(getByLabelText(i18n.t('onboarding.endpoint')), 'https://fixture.example');
    await fireEvent.press(getByText(i18n.t('onboarding.testConnection')));
    await waitFor(() => expect(testAndSaveWebDavSettings).toHaveBeenCalledTimes(1));
    await fireEvent.changeText(getByLabelText(i18n.t('onboarding.password')), 'public-fixture-password');
    await act(async () => { finishProbe(); await oldProbe; });
    expect(nativeRuntime.saveStorageConfig).not.toHaveBeenCalled();
    expect(queryAllByText(i18n.t('onboarding.storageTested'))).toHaveLength(0);
    await fireEvent.press(getByText(i18n.t('onboarding.testConnection')));
    await waitFor(() => expect(queryAllByText(i18n.t('onboarding.storageTested'))).not.toHaveLength(0));
    await fireEvent.changeText(getByLabelText(i18n.t('onboarding.targetPath')), 'changed');
    expect(queryAllByText(i18n.t('onboarding.storageTested'))).toHaveLength(0);
  });

  it('loads only the saved profile metadata and labels its test as past evidence, never current PC success', async () => {
    nativeRuntime.loadDirectorySources.mockResolvedValueOnce([{ id: 'source-1', kind: 'directory', displayName: 'Documents' }]);
    jest.mocked(loadWebDavSettings).mockResolvedValueOnce({ config: { endpoint: 'https://fixture.example', targetPath: 'saved', username: 'fixture' }, testedAt: '2026-10-28T00:00:00.000Z', probeWarning: true });
    const surface = await renderSetup();
    await waitFor(() => expect(surface.getByText('Documents')).toBeTruthy());
    await openWebDavFromSetup(surface);
    await waitFor(() => expect(surface.getByLabelText(i18n.t('onboarding.targetPath')).props.value).toBe('saved'));
    expect(surface.getByLabelText(i18n.t('onboarding.password')).props.value).toBe('');
    expect(surface.getByText(i18n.t('onboarding.storageTested'))).toBeTruthy();
    expect(surface.getByText(i18n.t('onboarding.webdavScope'))).toBeTruthy();
    expect(surface.getByText(i18n.t('onboarding.webdavErrors.webdav_probe_incomplete'))).toBeTruthy();
    await surface.unmount();
  });

  it.each(['tr', 'en', 'de'])('keeps uncertain probe warnings after editing cancels a stale test in %s', async (language) => {
    await i18n.changeLanguage(language);
    try {
      nativeRuntime.loadDirectorySources.mockResolvedValueOnce([{ id: 'source-1', kind: 'directory', displayName: 'Documents' }]);
      let cancel!: () => void;
      const probe = new Promise<Awaited<ReturnType<typeof testAndSaveWebDavSettings>>>((_, reject) => { cancel = () => reject(new Error('webdav_cancelled_probe')); });
      jest.mocked(testAndSaveWebDavSettings).mockReturnValueOnce(probe);
      const surface = await renderSetup();
      await waitFor(() => expect(surface.getByText('Documents')).toBeTruthy());
      await openWebDavFromSetup(surface);
      await fireEvent.press(surface.getByText(i18n.t('onboarding.testConnection')));
      await fireEvent.changeText(surface.getByLabelText(i18n.t('onboarding.targetPath')), 'new-draft');
      await act(async () => { cancel(); await probe.catch(() => undefined); });
      await waitFor(() => expect(surface.getByText(i18n.t('onboarding.webdavErrors.webdav_probe_incomplete'))).toBeTruthy());
      expect(surface.queryByText(i18n.t('onboarding.storageTested'))).toBeNull();
      await fireEvent.press(surface.getByText(i18n.t('onboarding.testConnection')));
      await waitFor(() => expect(surface.getByText(i18n.t('onboarding.storageTested'))).toBeTruthy());
      expect(surface.getByText(i18n.t('onboarding.webdavErrors.webdav_probe_incomplete'))).toBeTruthy();
      await surface.unmount();
    } finally { await i18n.changeLanguage('tr'); }
  });

  it.each(['tr', 'en', 'de'])('G24-02/05: shows form hints and only the current failed test diagnostic in %s', async (language) => {
    await i18n.changeLanguage(language);
    const listeners: ((state: ReactNative.AppStateStatus) => void)[] = [];
    jest.spyOn(ReactNative.AppState, 'addEventListener').mockImplementation((_event, listener) => { listeners.push(listener); return { remove: jest.fn() }; });
    const summary = (stage: string, reason: string, status: number) => i18n.t('onboarding.webdavDiagnostic.summary', {
      stage: i18n.t(`onboarding.webdavDiagnostic.stages.${stage}`), reason: i18n.t(`onboarding.webdavDiagnostic.reasons.${reason}`, { status }) });
    const deferred = () => { let reject!: (error: Error) => void; const promise = new Promise<never>((_, fail) => { reject = fail; }); return { promise, reject }; };
    try {
      nativeRuntime.loadDirectorySources.mockResolvedValueOnce([{ id: 'source-1', kind: 'directory', displayName: 'Documents' }]);
      const surface = await renderSetup();
      await waitFor(() => expect(surface.getByText('Documents')).toBeTruthy());
      await openWebDavFromSetup(surface);
      expect(surface.getByText(i18n.t('onboarding.webdavHints.security'))).toBeTruthy();
      for (const key of ['endpoint', 'targetPath'] as const) { const hint = i18n.t(`onboarding.webdavHints.${key}`); expect(surface.queryByText(hint)).toBeNull(); expect(surface.getByLabelText(i18n.t(`onboarding.${key}`)).props.accessibilityHint).toBe(hint); await fireEvent.press(surface.getByRole('button', { name: i18n.t('ui.common.fieldInfo', { label: i18n.t(`onboarding.${key}`) }) })); await fireEvent.press(surface.getByText(hint)); expect(surface.queryByText(hint)).toBeNull(); }
      jest.mocked(testAndSaveWebDavSettings).mockRejectedValueOnce(webDavFailure('webdav_connection', { stage: 'propfind', kind: 'http', status: 404 }));
      await fireEvent.press(surface.getByText(i18n.t('onboarding.testConnection')));
      await waitFor(() => expect(surface.getByText(summary('propfind', 'not_found', 404))).toBeTruthy());
      expect(surface.getByText(i18n.t('onboarding.webdavErrors.webdav_connection'))).toBeTruthy();
      await fireEvent.changeText(surface.getByLabelText(i18n.t('onboarding.targetPath')), 'edited');
      expect(surface.queryByText(summary('propfind', 'not_found', 404))).toBeNull();
      const stale = deferred();
      jest.mocked(testAndSaveWebDavSettings).mockReturnValueOnce(stale.promise);
      await fireEvent.press(surface.getByText(i18n.t('onboarding.testConnection')));
      await fireEvent.changeText(surface.getByLabelText(i18n.t('onboarding.targetPath')), 'form-b');
      await act(async () => { stale.reject(webDavFailure('webdav_probe_incomplete', { stage: 'put', kind: 'http', status: 403 })); await stale.promise.catch(() => undefined); });
      expect(surface.getByText(i18n.t('onboarding.webdavErrors.webdav_probe_incomplete'))).toBeTruthy();
      expect(surface.queryByText(summary('put', 'access_denied', 403))).toBeNull();
      await fireEvent.press(surface.getByText(i18n.t('onboarding.testConnection')));
      await waitFor(() => expect(surface.getByText(i18n.t('onboarding.storageTested'))).toBeTruthy());
      expect(surface.getByText(i18n.t('onboarding.webdavErrors.webdav_probe_incomplete'))).toBeTruthy();
      const background = deferred();
      jest.mocked(testAndSaveWebDavSettings).mockReturnValueOnce(background.promise);
      await fireEvent.press(surface.getByText(i18n.t('onboarding.testConnection')));
      await act(async () => { for (const listener of listeners) listener('background'); });
      await act(async () => { background.reject(webDavFailure('webdav_connection', { stage: 'propfind', kind: 'transport_unknown' })); await background.promise.catch(() => undefined); });
      expect(surface.queryByText(i18n.t('onboarding.webdavDiagnostic.reasons.transport_unknown'), { exact: false })).toBeNull();
      expect(surface.queryByText(i18n.t('onboarding.storageTested'))).toBeNull();
    } finally { await i18n.changeLanguage('tr'); }
  });

  it('lets the user save a 24-hour preference without claiming scheduling is active', async () => {
    const { getByText } = await renderSetup();
    await fireEvent.press(getByText(i18n.t('ui.common.next')));
    await fireEvent.press(getByText(i18n.t('onboarding.everyHours', { hours: 24 })));

    await waitFor(() => expect(getByText(i18n.t('onboarding.everyHoursSelected', { hours: 24 }))).toBeTruthy());
  });

  it('blocks storage setup until a source is selected', async () => {
    const { getByText } = await renderSetup();

    await fireEvent.press(getByText(i18n.t('ui.common.next')));
    await fireEvent.press(getByText(i18n.t('onboarding.saveSchedule')));

    await waitFor(() => expect(getByText(i18n.t('onboarding.sourceRequired'))).toBeTruthy());
  });

  it('loads persisted Photos and selects an album through actual native capabilities on Android', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const library = { id: 'photos', kind: 'photos', displayName: 'Photos', reference: 'photos:library' };
    const album = { id: 'album', kind: 'photos', displayName: 'Camera', reference: 'photos:album:external_primary:DCIM%2FCamera%2F' };
    nativeRuntime.loadPhotoSources.mockResolvedValueOnce([library]);
    const albums = [{ id: 'native-album', displayName: 'Camera' }];
    nativeRuntime.loadPhotoAlbums.mockResolvedValueOnce(albums).mockResolvedValueOnce(albums);
    nativeRuntime.selectPhotoAlbum.mockResolvedValueOnce(album);
    const { getByText, getByRole, queryByText } = await renderSetup();
    await waitFor(() => expect(getByText('Photos')).toBeTruthy());
    await fireEvent.press(getByRole('button', { name: new RegExp(i18n.t('onboarding.choosePhotoAlbum'), 'i') }));
    await waitFor(() => expect(getByRole('button', { name: /^Camera$/i })).toBeTruthy());
    await fireEvent.press(getByRole('button', { name: /^Camera$/i }));
    await waitFor(() => expect(getByRole('button', { name: i18n.t('onboarding.removeSource', { name: 'Camera' }) })).toBeTruthy());
    await fireEvent.press(getByRole('button', { name: i18n.t('onboarding.removeSource', { name: 'Photos' }) }));
    await waitFor(() => expect(queryByText('Photos')).toBeNull());
  });

  it('does not treat denied or limited Photos access as a selected library', async () => {
    const { getByRole, getByText, queryByText } = await renderSetup();
    await fireEvent.press(getByRole('button', { name: i18n.t('onboarding.choosePhotoLibrary') }));
    await waitFor(() => expect(getByText(i18n.t('onboarding.sourceUnavailable'))).toBeTruthy());
    expect(queryByText(i18n.t('onboarding.sourcesSelected'))).toBeNull();
  });
  it('continues source setup to the PC flow without requiring WebDAV credentials', async () => {
    nativeRuntime.loadDirectorySources.mockResolvedValueOnce([{ id: 'source-1', kind: 'directory', displayName: 'Documents' }]);
    const surface = await renderSetup();
    await waitFor(() => expect(surface.getByText('Documents')).toBeTruthy());
    await fireEvent.press(surface.getByText(i18n.t('ui.common.next')));
    await fireEvent.press(surface.getByText(i18n.t('onboarding.saveSchedule')));
    await waitFor(() => expect(surface.getByText(i18n.t('computer.title'))).toBeTruthy());
    expect(surface.getByText(i18n.t('computer.pairDescription'))).toBeTruthy();
    expect(surface.queryByText(i18n.t('computer.advanced'))).toBeNull();
    expect(surface.queryByLabelText(i18n.t('onboarding.password'))).toBeNull();
    expect(nativeRuntime.saveStorageConfig).not.toHaveBeenCalled();
    await surface.unmount();
  });

  it('retains setup when saving preferences fails', async () => {
    nativeRuntime.loadDirectorySources.mockResolvedValueOnce([{ id: 'source-1', kind: 'directory', displayName: 'Documents' }]);
    nativeRuntime.saveSchedule.mockRejectedValueOnce(new Error('fixture_storage_failure'));
    const surface = await renderSetup();
    await waitFor(() => expect(surface.getByText('Documents')).toBeTruthy());
    await fireEvent.press(surface.getByText(i18n.t('ui.common.next')));
    await fireEvent.press(surface.getByText(i18n.t('onboarding.saveSchedule')));
    await waitFor(() => expect(surface.getByText(i18n.t('onboarding.saveError'))).toBeTruthy());
    expect(surface.queryByText(i18n.t('computer.title'))).toBeNull();
    await surface.unmount();
  });

  it('uses the native Live default and saves it without changing the retained scheduled time', async () => {
    nativeRuntime.loadSchedule.mockResolvedValueOnce({ backupMode: 'live', intervalHours: 24, localTime: '23:45' });
    nativeRuntime.loadDirectorySources.mockResolvedValueOnce([{ id: 'source-1', kind: 'directory', displayName: 'Documents' }]);
    const surface = await renderSetup();
    await fireEvent.press(surface.getByText(i18n.t('ui.common.next')));
    await waitFor(() => expect(surface.getByText(i18n.t('onboarding.liveSelected'))).toBeTruthy());
    expect(surface.queryByLabelText(i18n.t('onboarding.localStartTime'))).toBeNull();
    await fireEvent.press(surface.getByText(i18n.t('onboarding.saveSchedule')));
    await waitFor(() => expect(nativeRuntime.saveLiveSchedule).toHaveBeenCalledTimes(1));
    expect(nativeRuntime.saveSchedule).not.toHaveBeenCalled();
    await surface.unmount();
  });

  it('preserves legacy scheduled preferences and switches from Live to an explicit scheduled choice', async () => {
    nativeRuntime.loadSchedule.mockResolvedValueOnce({ intervalHours: 24, localTime: '06:35' });
    nativeRuntime.loadDirectorySources.mockResolvedValueOnce([{ id: 'source-1', kind: 'directory', displayName: 'Documents' }]);
    const surface = await renderSetup();
    await fireEvent.press(surface.getByText(i18n.t('ui.common.next')));
    await waitFor(() => expect(surface.getByText(i18n.t('onboarding.everyHoursSelected', { hours: 24 }))).toBeTruthy());
    expect(surface.getByLabelText(`${i18n.t('onboarding.localStartTime')} hour 06`).props.accessibilityState).toMatchObject({ selected: true });
    expect(surface.getByLabelText(`${i18n.t('onboarding.localStartTime')} minute 35`).props.accessibilityState).toMatchObject({ selected: true });
    await fireEvent.press(surface.getByText(i18n.t('onboarding.live')));
    await fireEvent.press(surface.getByText(i18n.t('onboarding.everyHours', { hours: 12 })));
    await fireEvent.press(surface.getByText(i18n.t('onboarding.saveSchedule')));
    await waitFor(() => expect(nativeRuntime.saveSchedule).toHaveBeenCalledWith(12, '06:35'));
    expect(nativeRuntime.saveLiveSchedule).not.toHaveBeenCalled();
    await surface.unmount();
  });

  it.each(['tr', 'en', 'de'])('skips setup into the real shell without writing or granting in %s', async (language) => {
    await i18n.changeLanguage(language);
    const surface = await render(<App />);
    await fireEvent.press(surface.getByText(i18n.t('ui.common.skip')));
    expect(surface.getByRole('tab', { name: i18n.t('statusUi.title') }).props.accessibilityState.selected).toBe(true);
    await waitFor(() => expect(surface.getByRole('header', { name: i18n.t('statusUi.states.setup') })).toBeTruthy());
    await fireEvent.press(surface.getByRole('tab', { name: i18n.t('statusUi.photos') }));
    await waitFor(() => expect(surface.getByText(i18n.t('ui.gallery.noSource'))).toBeTruthy());
    expect(surface.queryByText(i18n.t('ui.observedUnknown'))).toBeNull();
    expect(nativeRuntime.saveSchedule).not.toHaveBeenCalled();
    expect(nativeRuntime.saveLiveSchedule).not.toHaveBeenCalled();
    expect(nativeRuntime.saveStorageConfig).not.toHaveBeenCalled();
    expect(nativeRuntime.selectPhotoLibrary).not.toHaveBeenCalled();
    expect(testAndSaveWebDavSettings).not.toHaveBeenCalled();
    await fireEvent.press(surface.getByRole('tab', { name: i18n.t('statusUi.targets') }));
    await fireEvent.press(surface.getByText(i18n.t('ui.conn.add')));
    for (const id of ['webdav', 'smb', 'ftp', 'sftp', 'nextcloud', 'dropbox', 'onedrive', 'yandex-disk']) {
      expect(surface.getByRole('button', { name: i18n.t(`ui.providers.${id}`) })).toBeTruthy();
    }
    for (const id of ['google-drive', 'amazon-s3', 's3-compatible', 'box', 'mega', 'cloudme', 'google-cloud-storage', 'kolab-now']) {
      expect(surface.queryByRole('button', { name: i18n.t(`ui.providers.${id}`) })).toBeNull();
    }
    await fireEvent.press(surface.getByText(i18n.t('ui.providers.sftp')));
    expect(surface.getByText(i18n.t('ui.integrationUnavailable'))).toBeTruthy();
    expect(surface.getByLabelText(i18n.t('ui.providerFields.fingerprint')).props.editable).toBe(false);
    expect(surface.getByRole('button', { name: i18n.t('destinations.sftp.saveEnable') }).props.accessibilityState.disabled).toBe(true);
    await surface.unmount();
    await i18n.changeLanguage('tr');
  });

  it('keeps setup skip session-only when the app mounts again', async () => {
    const first = await render(<App />);
    await fireEvent.press(first.getByText(i18n.t('ui.common.skip')));
    await first.unmount();
    const second = await render(<App />);
    expect(second.getByText(i18n.t('ui.setup.start'))).toBeTruthy();
    expect(second.queryByRole('tablist')).toBeNull();
    await second.unmount();
  });

  it('keeps all navigation actions available at the largest accessibility font scale', async () => {
    let fontScale = 3.571;
    jest.spyOn(ReactNative, 'useWindowDimensions').mockImplementation(() => ({ width: 393, height: 852, scale: 3, fontScale }));
    const surface = await render(<App />);
    await fireEvent.press(surface.getByText(i18n.t('ui.common.skip')));
    expect(surface.getAllByRole('tab')).toHaveLength(4);
    await fireEvent.press(surface.getByRole('tab', { name: i18n.t('statusUi.targets') }));
    expect(surface.getByText(i18n.t('ui.pcInspect'))).toBeTruthy();
    fontScale = 1;
    await surface.rerender(<App />);
    expect(surface.getByText(i18n.t('ui.pcInspect'))).toBeTruthy();
    expect(nativeRuntime.loadSchedule).toHaveBeenCalledTimes(1);
    await surface.unmount();
  });

  it('routes FTP to the explicit FTPS form without enabling or saving an unsupported native target', async () => {
    const surface = await render(<App />);
    await fireEvent.press(surface.getByText(i18n.t('ui.common.skip')));
    await fireEvent.press(surface.getByRole('tab', { name: i18n.t('statusUi.targets') }));
    await fireEvent.press(surface.getByText(i18n.t('ui.conn.add')));
    await fireEvent.press(surface.getByRole('button', { name: i18n.t('ui.providers.ftp') }));
    await waitFor(() => expect(surface.getByLabelText(i18n.t('ui.providerFields.hostname')).props.editable).toBe(false));
    expect(surface.getByRole('button', { name: i18n.t('destinations.ftps.saveEnable') }).props.accessibilityState.disabled).toBe(true);
    await surface.unmount();
  });

  it('hides post-V1 S3 providers from the V1 add-connection list', async () => {
    const surface = await render(<App />);
    await fireEvent.press(surface.getByText(i18n.t('ui.common.skip')));
    await fireEvent.press(surface.getByRole('tab', { name: i18n.t('statusUi.targets') }));
    await fireEvent.press(surface.getByText(i18n.t('ui.conn.add')));
    expect(surface.queryByRole('button', { name: i18n.t('ui.providers.amazon-s3') })).toBeNull();
    expect(surface.queryByRole('button', { name: i18n.t('ui.providers.s3-compatible') })).toBeNull();
    await surface.unmount();
  });

  it('shows IntroPage on first launch, persists acknowledgement on start, and skips it on subsequent launches', async () => {
    jest.mocked(loadIntroSeen).mockResolvedValueOnce(false);
    const first = await render(<App />);
    await waitFor(() => expect(first.getByRole('header', { name: i18n.t('ui.setup.introTitle') })).toBeTruthy());
    await fireEvent.press(first.getByRole('button', { name: i18n.t('ui.setup.introSkip') }));
    expect(saveIntroSeen).toHaveBeenCalledTimes(1);
    expect(first.getByText(i18n.t('ui.setup.start'))).toBeTruthy();
    await first.unmount();

    jest.mocked(loadIntroSeen).mockResolvedValueOnce(true);
    const second = await render(<App />);
    await waitFor(() => expect(second.getByText(i18n.t('ui.setup.start'))).toBeTruthy());
    expect(second.queryByRole('header', { name: i18n.t('ui.setup.introTitle') })).toBeNull();
    await second.unmount();
  });
});
