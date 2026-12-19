require('react-native-reanimated').setUpTests();

jest.mock('react-native-google-mobile-ads', () => ({
  __esModule: true,
  default: () => ({
    initialize: jest.fn().mockResolvedValue([]),
  }),
  InterstitialAd: {
    createForAdRequest: jest.fn(() => ({
      addAdEventListener: jest.fn(() => jest.fn()),
      load: jest.fn(),
      show: jest.fn().mockResolvedValue(undefined),
      loaded: false,
    })),
  },
  AdEventType: { LOADED: 'loaded', CLOSED: 'closed', ERROR: 'error' },
  AdsConsent: {
    requestInfoUpdate: jest.fn().mockResolvedValue({ status: 'NOT_REQUIRED' }),
    loadAndShowConsentFormIfRequired: jest.fn().mockResolvedValue({ status: 'NOT_REQUIRED' }),
  },
  TestIds: { INTERSTITIAL: 'ca-app-pub-3940256099942544/1033173712' },
}));

jest.mock('@shopify/flash-list', () => {
  const { FlatList } = require('react-native');
  return { FlashList: FlatList };
});

jest.mock('expo-image', () => {
  const { Image } = require('react-native');
  return { Image };
});
