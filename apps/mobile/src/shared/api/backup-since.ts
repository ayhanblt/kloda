import { requireOptionalNativeModule } from 'expo';

interface NativeBackupSinceRuntime {
  loadBackupSince?(): Promise<number | null>;
  saveBackupSince?(epochMs: number | null): Promise<void>;
}

function runtime(): NativeBackupSinceRuntime | null {
  return requireOptionalNativeModule<NativeBackupSinceRuntime>('KlodaSyncRuntime');
}

/** Loads the optional backup cutoff timestamp (epoch ms), or null when all items are backed up. */
export async function loadBackupSince(): Promise<number | null> {
  const native = runtime();
  if (!native || typeof native.loadBackupSince !== 'function') return null;
  try {
    const value = await native.loadBackupSince();
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : null;
  } catch (err) {
    if (__DEV__) console.warn('[backup-since] loadBackupSince failed:', err);
    return null;
  }
}

/** Persists the backup cutoff timestamp (epoch ms) or clears it when null. */
export async function saveBackupSince(epochMs: number | null): Promise<void> {
  const native = runtime();
  if (!native || typeof native.saveBackupSince !== 'function') return;
  const normalized = epochMs === null ? null : Math.trunc(epochMs);
  await native.saveBackupSince(normalized);
}
