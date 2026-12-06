import * as SecureStore from 'expo-secure-store';
import { AppState, Platform } from 'react-native';
import mobileAds, { AdEventType, AdsConsent, InterstitialAd, TestIds } from 'react-native-google-mobile-ads';
import {
  canShowInterstitial,
  initialAdPolicyState,
  recordInterstitialShown,
  type AdPolicyState,
  type AdTrigger,
} from './admob-policy';

const POLICY_STORAGE_KEY = 'kloda.ads.policy.v1';

const INTERSTITIAL_UNIT_ID = Platform.select({
  android: process.env.EXPO_PUBLIC_ADMOB_ANDROID_INTERSTITIAL_ID || TestIds.INTERSTITIAL,
  ios: process.env.EXPO_PUBLIC_ADMOB_IOS_INTERSTITIAL_ID || TestIds.INTERSTITIAL,
  default: TestIds.INTERSTITIAL,
});

let cachedState: AdPolicyState = initialAdPolicyState();
let hydrated = false;
let initialized = false;
let adLoaded = false;
let interstitial: ReturnType<typeof InterstitialAd.createForAdRequest> | null = null;
let currentRouteName = 'home';
let backupActiveFlag = false;

async function hydratePolicy(): Promise<AdPolicyState> {
  if (hydrated) return cachedState;
  hydrated = true;
  try {
    const raw = await SecureStore.getItemAsync(POLICY_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AdPolicyState>;
      cachedState = {
        firstCompleted: parsed.firstCompleted === true,
        lastShownAtMs: typeof parsed.lastShownAtMs === 'number' ? parsed.lastShownAtMs : 0,
        dailyDate: typeof parsed.dailyDate === 'string' ? parsed.dailyDate : cachedState.dailyDate,
        dailyCount: typeof parsed.dailyCount === 'number' ? parsed.dailyCount : 0,
      };
    }
  } catch {
    // Ignore storage read failures; fail-safe to in-memory state.
  }
  return cachedState;
}

async function persistPolicy(next: AdPolicyState): Promise<void> {
  cachedState = next;
  try {
    await SecureStore.setItemAsync(POLICY_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Non-fatal.
  }
}

export function updateAdRouteContext(route: string): void {
  currentRouteName = route;
}

export function updateAdBackupActive(active: boolean): void {
  backupActiveFlag = active;
}

export async function markFirstBackupOrPairingCompleted(): Promise<void> {
  const state = await hydratePolicy();
  if (!state.firstCompleted) {
    await persistPolicy({ ...state, firstCompleted: true });
  }
  void initializeInterstitialAds();
}

function loadNextInterstitial(): void {
  if (!interstitial) return;
  adLoaded = false;
  try {
    interstitial.load();
  } catch {
    adLoaded = false;
  }
}

export async function initializeInterstitialAds(): Promise<void> {
  if (initialized) return;
  initialized = true;
  try {
    await hydratePolicy();
    try {
      await AdsConsent.requestInfoUpdate();
      await AdsConsent.loadAndShowConsentFormIfRequired();
    } catch {
      // Consent form unavailable (e.g. offline/test); SDK falls back safely.
    }
    await mobileAds().initialize();
    const ad = InterstitialAd.createForAdRequest(INTERSTITIAL_UNIT_ID, {
      requestNonPersonalizedAdsOnly: false,
    });
    ad.addAdEventListener(AdEventType.LOADED, () => {
      adLoaded = true;
    });
    ad.addAdEventListener(AdEventType.CLOSED, () => {
      adLoaded = false;
      loadNextInterstitial();
    });
    ad.addAdEventListener(AdEventType.ERROR, () => {
      adLoaded = false;
    });
    interstitial = ad;
    loadNextInterstitial();
  } catch {
    adLoaded = false;
  }
}

export async function maybeShowInterstitial(trigger: AdTrigger): Promise<boolean> {
  void trigger;
  try {
    const state = await hydratePolicy();
    const nowMs = Date.now();
    const eligible = canShowInterstitial({
      state,
      nowMs,
      isForeground: AppState.currentState === 'active',
      isBackupActive: backupActiveFlag,
      currentRoute: currentRouteName,
      adLoaded: adLoaded && interstitial !== null,
    });
    if (!eligible || !interstitial) {
      if (!adLoaded && interstitial) loadNextInterstitial();
      return false;
    }
    adLoaded = false;
    await interstitial.show();
    await persistPolicy(recordInterstitialShown(state, nowMs));
    return true;
  } catch {
    return false;
  }
}
