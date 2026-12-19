import { requireOptionalNativeModule } from 'expo';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { NativeDirectoryEntry } from '../../../../modules/native/src/KlodaSyncRuntimeModule';

export type ExplorerSortBy = 'name' | 'date' | 'size';
export type ExplorerSortDir = 'asc' | 'desc';
export type ExplorerViewMode = 'list' | 'grid';

export interface ExplorerCrumb {
  label: string;
  relativePath: string;
}

interface DirectoryExplorerNative {
  listDirectory?(sourceId: string, relativePath: string): Promise<NativeDirectoryEntry[]>;
}

const runtime = requireOptionalNativeModule<DirectoryExplorerNative>('KlodaSyncRuntime');

export function isPathExcluded(relativePath: string, exclusions: string[]): boolean {
  const normalized = relativePath.replace(/^\/+|\/+$/g, '');
  if (!normalized) return false;
  return exclusions.some((raw) => {
    const rule = raw.replace(/^\/+|\/+$/g, '');
    return rule === normalized || normalized.startsWith(`${rule}/`);
  });
}

export function isDirectlyExcluded(relativePath: string, exclusions: string[]): boolean {
  const normalized = relativePath.replace(/^\/+|\/+$/g, '');
  return exclusions.some((raw) => raw.replace(/^\/+|\/+$/g, '') === normalized);
}

export function useDirectoryExplorer({
  sourceId,
  exclusions,
  onToggleExclusion,
}: {
  sourceId: string | null;
  exclusions: string[];
  onToggleExclusion: (sourceId: string, relativePath: string) => void;
}) {
  const [pathStack, setPathStack] = useState<ExplorerCrumb[]>([]);
  const [entries, setEntries] = useState<NativeDirectoryEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<ExplorerSortBy>('name');
  const [sortDir, setSortDir] = useState<ExplorerSortDir>('asc');
  const [viewMode, setViewMode] = useState<ExplorerViewMode>('list');
  const requestIdRef = useRef(0);

  const currentPath = pathStack.length > 0 ? pathStack[pathStack.length - 1].relativePath : '';

  useEffect(() => {
    setPathStack([]);
    setSearchQuery('');
    setEntries([]);
  }, [sourceId]);

  useEffect(() => {
    if (!sourceId || !runtime?.listDirectory) {
      setEntries([]);
      setLoading(false);
      return;
    }
    const requestId = ++requestIdRef.current;
    setLoading(true);
    void runtime.listDirectory(sourceId, currentPath)
      .then((list) => {
        if (requestIdRef.current === requestId) setEntries(list);
      })
      .catch((err) => {
        if (__DEV__) console.warn('[directory-explorer] listDirectory failed:', sourceId, currentPath, err);
        if (requestIdRef.current === requestId) setEntries([]);
      })
      .finally(() => {
        if (requestIdRef.current === requestId) setLoading(false);
      });
  }, [sourceId, currentPath]);

  const openFolder = useCallback((entry: NativeDirectoryEntry) => {
    if (!entry.isDirectory) return;
    setPathStack((prev) => [...prev, { label: entry.name, relativePath: entry.relativePath }]);
    setSearchQuery('');
  }, []);

  const navigateToCrumb = useCallback((index: number) => {
    setPathStack((prev) => (index < 0 ? [] : prev.slice(0, index + 1)));
    setSearchQuery('');
  }, []);

  const toggleSort = useCallback((field: ExplorerSortBy) => {
    setSortBy((prevField) => {
      if (prevField === field) {
        setSortDir((prevDir) => (prevDir === 'asc' ? 'desc' : 'asc'));
        return prevField;
      }
      setSortDir(field === 'name' ? 'asc' : 'desc');
      return field;
    });
  }, []);

  const toggleExclude = useCallback((relativePath: string) => {
    if (!sourceId) return;
    onToggleExclusion(sourceId, relativePath);
  }, [sourceId, onToggleExclusion]);

  const visibleEntries = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const filtered = query
      ? entries.filter((entry) => entry.name.toLowerCase().includes(query))
      : entries;
    const factor = sortDir === 'asc' ? 1 : -1;
    return [...filtered].sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      if (sortBy === 'size') return (a.sizeBytes - b.sizeBytes) * factor;
      if (sortBy === 'date') return (a.lastModified - b.lastModified) * factor;
      return a.name.localeCompare(b.name) * factor;
    });
  }, [entries, searchQuery, sortBy, sortDir]);

  const checkExcluded = useCallback((relativePath: string) => isPathExcluded(relativePath, exclusions), [exclusions]);
  const checkDirectlyExcluded = useCallback((relativePath: string) => isDirectlyExcluded(relativePath, exclusions), [exclusions]);

  return {
    pathStack,
    currentPath,
    entries: visibleEntries,
    totalEntries: entries.length,
    loading,
    searchQuery,
    setSearchQuery,
    sortBy,
    sortDir,
    toggleSort,
    viewMode,
    setViewMode,
    openFolder,
    navigateToCrumb,
    toggleExclude,
    isExcluded: checkExcluded,
    isDirectlyExcluded: checkDirectlyExcluded,
    canBrowse: !!runtime?.listDirectory,
  };
}
