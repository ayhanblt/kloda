import { Platform } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import { LimitedPhotoNotice } from './limited-photo-notice';
import { i18n } from '../i18n';

afterEach(() => { jest.restoreAllMocks(); });

it('shows limited access notice and manage button on iOS', async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  const onManage = jest.fn();
  const surface = await render(<LimitedPhotoNotice compact onManage={onManage} />);
  expect(surface.getByText(i18n.t('ui.sources.limitedAccessNotice'))).toBeTruthy();
  await fireEvent.press(surface.getByRole('button', { name: i18n.t('ui.sources.manageLimitedPhotos') }));
  expect(onManage).toHaveBeenCalledTimes(1);
});

it('hides iOS manage picker button on Android', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  const surface = await render(<LimitedPhotoNotice compact onManage={jest.fn()} />);
  expect(surface.getByText(i18n.t('ui.sources.limitedAccessNotice'))).toBeTruthy();
  expect(surface.queryByRole('button', { name: i18n.t('ui.sources.manageLimitedPhotos') })).toBeNull();
});
