import { nativeRuntime } from '../../../app/native-runtime.fixture';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { i18n } from '../../../shared/i18n';
import de from '../../../shared/i18n/locales/de.json';
import en from '../../../shared/i18n/locales/en.json';
import tr from '../../../shared/i18n/locales/tr.json';
import { useBackupSetup } from '../model/use-backup-setup';
import { SchedulePage } from '../../../pages/setup/ui/schedule-page';
import { SourcePage } from '../../../pages/setup/ui/source-page';
import { BackupSinceCard } from './backup-since-card';

function ScheduleHarness() {
  const model = useBackupSetup();
  return <SchedulePage model={model} onBack={jest.fn()} onSaved={jest.fn()} />;
}

function SourceHarness() {
  const model = useBackupSetup();
  return <SourcePage model={model} onBack={jest.fn()} onNext={jest.fn()} />;
}

describe('BackupSinceCard', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    await i18n.changeLanguage('tr');
    nativeRuntime.loadBackupSince.mockResolvedValue(null);
    nativeRuntime.saveBackupSince.mockResolvedValue(undefined);
    nativeRuntime.loadDirectorySources.mockResolvedValue([]);
    nativeRuntime.loadPhotoSources.mockResolvedValue([]);
    nativeRuntime.validateDirectorySources.mockResolvedValue([]);
    nativeRuntime.loadSchedule.mockResolvedValue({ intervalHours: 12, localTime: '12:00', backupMode: 'live' });
  });

  it('maintains TR/EN/DE key parity for ui.backupSince', () => {
    const enKeys = Object.keys(en.ui.backupSince).sort();
    expect(Object.keys(tr.ui.backupSince).sort()).toEqual(enKeys);
    expect(Object.keys(de.ui.backupSince).sort()).toEqual(enKeys);
  });

  it.each(['tr', 'en', 'de'])('renders cleanly with no missing keys in %s', async (lng) => {
    await i18n.changeLanguage(lng);
    const { getByText, toJSON } = await render(<BackupSinceCard backupSince={1_766_000_000_000} onChange={jest.fn()} />);
    expect(JSON.stringify(toJSON())).not.toContain('ui.backupSince.');
    expect(getByText(i18n.t('ui.backupSince.title'))).toBeTruthy();
    expect(getByText(i18n.t('ui.backupSince.allItemsHint'))).toBeTruthy();
    expect(getByText(i18n.t('ui.backupSince.fromNowOnHint'))).toBeTruthy();
    expect(getByText(i18n.t('ui.backupSince.reversibleNote'))).toBeTruthy();
    expect(getByText(i18n.t('ui.backupSince.resetNow'))).toBeTruthy();
  });

  it('toggles between all items and from-now-on and resets cutoff to now', async () => {
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_766_100_000_000);
    const onChange = jest.fn();
    try {
      const view = await render(<BackupSinceCard backupSince={null} onChange={onChange} />);
      expect(view.getByText(i18n.t('ui.backupSince.allItemsHint'))).toBeTruthy();
      await fireEvent.press(view.getByRole('radio', { name: i18n.t('ui.backupSince.fromNowOn') }));
      expect(onChange).toHaveBeenCalledWith(1_766_100_000_000);

      await view.rerender(<BackupSinceCard backupSince={1_766_100_000_000} onChange={onChange} />);
      nowSpy.mockReturnValue(1_766_200_000_000);
      await fireEvent.press(view.getByRole('button', { name: i18n.t('ui.backupSince.resetNow') }));
      expect(onChange).toHaveBeenCalledWith(1_766_200_000_000);

      await fireEvent.press(view.getByRole('radio', { name: i18n.t('ui.backupSince.allItems') }));
      expect(onChange).toHaveBeenCalledWith(null);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('persists from SchedulePage and reverts with an error message on failure', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1_766_300_000_000);
    nativeRuntime.saveBackupSince.mockRejectedValueOnce(new Error('storage_failure'));
    const { getByRole, getByText } = await render(<ScheduleHarness />);
    await waitFor(() => expect(nativeRuntime.loadBackupSince).toHaveBeenCalled());

    await fireEvent.press(getByRole('radio', { name: i18n.t('ui.backupSince.fromNowOn') }));
    await waitFor(() => {
      expect(nativeRuntime.saveBackupSince).toHaveBeenCalledWith(1_766_300_000_000);
      expect(getByText(i18n.t('ui.backupSince.saveError'))).toBeTruthy();
    });
    expect(getByRole('radio', { name: i18n.t('ui.backupSince.allItems') }).props.accessibilityState).toMatchObject({ checked: true });
    jest.restoreAllMocks();
  });

  it('renders BackupSinceCard on SourcePage with loaded cutoff timestamp', async () => {
    nativeRuntime.loadBackupSince.mockResolvedValueOnce(1_766_000_000_000);
    const { getByRole, getByText } = await render(<SourceHarness />);
    await waitFor(() => {
      expect(getByRole('radio', { name: i18n.t('ui.backupSince.fromNowOn') }).props.accessibilityState).toMatchObject({ checked: true });
      expect(getByText(i18n.t('ui.backupSince.reversibleNote'))).toBeTruthy();
    });
  });
});
