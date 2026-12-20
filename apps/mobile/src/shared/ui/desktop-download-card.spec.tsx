import { fireEvent, render } from '@testing-library/react-native';
import { Linking, Share } from 'react-native';

import { LEGAL_URLS } from '../config/legal';
import { i18n } from '../i18n';
import { DesktopDownloadCard } from './desktop-download-card';

describe('DesktopDownloadCard', () => {
  afterEach(async () => {
    jest.restoreAllMocks();
    await i18n.changeLanguage('tr');
  });

  it('shares and opens the kloda.app download URL', async () => {
    const shareSpy = jest.spyOn(Share, 'share').mockResolvedValue({ action: Share.sharedAction });
    const openSpy = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);

    const surface = await render(<DesktopDownloadCard />);
    expect(surface.getByText(i18n.t('desktopDownload.title'))).toBeTruthy();

    await fireEvent.press(surface.getByText(i18n.t('desktopDownload.share')));
    expect(shareSpy).toHaveBeenCalledWith({
      message: i18n.t('desktopDownload.shareMessage', { url: LEGAL_URLS.download }),
      url: LEGAL_URLS.download,
    });

    await fireEvent.press(surface.getByText(i18n.t('desktopDownload.open')));
    expect(openSpy).toHaveBeenCalledWith(LEGAL_URLS.download);
    await surface.unmount();
  });

  it.each(['tr', 'en', 'de'])('renders translated copy in %s without raw keys', async (locale) => {
    await i18n.changeLanguage(locale);
    const surface = await render(<DesktopDownloadCard />);
    expect(surface.getByText(i18n.t('desktopDownload.title'))).toBeTruthy();
    expect(surface.getByText(i18n.t('desktopDownload.share'))).toBeTruthy();
    expect(surface.getByText(i18n.t('desktopDownload.open'))).toBeTruthy();
    expect(surface.queryByText(/desktopDownload\./)).toBeNull();
    await surface.unmount();
  });
});
