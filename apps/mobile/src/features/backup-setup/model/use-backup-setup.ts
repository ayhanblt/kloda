import { requireOptionalNativeModule } from 'expo';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AppState, Platform } from 'react-native';
import type {
  DirectoryShortcutPreset,
  NativeDirectorySource,
  NativeDirectorySummary,
  NativePhotoAlbum,
  NativePhotoSource,
  NativeSchedule,
  NativeSourceAccess,
  NativeStorageConfig,
} from '../../../../modules/native/src/KlodaSyncRuntimeModule';
import { loadWebDavSettings, testAndSaveWebDavSettings } from '../../../shared/api/webdav-settings';
import { loadBackupSince, saveBackupSince } from '../../../shared/api/backup-since';
import type { MobileStorageForm } from '../../../shared/api/webdav';
import { webDavDiagnostic, type WebDavDiagnostic } from '../../../shared/api/webdav-diagnostics';

interface NativeScheduleRuntime {
  loadDirectorySources(): Promise<NativeDirectorySource[]>;
  loadPhotoSources(): Promise<NativePhotoSource[]>;
  loadSchedule(): Promise<NativeSchedule>;
  loadStorageConfig(): Promise<NativeStorageConfig | null>;
  pickDirectory(request: string, initialFolder?: string | null): Promise<NativeDirectorySource | null>;
  getDirectorySummary?(sourceId: string, relativePath: string): Promise<NativeDirectorySummary>;
  getDirectoryExclusions?(sourceId: string): Promise<string[]>;
  setDirectoryExclusions?(sourceId: string, exclusions: string[]): Promise<void>;
  loadPhotoAlbums(): Promise<NativePhotoAlbum[]>;
  listMediaBuckets?(): Promise<NativePhotoAlbum[]>;
  removeDirectorySource(id: string): Promise<void>;
  removePhotoSource(id: string): Promise<void>;
  selectPhotoAlbum(id: string): Promise<NativePhotoSource | null>;
  selectPhotoLibrary(): Promise<NativePhotoSource | null>;
  getPhotoPermissionStatus?(): Promise<'granted' | 'limited' | 'denied' | 'undetermined'>;
  presentLimitedPhotoPicker?(): Promise<boolean>;
  validateDirectorySources(): Promise<NativeSourceAccess[]>;
  saveSchedule(intervalHours: 12 | 24, localTime: string): Promise<void>;
  saveLiveSchedule?(): Promise<void>;
  saveStorageConfig(endpoint: string, targetPath: string, username: string): Promise<void>;
}

const runtime = requireOptionalNativeModule<NativeScheduleRuntime>('KlodaSyncRuntime');

export function useBackupSetup() {
  const { t } = useTranslation();
  const [backupMode, setBackupMode] = useState<'live' | 'scheduled'>('scheduled');
  const [intervalHours, setIntervalHours] = useState<12 | 24>(12);
  const [localTime, setLocalTime] = useState('12:00');
  const [backupSince, setBackupSince] = useState<number | null>(null);
  const [sources, setSources] = useState<(NativeDirectorySource | NativePhotoSource)[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [storage, setStorage] = useState<MobileStorageForm>({ endpoint: '', password: '', targetPath: 'Kloda', username: '' });
  const [photoAlbums, setPhotoAlbums] = useState<NativePhotoAlbum[]>([]);
  const [albumsLoading, setAlbumsLoading] = useState(false);
  const [photoPermission, setPhotoPermission] = useState<'granted' | 'limited' | 'denied' | 'undetermined' | null>(null);
  const [sourceAccess, setSourceAccess] = useState<Record<string, boolean>>({});
  const [folderSummaries, setFolderSummaries] = useState<Record<string, NativeDirectorySummary>>({});
  const [exclusions, setExclusions] = useState<Record<string, string[]>>({});
  const [savedStorage, setSavedStorage] = useState<Omit<MobileStorageForm, 'password'> | null>(null);
  const [storageTested, setStorageTested] = useState(false);
  const [storageWarning, setStorageWarning] = useState(false);
  // RAM-only detail of the current failed test; never reconstructed on reopen.
  const [storageDiagnostic, setStorageDiagnostic] = useState<WebDavDiagnostic | null>(null);
  const storageVersion = useRef(0);
  const testingStorage = useRef(false);
  const [storageTesting, setStorageTesting] = useState(false);
  const storageAbort = useRef<AbortController | null>(null);

  const refreshPhotoPermission = useCallback(() => {
    if (!runtime?.getPhotoPermissionStatus) return;
    void runtime.getPhotoPermissionStatus()
      .then((status) => setPhotoPermission(status))
      .catch((err) => { if (__DEV__) console.warn('[backup-setup] getPhotoPermissionStatus failed:', err); });
  }, []);

  const loadFolderMeta = useCallback((sourceId: string) => {
    if (runtime?.getDirectorySummary) {
      void runtime.getDirectorySummary(sourceId, '')
        .then((summary) => setFolderSummaries((prev) => ({ ...prev, [sourceId]: summary })))
        .catch((err) => { if (__DEV__) console.warn('[backup-setup] getDirectorySummary failed:', sourceId, err); });
    }
    if (runtime?.getDirectoryExclusions) {
      void runtime.getDirectoryExclusions(sourceId)
        .then((list) => setExclusions((prev) => ({ ...prev, [sourceId]: list })))
        .catch((err) => { if (__DEV__) console.warn('[backup-setup] getDirectoryExclusions failed:', sourceId, err); });
    }
  }, []);

  useEffect(() => {
    let alive = true;
    void loadBackupSince().then((value) => { if (alive) setBackupSince(value); });
    void runtime?.loadSchedule().then((schedule) => {
      setBackupMode(schedule.backupMode === 'live' && runtime?.saveLiveSchedule ? 'live' : 'scheduled');
      setIntervalHours(schedule.intervalHours);
      setLocalTime(schedule.localTime);
    }).catch(() => setMessage(t('onboarding.runtimeUnavailable')));
    void runtime?.loadDirectorySources().then((directorySources) => {
      setSources((currentSources) => [...currentSources, ...directorySources]);
      directorySources.forEach(({ id }) => loadFolderMeta(id));
    }).catch(() => setMessage(t('onboarding.sourceUnavailable')));
    void runtime?.loadPhotoSources?.().then((photoSources) => setSources((currentSources) => [...currentSources, ...photoSources])).catch(() => setMessage(t('onboarding.sourceUnavailable')));
    const version = storageVersion.current;
    void loadWebDavSettings().then(async (saved) => {
      const config = saved?.config ?? await runtime?.loadStorageConfig();
      if (config && version === storageVersion.current) {
        setStorage({ ...config, password: '' });
        setSavedStorage(config);
        setStorageTested(saved?.testedAt != null);
        setStorageWarning(saved?.probeWarning === true);
      }
    }).catch(() => setMessage(t('onboarding.webdavErrors.webdav_storage')));
    void runtime?.validateDirectorySources().then((access) => setSourceAccess(Object.fromEntries(access.map(({ accessible, id }) => [id, accessible])))).catch(() => setMessage(t('onboarding.sourceUnavailable')));
    refreshPhotoPermission();
    return () => { alive = false; };
  }, [refreshPhotoPermission]);

  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') refreshPhotoPermission();
      if (state !== 'active') { storageVersion.current += 1; storageAbort.current?.abort(); setStorageTested(false); setStorageDiagnostic(null); }
    });
    return () => { storageVersion.current += 1; storageAbort.current?.abort(); listener.remove(); };
  }, [refreshPhotoPermission]);

  const saveSchedule = async () => {
    if (sources.length === 0) return setMessage(t('onboarding.sourceRequired'));
    if (backupMode === 'scheduled' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(localTime)) return setMessage(t('onboarding.invalidTime'));
    if (!runtime) return setMessage(t('onboarding.runtimeUnavailable'));
    try {
      if (backupMode === 'live') {
        if (!runtime.saveLiveSchedule) throw new Error('native_unsupported');
        await runtime.saveLiveSchedule();
      } else await runtime.saveSchedule(intervalHours, localTime);
      setMessage(null);
      return true;
    } catch { setMessage(t('onboarding.saveError')); }
  };
  const sourceAction = (action: () => Promise<void>) => {
    setMessage(null);
    void action().catch(() => setMessage(t('onboarding.sourceUnavailable')));
  };
  const selectDirectory = async (preset?: DirectoryShortcutPreset) => {
    if (!runtime) return setMessage(t('onboarding.runtimeUnavailable'));
    const initialFolder = preset && preset !== 'custom' ? preset : null;
    const selected = await runtime.pickDirectory('source', initialFolder);
    if (selected) {
      setSources((currentSources) => currentSources.some(({ id }) => id === selected.id) ? currentSources : [...currentSources, selected]);
      setSourceAccess((currentAccess) => ({ ...currentAccess, [selected.id]: true }));
      loadFolderMeta(selected.id);
    }
  };

  const toggleExclusion = useCallback((sourceId: string, relativePath: string) => {
    const normalized = relativePath.replace(/^\/+|\/+$/g, '');
    if (!normalized) return;
    setExclusions((prev) => {
      const current = prev[sourceId] ?? [];
      const exists = current.some((rule) => rule.replace(/^\/+|\/+$/g, '') === normalized);
      const next = exists
        ? current.filter((rule) => rule.replace(/^\/+|\/+$/g, '') !== normalized)
        : [...current, normalized];
      if (runtime?.setDirectoryExclusions) {
        void runtime.setDirectoryExclusions(sourceId, next).catch(() => setMessage(t('onboarding.sourceUnavailable')));
      }
      return { ...prev, [sourceId]: next };
    });
  }, [t]);

  const selectPhotoLibrary = async () => {
    if (!runtime) return setMessage(t('onboarding.runtimeUnavailable'));
    const selected = await runtime.selectPhotoLibrary();
    refreshPhotoPermission();
    if (selected) setSources((currentSources) => currentSources.some(({ id }) => id === selected.id) ? currentSources : [...currentSources, selected]);
    else setMessage(t('onboarding.sourceUnavailable'));
  };

  const removeSource = async (source: NativeDirectorySource | NativePhotoSource) => {
    if (!runtime) return setMessage(t('onboarding.runtimeUnavailable'));
    if (source.kind === 'directory') await runtime.removeDirectorySource(source.id);
    else await runtime.removePhotoSource(source.id);
    setSources((currentSources) => currentSources.filter(({ id }) => id !== source.id));
    setSourceAccess((currentAccess) => {
      const remainingAccess = { ...currentAccess };
      delete remainingAccess[source.id];
      return remainingAccess;
    });
    if (source.kind === 'directory') {
      setFolderSummaries((prev) => {
        const next = { ...prev };
        delete next[source.id];
        return next;
      });
      setExclusions((prev) => {
        const next = { ...prev };
        delete next[source.id];
        return next;
      });
    }
  };

  const loadPhotoAlbums = async () => {
    if (!runtime) return setMessage(t('onboarding.runtimeUnavailable'));
    setAlbumsLoading(true);
    try {
      if (runtime.listMediaBuckets) {
        const buckets = await runtime.listMediaBuckets();
        if (buckets.length > 0) {
          setPhotoAlbums(buckets);
          return;
        }
      }
      setPhotoAlbums(await runtime.loadPhotoAlbums());
    } finally {
      refreshPhotoPermission();
      setAlbumsLoading(false);
    }
  };

  const manageLimitedPhotos = async () => {
    if (!runtime?.presentLimitedPhotoPicker) return;
    const updated = await runtime.presentLimitedPhotoPicker();
    refreshPhotoPermission();
    if (updated && photoAlbums.length > 0) await loadPhotoAlbums();
  };

  const selectPhotoAlbum = async (album: NativePhotoAlbum) => {
    if (!runtime) return setMessage(t('onboarding.runtimeUnavailable'));
    const selected = await runtime.selectPhotoAlbum(album.id);
    refreshPhotoPermission();
    if (selected) setSources((currentSources) => currentSources.some(({ id }) => id === selected.id) ? currentSources : [...currentSources, selected]);
    else setMessage(t('onboarding.sourceUnavailable'));
  };

  const editStorage = (field: keyof MobileStorageForm, value: string) => {
    storageVersion.current += 1;
    storageAbort.current?.abort();
    setStorage((current) => ({ ...current, [field]: value }));
    setStorageTested(false);
    setStorageDiagnostic(null);
    setMessage(null);
  };

  const testStorage = async () => {
    if (!runtime) return setMessage(t('onboarding.runtimeUnavailable'));
    if (testingStorage.current) return;
    testingStorage.current = true; setStorageTesting(true);
    const version = ++storageVersion.current;
    const controller = new AbortController(); storageAbort.current = controller;
    setStorageTested(false);
    setStorageDiagnostic(null);
    setMessage(null);
    try {
      const saved = await testAndSaveWebDavSettings(storage, () => version === storageVersion.current, controller.signal);
      if (version !== storageVersion.current) return;
      setStorageTested(true);
      setSavedStorage(saved.config);
    } catch (error) {
      const uncertain = error instanceof Error && ['webdav_cancelled_probe', 'webdav_probe_incomplete'].includes(error.message);
      if (uncertain) setStorageWarning(true);
      if (version === storageVersion.current) {
        setStorageTested(false);
        setStorageDiagnostic(webDavDiagnostic(error) ?? null);
        setMessage(uncertain ? null : t(`onboarding.webdavErrors.${error instanceof Error ? error.message : 'webdav_connection'}`, { defaultValue: t('onboarding.testError') }));
      }
    } finally { testingStorage.current = false; setStorageTesting(false); if (storageAbort.current === controller) storageAbort.current = null; }
  };

  const leaveStorage = () => { storageVersion.current += 1; storageAbort.current?.abort(); setStorageTested(false); setStorageDiagnostic(null); };
  const clearStorage = () => {
    storageVersion.current += 1;
    storageAbort.current?.abort();
    setStorage({ endpoint: '', targetPath: '', username: '', password: '' });
    setSavedStorage(null);
    setStorageTested(false);
    setStorageWarning(false);
    setStorageDiagnostic(null);
    setMessage(null);
  };
  const updateBackupSince = useCallback((next: number | null) => {
    const previous = backupSince;
    setBackupSince(next);
    setMessage(null);
    void saveBackupSince(next).catch((err) => {
      if (__DEV__) console.warn('[backup-setup] saveBackupSince failed:', err);
      setBackupSince(previous);
      setMessage(t('ui.backupSince.saveError'));
    });
  }, [backupSince, t]);

  return { backupMode, setBackupMode, intervalHours, setIntervalHours, localTime, setLocalTime, backupSince, updateBackupSince,
    sources, message, photoAlbums, albumsLoading, photoPermission, sourceAccess, folderSummaries, exclusions, storage, storageTested, storageWarning, storageDiagnostic, storageTesting, savedStorage,
    sourceAction, selectDirectory, toggleExclusion, selectPhotoLibrary, removeSource, loadPhotoAlbums, selectPhotoAlbum, manageLimitedPhotos,
    saveSchedule, editStorage, testStorage, leaveStorage, clearStorage,
    supportsLive: !!runtime?.saveLiveSchedule, supportsPhotos: !!runtime?.selectPhotoLibrary,
    supportsAlbums: !!(runtime?.listMediaBuckets || runtime?.loadPhotoAlbums),
    supportsDirectoryExplorer: !!runtime?.getDirectorySummary,
    supportsMediaBuckets: !!runtime?.listMediaBuckets,
    supportsLimitedPhotoPicker: Platform.OS === 'ios' && !!runtime?.presentLimitedPhotoPicker };
}
export type BackupSetupModel = ReturnType<typeof useBackupSetup>;
