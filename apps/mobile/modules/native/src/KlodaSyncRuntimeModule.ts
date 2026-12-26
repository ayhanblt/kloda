import { NativeModule, requireNativeModule } from 'expo';

export type NativeSourceKind = 'directory' | 'photos';

export type DirectoryShortcutPreset = 'documents' | 'whatsapp' | 'dcim' | 'custom';

export interface NativeDirectoryEntry {
  name: string;
  relativePath: string;
  isDirectory: boolean;
  sizeBytes: number;
  lastModified: number;
  mimeType: string;
}

export interface NativeDirectorySummary {
  itemCount: number;
  totalBytes: number;
  truncated: boolean;
}

export interface NativeDirectorySource {
  displayName: string;
  id: string;
  kind: NativeSourceKind;
  reference: string;
}

export interface NativePhotoSource {
  displayName: string;
  id: string;
  kind: NativeSourceKind;
  reference: string;
}

export interface NativePhotoAlbum {
  coverAssetId?: string;
  displayName: string;
  id: string;
  itemCount?: number;
  latestModified?: number;
  relativePath?: string;
  totalBytes?: number;
}

export interface NativeAlbumPreviewItem {
  created?: number;
  height: number;
  id: string;
  name: string;
  video: boolean;
  width: number;
}

export interface NativeAlbumPreviewPage {
  hasMore: boolean;
  items: NativeAlbumPreviewItem[];
}

export interface NativeSourceAccess {
  accessible: boolean;
  id: string;
}

export interface NativeSourceJobPreparation {
  queuedFiles: number;
  scannedSources: number;
}

export interface NativeSchedule {
  backupMode?: 'live' | 'scheduled';
  intervalHours: 12 | 24;
  localTime: string;
}

export interface NativeStorageConfig {
  endpoint: string;
  targetPath: string;
  username: string;
}

declare class KlodaSyncRuntimeModule extends NativeModule<{}> {
  loadDirectorySources(): Promise<NativeDirectorySource[]>;
  galleryPage(source: string, offset: number): Promise<unknown>;
  galleryPreview(source: string, asset: string, detail: boolean): Promise<string | null>;
  galleryHistory(source: string, asset: string): Promise<unknown>;
  loadPhotoSources(): Promise<NativePhotoSource[]>;
  loadSchedule(): Promise<NativeSchedule>;
  loadStorageConfig(): Promise<NativeStorageConfig | null>;
  pickDirectory(request: string, initialFolder?: string | null): Promise<NativeDirectorySource | null>;
  listDirectory?(sourceId: string, relativePath: string): Promise<NativeDirectoryEntry[]>;
  getDirectorySummary?(sourceId: string, relativePath: string): Promise<NativeDirectorySummary>;
  getDirectoryExclusions?(sourceId: string): Promise<string[]>;
  setDirectoryExclusions?(sourceId: string, exclusions: string[]): Promise<void>;
  prepareSourceJobs(): Promise<NativeSourceJobPreparation>;
  removeDirectorySource(id: string): Promise<void>;
  removePhotoSource(id: string): Promise<void>;
  loadPhotoAlbums(): Promise<NativePhotoAlbum[]>;
  listMediaBuckets?(): Promise<NativePhotoAlbum[]>;
  albumCoverPreview?(albumId: string): Promise<string | null>;
  albumPreviewPage?(albumId: string, offset: number): Promise<NativeAlbumPreviewPage>;
  albumPreviewThumb?(albumId: string, assetId: string): Promise<string | null>;
  validateDirectorySources(): Promise<NativeSourceAccess[]>;
  selectPhotoAlbum(id: string): Promise<NativePhotoSource | null>;
  selectPhotoLibrary(): Promise<NativePhotoSource | null>;
  getPhotoPermissionStatus?(): Promise<'granted' | 'limited' | 'denied' | 'undetermined'>;
  presentLimitedPhotoPicker?(): Promise<boolean>;
  saveSchedule(intervalHours: 12 | 24, localTime: string): Promise<void>;
  saveLiveSchedule?(): Promise<void>;
  saveStorageConfig(endpoint: string, targetPath: string, username: string): Promise<void>;
  loadCellularBackup?(): Promise<boolean>;
  saveCellularBackup?(enabled: boolean): Promise<void>;
  loadBackupSince?(): Promise<number | null>;
  saveBackupSince?(epochMs: number | null): Promise<void>;
}

export default requireNativeModule<KlodaSyncRuntimeModule>('KlodaSyncRuntime');
