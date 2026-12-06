import {
  AD_COOLDOWN_MS,
  AD_DAILY_CAP,
  canShowInterstitial,
  FORBIDDEN_AD_ROUTES,
  initialAdPolicyState,
  localDateKey,
  recordInterstitialShown,
} from './admob-policy';

describe('admob-policy', () => {
  const baseNow = new Date(2026, 11, 6, 12, 0, 0).getTime();

  it('blocks ads until first pairing/backup is completed', () => {
    const state = initialAdPolicyState(baseNow);
    expect(canShowInterstitial({
      state,
      nowMs: baseNow,
      isForeground: true,
      isBackupActive: false,
      currentRoute: 'home',
      adLoaded: true,
    })).toBe(false);
  });

  it('blocks ads in background, during active backup, on forbidden routes, or when not loaded', () => {
    const state = { ...initialAdPolicyState(baseNow), firstCompleted: true };
    expect(canShowInterstitial({ state, nowMs: baseNow, isForeground: false, isBackupActive: false, currentRoute: 'home', adLoaded: true })).toBe(false);
    expect(canShowInterstitial({ state, nowMs: baseNow, isForeground: true, isBackupActive: true, currentRoute: 'home', adLoaded: true })).toBe(false);
    expect(canShowInterstitial({ state, nowMs: baseNow, isForeground: true, isBackupActive: false, currentRoute: 'home', adLoaded: false })).toBe(false);
    for (const route of FORBIDDEN_AD_ROUTES) {
      expect(canShowInterstitial({ state, nowMs: baseNow, isForeground: true, isBackupActive: false, currentRoute: route, adLoaded: true })).toBe(false);
    }
  });

  it('enforces 12-minute cooldown and 3/day daily cap', () => {
    let state = { ...initialAdPolicyState(baseNow), firstCompleted: true };
    expect(canShowInterstitial({ state, nowMs: baseNow, isForeground: true, isBackupActive: false, currentRoute: 'home', adLoaded: true })).toBe(true);

    state = recordInterstitialShown(state, baseNow);
    // Inside cooldown -> blocked
    expect(canShowInterstitial({ state, nowMs: baseNow + AD_COOLDOWN_MS - 1000, isForeground: true, isBackupActive: false, currentRoute: 'home', adLoaded: true })).toBe(false);
    // After cooldown -> allowed
    const t2 = baseNow + AD_COOLDOWN_MS + 1000;
    expect(canShowInterstitial({ state, nowMs: t2, isForeground: true, isBackupActive: false, currentRoute: 'connections', adLoaded: true })).toBe(true);
    state = recordInterstitialShown(state, t2);

    const t3 = t2 + AD_COOLDOWN_MS + 1000;
    state = recordInterstitialShown(state, t3);
    expect(state.dailyCount).toBe(AD_DAILY_CAP);

    // 4th ad same day -> blocked even after cooldown
    const t4 = t3 + AD_COOLDOWN_MS + 1000;
    expect(localDateKey(t4)).toBe(localDateKey(baseNow));
    expect(canShowInterstitial({ state, nowMs: t4, isForeground: true, isBackupActive: false, currentRoute: 'activity', adLoaded: true })).toBe(false);

    // Next day -> allowed again
    const nextDay = baseNow + 24 * 60 * 60 * 1000;
    expect(canShowInterstitial({ state, nowMs: nextDay, isForeground: true, isBackupActive: false, currentRoute: 'home', adLoaded: true })).toBe(true);
  });
});
