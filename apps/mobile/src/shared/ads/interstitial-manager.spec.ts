import { InterstitialAd } from 'react-native-google-mobile-ads';
import { initializeInterstitialAds } from './interstitial-manager';

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
}));

describe('interstitial-manager', () => {
  it('requests non-personalized ads only when initializing interstitials', async () => {
    await initializeInterstitialAds();
    expect(InterstitialAd.createForAdRequest).toHaveBeenCalledWith(
      expect.any(String),
      { requestNonPersonalizedAdsOnly: true },
    );
  });
});
