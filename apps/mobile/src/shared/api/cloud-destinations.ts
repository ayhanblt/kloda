import { requireOptionalNativeModule } from 'expo';
import { hiddenDestinationProviders } from '@kloda/sync-core';

// Step18A/4 (ADR0027) and 18B/1 (ADR0028): saved DAV and OAuth destinations. Saving is not enabling (ADR0023); an enabled
// DAV destination gets its own queue plan (18A/3). OAuth destinations cannot be enabled until their upload adapters exist.
// For an OAuth destination `username` carries the provider's account ID and `endpoint` the fixed API origin;
// `accountLabel` is the display-only email or name (ADR0028), absent until native has read it once.
export const cloudProviders = ['webdav', 'nextcloud', 'cloudme', 'kolab-now', 'dropbox', 'onedrive', 'yandex', 'google-drive'] as const;
export const oauthProviders = ['dropbox', 'onedrive', 'yandex', 'google-drive'] as const;
export type OAuthProvider = typeof oauthProviders[number];
export type CloudProvider = typeof cloudProviders[number];
export const runStates = ['running', 'waiting', 'paused', 'finished', 'needs_attention', 'exhausted'] as const;
export const countNames = ['operations', 'completedOperations', 'files', 'completedFiles', 'photos', 'completedPhotos'] as const;
export type DestinationRunCounts = Record<typeof countNames[number], string>;
export interface DestinationRun {
  state: typeof runStates[number];
  errorCode?: string;
  counts?: DestinationRunCounts;
  completedBytes?: string;
  totalBytes?: string;
}
// `run` is the latest queue run of an added DAV destination (18A/4c); the original WebDAV run stays in KlodaBackup.
export interface CloudDestination { targetId: string; provider: CloudProvider; endpoint: string; targetPath: string; username: string; accountLabel?: string; enabled: boolean; run?: DestinationRun }
interface NativeCloud {
  destinations(): Promise<unknown>;
  signInNextcloud(server: string, folder: string): Promise<unknown>;
  signInOAuth(provider: OAuthProvider, folder: string): Promise<unknown>;
  cancelSignIn(): Promise<void>;
  addKolabNow(username: string, password: string, folder: string): Promise<unknown>;
  removeDestination(targetId: string): Promise<unknown>;
  setDestinationEnabled(targetId: string, enabled: boolean): Promise<unknown>;
  runDestination(targetId: string): Promise<unknown>;
  pauseDestination(targetId: string): Promise<unknown>;
}
export const destinationLimit = 8;
export const providerLabel = (provider: CloudProvider) => `ui.providers.${provider === 'yandex' ? 'yandex-disk' : provider}`;
// What a card shows as the account: the DAV login name, or an OAuth destination's display label once native has it.
export const destinationAccount = (item: CloudDestination): string | undefined =>
  oauthProviders.includes(item.provider as OAuthProvider) ? item.accountLabel : item.username;
// ADR0027 §6: CloudMe answers only with Digest (probed 2026-11-01); no auth downgrade, so it has no add path.
export const blockedProviders: readonly CloudProvider[] = ['cloudme'];
// User decisions (2026-11-03 & 2026-11-25): hide unimplemented/post-V1 providers in V1 Connections UI.
export const hiddenProviders = hiddenDestinationProviders;
const targetPattern = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const keys = ['targetId', 'provider', 'endpoint', 'targetPath', 'username', 'enabled'];
// The providers the queue uploads to: DAV, Dropbox (18B/5), OneDrive & Yandex (V1-3). The original WebDAV
// entry is enabled from its own screen.
export const enableableProviders: readonly CloudProvider[] = ['nextcloud', 'kolab-now', 'dropbox', 'onedrive', 'yandex'];
function invalid(): never { throw new Error('outcome_unknown'); }
function native(): NativeCloud {
  const value = requireOptionalNativeModule<NativeCloud>('KlodaCloud');
  if (!value) throw new Error('native_unsupported');
  return value;
}
function text(value: unknown, max = 8192): string {
  return typeof value === 'string' && value.length > 0 && value.length <= max && !value.includes('\u0000') ? value : invalid();
}
function decimal(value: unknown): string {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,18})$/.test(value) || BigInt(value) > 9223372036854775807n) return invalid();
  return value;
}
export function parseRunBytes(row: Record<string, unknown>): { completedBytes?: string; totalBytes?: string } {
  const hasCompleted = row.completedBytes !== undefined;
  const hasTotal = row.totalBytes !== undefined;
  if (!hasCompleted && !hasTotal) return {};
  if (!hasCompleted || !hasTotal) return invalid();
  const completedBytes = decimal(row.completedBytes);
  const totalBytes = decimal(row.totalBytes);
  if (BigInt(completedBytes) > BigInt(totalBytes)) return invalid();
  return { completedBytes, totalBytes };
}
export function parseRunCounts(raw: unknown): DestinationRunCounts | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid();
  const record = raw as Record<string, unknown>;
  const entries = Object.keys(record);
  if (entries.length === 0) return undefined;
  if (entries.some((key) => !(countNames as readonly string[]).includes(key)) || countNames.some((key) => !(key in record))) return invalid();
  const counts = Object.fromEntries(countNames.map((key) => [key, decimal(record[key])])) as DestinationRunCounts;
  for (const [total, completed] of [['operations', 'completedOperations'], ['files', 'completedFiles'], ['photos', 'completedPhotos']] as const) {
    if (BigInt(counts[completed]) > BigInt(counts[total])) return invalid();
  }
  if (BigInt(counts.files) + BigInt(counts.photos) > BigInt(counts.operations)) return invalid();
  return counts;
}
export function cloudDestinationFromNative(value: unknown): CloudDestination {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const row = value as Record<string, unknown>;
  const optional = ['run', 'accountLabel'].filter((key) => key in row).length;
  if (Object.keys(row).length !== keys.length + optional || keys.some((key) => !(key in row))) return invalid();
  const provider = row.provider as CloudProvider;
  if (!cloudProviders.includes(provider)) return invalid();
  const endpoint = text(row.endpoint);
  if (!endpoint.startsWith('https://')) return invalid();
  const targetId = text(row.targetId, 43);
  if (!targetPattern.test(targetId)) return invalid();
  if (typeof row.enabled !== 'boolean' || (row.enabled && !enableableProviders.includes(provider))) return invalid();
  const targetPath = provider === 'webdav' && row.targetPath === '' ? '' : text(row.targetPath);
  const result: CloudDestination = { targetId, provider, endpoint, targetPath, username: text(row.username), enabled: row.enabled };
  if ('accountLabel' in row) {
    if (!oauthProviders.includes(provider as OAuthProvider)) return invalid();
    result.accountLabel = text(row.accountLabel, 512);
  }
  if ('run' in row) result.run = runFromNative(row.run, provider);
  return result;
}
function runFromNative(value: unknown, provider: CloudProvider): DestinationRun {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !enableableProviders.includes(provider)) return invalid();
  const row = value as Record<string, unknown>;
  const { state, errorCode } = row;
  if (!runStates.includes(state as DestinationRun['state'])) return invalid();
  const result: DestinationRun = { state: state as DestinationRun['state'] };
  if (errorCode !== undefined) result.errorCode = text(errorCode, 64);
  const counts = parseRunCounts(row.counts);
  if (counts) result.counts = counts;
  const bytes = parseRunBytes(row);
  if (bytes.completedBytes !== undefined && bytes.totalBytes !== undefined) {
    result.completedBytes = bytes.completedBytes;
    result.totalBytes = bytes.totalBytes;
  }
  return result;
}
function list(value: unknown): CloudDestination[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== 1 || !Array.isArray(row.destinations) || row.destinations.length > destinationLimit) return invalid();
  const result = row.destinations.map(cloudDestinationFromNative);
  if (new Set(result.map((item) => item.targetId)).size !== result.length) return invalid();
  return result;
}
// Same HTTPS shape the native side accepts; native validation stays authoritative.
export function validateNextcloudServer(server: string): string {
  const value = server.trim();
  if (!/^https:\/\/[^/?#@\s]+(\/[^?#\s]*)?$/i.test(value) || /(^|\/)\.\.?(\/|$)/.test(value.slice(8))) throw new Error('webdav_fields');
  return value;
}
export function validateFolder(folder: string): string {
  const parts = folder.split('/').filter(Boolean);
  if (parts.length === 0 || folder.includes('\\') || parts.some((part) => part === '.' || part === '..')) throw new Error('webdav_fields');
  return parts.join('/');
}
export function validateCredentials(username: string, password: string): [string, string] {
  const name = username.trim();
  if (!name || name.includes(':') || !password || [name, password].some((value) => value.includes('\u0000'))) throw new Error('webdav_fields');
  return [name, password];
}
export const cloudDestinations = {
  async list(): Promise<CloudDestination[]> { return list(await native().destinations()); },
  async signInNextcloud(server: string, folder: string): Promise<CloudDestination> {
    return cloudDestinationFromNative(await native().signInNextcloud(validateNextcloudServer(server), validateFolder(folder)));
  },
  async signInOAuth(provider: OAuthProvider, folder: string): Promise<CloudDestination> {
    if (!oauthProviders.includes(provider)) throw new Error('invalid_request');
    const value = cloudDestinationFromNative(await native().signInOAuth(provider, validateFolder(folder)));
    return value.provider === provider ? value : invalid();
  },
  async cancelSignIn(): Promise<void> { await native().cancelSignIn(); },
  async addKolabNow(username: string, password: string, folder: string): Promise<CloudDestination> {
    const [name, secret] = validateCredentials(username, password);
    return cloudDestinationFromNative(await native().addKolabNow(name, secret, validateFolder(folder)));
  },
  async remove(targetId: string): Promise<CloudDestination[]> {
    if (!targetPattern.test(targetId)) throw new Error('invalid_request');
    return list(await native().removeDestination(targetId));
  },
  async setEnabled(targetId: string, enabled: boolean): Promise<CloudDestination[]> {
    if (!targetPattern.test(targetId) || typeof enabled !== 'boolean') throw new Error('invalid_request');
    const value = list(await native().setDestinationEnabled(targetId, enabled));
    return value.find((item) => item.targetId === targetId)?.enabled === enabled ? value : invalid();
  },
  async runNow(targetId: string): Promise<CloudDestination[]> {
    if (!targetPattern.test(targetId)) throw new Error('invalid_request');
    return list(await native().runDestination(targetId));
  },
  async pause(targetId: string): Promise<CloudDestination[]> {
    if (!targetPattern.test(targetId)) throw new Error('invalid_request');
    return list(await native().pauseDestination(targetId));
  },
};
