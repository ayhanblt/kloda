import { requireOptionalNativeModule } from 'expo';

interface NativeNetworkPolicy {
  loadCellularBackup?(): Promise<boolean>;
  saveCellularBackup?(enabled: boolean): Promise<void>;
  loadRemotePcAccess?(): Promise<boolean>;
  saveRemotePcAccess?(enabled: boolean): Promise<void>;
}

function runtime(): NativeNetworkPolicy | null {
  return requireOptionalNativeModule<NativeNetworkPolicy>('KlodaSyncRuntime');
}

/** Loads the unified mobile-data backup preference (defaults to false / Wi-Fi-only). */
export async function loadCellularBackup(): Promise<boolean> {
  const native = runtime();
  if (!native || typeof native.loadCellularBackup !== 'function') return false;
  try {
    return (await native.loadCellularBackup()) === true;
  } catch {
    return false;
  }
}

/** Persists the unified mobile-data backup preference across Remote PC, WebDAV, and cloud targets. */
export async function saveCellularBackup(enabled: boolean): Promise<void> {
  const native = runtime();
  if (!native || typeof native.saveCellularBackup !== 'function') return;
  await native.saveCellularBackup(Boolean(enabled));
}

/** Loads whether Remote PC Access (Cloudflare / TURN signaling) is enabled (defaults to true). */
export async function loadRemotePcAccess(): Promise<boolean> {
  const native = runtime();
  if (!native || typeof native.loadRemotePcAccess !== 'function') return true;
  try {
    return (await native.loadRemotePcAccess()) !== false;
  } catch {
    return true;
  }
}

/** Persists whether Remote PC Access (Cloudflare / TURN signaling) is enabled. */
export async function saveRemotePcAccess(enabled: boolean): Promise<void> {
  const native = runtime();
  if (!native || typeof native.saveRemotePcAccess !== 'function') return;
  await native.saveRemotePcAccess(Boolean(enabled));
}
