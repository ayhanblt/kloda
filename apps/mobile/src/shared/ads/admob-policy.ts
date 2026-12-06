export type AdTrigger =
  | 'manual_backup_complete'
  | 'destination_setup_complete'
  | 'restore_complete';

export const AD_COOLDOWN_MS = 12 * 60 * 1000; // 12 minutes between interstitials
export const AD_DAILY_CAP = 3; // Max 3 interstitials per day

export const FORBIDDEN_AD_ROUTES = new Set([
  'intro',
  'welcome',
  'recovery',
  'computer',
  'pairing',
]);

export interface AdPolicyState {
  firstCompleted: boolean;
  lastShownAtMs: number;
  dailyDate: string;
  dailyCount: number;
}

export interface AdEligibilityInput {
  state: AdPolicyState;
  nowMs: number;
  isForeground: boolean;
  isBackupActive: boolean;
  currentRoute: string;
  adLoaded: boolean;
}

export function localDateKey(nowMs: number): string {
  const d = new Date(nowMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function initialAdPolicyState(nowMs = Date.now()): AdPolicyState {
  return {
    firstCompleted: false,
    lastShownAtMs: 0,
    dailyDate: localDateKey(nowMs),
    dailyCount: 0,
  };
}

export function canShowInterstitial(input: AdEligibilityInput): boolean {
  const { state, nowMs, isForeground, isBackupActive, currentRoute, adLoaded } = input;
  if (!state.firstCompleted) return false;
  if (!isForeground) return false;
  if (isBackupActive) return false;
  if (FORBIDDEN_AD_ROUTES.has(currentRoute)) return false;
  if (!adLoaded) return false;

  if (state.lastShownAtMs > 0 && nowMs - state.lastShownAtMs < AD_COOLDOWN_MS) {
    return false;
  }

  const today = localDateKey(nowMs);
  const countToday = state.dailyDate === today ? state.dailyCount : 0;
  if (countToday >= AD_DAILY_CAP) {
    return false;
  }

  return true;
}

export function recordInterstitialShown(state: AdPolicyState, nowMs: number): AdPolicyState {
  const today = localDateKey(nowMs);
  const previousCount = state.dailyDate === today ? state.dailyCount : 0;
  return {
    ...state,
    lastShownAtMs: nowMs,
    dailyDate: today,
    dailyCount: previousCount + 1,
  };
}
