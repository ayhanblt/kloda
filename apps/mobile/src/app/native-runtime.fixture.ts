import { jest } from '@jest/globals';

const mockRuntime = {
  loadSchedule: jest.fn<() => Promise<{ intervalHours: 12 | 24; localTime: string; backupMode?: 'live' | 'scheduled' }>>().mockResolvedValue({ intervalHours: 12, localTime: '12:00' }),
  loadDirectorySources: jest.fn<() => Promise<{ id: string; kind: string; displayName: string }[]>>().mockResolvedValue([]),
  pickDirectory: jest.fn<(request: string, initialFolder?: string) => Promise<{ id: string; kind: string; displayName: string; reference: string } | null>>().mockResolvedValue(null),
  listDirectory: jest.fn<(sourceId: string, relativePath: string) => Promise<unknown[]>>().mockResolvedValue([]),
  getDirectorySummary: jest.fn<(sourceId: string) => Promise<{ itemCount: number; totalBytes: number; truncated: boolean }>>().mockResolvedValue({ itemCount: 0, totalBytes: 0, truncated: false }),
  getDirectoryExclusions: jest.fn<(sourceId: string) => Promise<string[]>>().mockResolvedValue([]),
  setDirectoryExclusions: jest.fn<(sourceId: string, exclusions: string[]) => Promise<void>>().mockResolvedValue(undefined),
  galleryPage: jest.fn<() => Promise<unknown>>().mockResolvedValue({ permission: 'denied', items: [], hasMore: false }),
  galleryPreview: jest.fn<() => Promise<unknown>>().mockResolvedValue(null),
  galleryHistory: jest.fn<() => Promise<unknown>>().mockResolvedValue([]),
  loadPhotoSources: jest.fn<() => Promise<unknown[]>>().mockResolvedValue([]),
  selectPhotoLibrary: jest.fn<() => Promise<{ id: string; kind: string; displayName: string; reference: string } | null>>().mockResolvedValue(null),
  loadPhotoAlbums: jest.fn<() => Promise<{ id: string; displayName: string }[]>>().mockResolvedValue([]),
  listMediaBuckets: jest.fn<() => Promise<unknown[]>>().mockResolvedValue([]),
  albumCoverPreview: jest.fn<(albumId: string, coverAssetId?: string) => Promise<string | null>>().mockResolvedValue(null),
  albumPreviewPage: jest.fn<(albumId: string, offset: number, limit?: number) => Promise<{ items: unknown[]; hasMore: boolean }>>().mockResolvedValue({ items: [], hasMore: false }),
  albumPreviewThumb: jest.fn<(albumId: string, assetId: string) => Promise<string | null>>().mockResolvedValue(null),
  selectPhotoAlbum: jest.fn<() => Promise<{ id: string; kind: string; displayName: string; reference: string } | null>>().mockResolvedValue(null),
  removePhotoSource: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
  loadStorageConfig: jest.fn<() => Promise<null>>().mockResolvedValue(null),
  validateDirectorySources: jest.fn<() => Promise<unknown[]>>().mockResolvedValue([]),
  saveSchedule: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
  saveLiveSchedule: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
  loadBackupSince: jest.fn<() => Promise<number | null>>().mockResolvedValue(null),
  saveBackupSince: jest.fn<(epochMs: number | null) => Promise<void>>().mockResolvedValue(undefined),
  saveStorageConfig: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
};
export const nativeRuntime = mockRuntime;
const mockBackup = { webDavStatus: jest.fn<() => Promise<unknown>>().mockResolvedValue({ configured: false, enabled: false, running: false }) };
export const nativeBackup = mockBackup;
jest.mock('expo', () => ({
  ...jest.requireActual<object>('expo'),
  requireOptionalNativeModule: (name: string) => name === 'KlodaSyncRuntime' ? mockRuntime : name === 'KlodaBackup' ? mockBackup : null,
}));

export function restoreNativeRuntime(): void {
  jest.unmock('expo');
}
