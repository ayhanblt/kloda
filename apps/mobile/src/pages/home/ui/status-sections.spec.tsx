import { render } from '@testing-library/react-native';

import { i18n } from '../../../shared/i18n';
import { ConfiguredHomeSection, type StatusTarget } from './status-sections';

describe('ConfiguredHomeSection', () => {
  afterEach(async () => {
    await i18n.changeLanguage('tr');
  });

  const targets: StatusTarget[] = [
    { id: 'pc-1', label: 'Ayhan Mac mini', kind: 'pc', state: 'safe', page: 'computer' },
    { id: 'dbx-1', label: 'Dropbox', kind: 'cloud', provider: 'dropbox', state: 'safe', page: 'connections' },
    { id: 'dav-1', label: 'WebDAV', kind: 'nas', provider: 'webdav', state: 'safe', page: 'storage' },
  ];

  it.each(['tr', 'en', 'de'])('distinguishes PC integrity label from cloud/NAS transferred label in %s', async (locale) => {
    await i18n.changeLanguage(locale);
    const surface = await render(
      <ConfiguredHomeSection state="safe" targets={targets} navigate={jest.fn()} />,
    );
    expect(surface.getByText('Ayhan Mac mini')).toBeTruthy();
    expect(surface.getByText(i18n.t('statusUi.states.safePc'))).toBeTruthy();
    expect(surface.getAllByText(i18n.t('statusUi.states.safeRemote'))).toHaveLength(2);
    expect(surface.queryByText(/statusUi\.states\./)).toBeNull();
    await surface.unmount();
  });

  it.each(['tr', 'en', 'de'])('renders revoked banner and target label in %s', async (locale) => {
    await i18n.changeLanguage(locale);
    const revokedTargets: StatusTarget[] = [
      { id: 'pc-1', label: 'Ayhan Mac mini', kind: 'pc', state: 'revoked', page: 'computer' },
    ];
    const surface = await render(
      <ConfiguredHomeSection
        state="error"
        targets={revokedTargets}
        pcRevoked={{ name: 'Ayhan Mac mini' }}
        navigate={jest.fn()}
      />,
    );
    expect(surface.getByText(i18n.t('statusUi.revokedTitle', { name: 'Ayhan Mac mini' }))).toBeTruthy();
    expect(surface.getByText(i18n.t('statusUi.revokedBody'))).toBeTruthy();
    expect(surface.getByText(i18n.t('statusUi.states.revoked'))).toBeTruthy();
    expect(surface.queryByText(i18n.t('statusUi.lines.error'))).toBeNull();
    await surface.unmount();
  });

  it('keeps generic error banner when a non-PC target also has an error', async () => {
    const mixedTargets: StatusTarget[] = [
      { id: 'pc-1', label: 'Ayhan Mac mini', kind: 'pc', state: 'revoked', page: 'computer' },
      { id: 'dav-1', label: 'WebDAV', kind: 'nas', provider: 'webdav', state: 'error', page: 'storage' },
    ];
    const surface = await render(
      <ConfiguredHomeSection
        state="error"
        targets={mixedTargets}
        pcRevoked={{ name: 'Ayhan Mac mini' }}
        navigate={jest.fn()}
      />,
    );
    expect(surface.getByText(i18n.t('statusUi.revokedTitle', { name: 'Ayhan Mac mini' }))).toBeTruthy();
    expect(surface.getByText(i18n.t('statusUi.lines.error'))).toBeTruthy();
    await surface.unmount();
  });
});
