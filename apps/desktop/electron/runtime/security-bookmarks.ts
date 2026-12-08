import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface BookmarkApp {
  getPath(name: 'userData'): string;
  startAccessingSecurityScopedResource?: (bookmark: string) => unknown;
}

const activeStops = new Map<string, () => void>();

function bookmarkStorePath(userDataDir: string): string {
  return join(userDataDir, 'security-bookmarks.json');
}

function readStore(filePath: string): Record<string, string> {
  if (!existsSync(filePath)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const valid: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof key === 'string' && key.length > 0 && typeof value === 'string' && value.length > 0) {
        valid[key] = value;
      }
    }
    return valid;
  } catch {
    return {};
  }
}

function writeStore(filePath: string, data: Record<string, string>): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  renameSync(tempPath, filePath);
}

function activateBookmark(targetPath: string, bookmark: string, targetApp: BookmarkApp): boolean {
  if (typeof targetApp.startAccessingSecurityScopedResource !== 'function') return false;
  const existing = activeStops.get(targetPath);
  if (existing) {
    try { existing(); } catch { /* ignore stale release */ }
    activeStops.delete(targetPath);
  }
  try {
    const stop = targetApp.startAccessingSecurityScopedResource(bookmark);
    if (typeof stop === 'function') {
      activeStops.set(targetPath, stop as () => void);
      return true;
    }
  } catch {
    // Ignore stale or invalid security-scoped bookmarks without crashing startup.
  }
  return false;
}

export function recordSecurityBookmarks(
  paths: readonly string[],
  bookmarks: readonly string[] | undefined,
  targetApp: BookmarkApp,
): void {
  if (!bookmarks || bookmarks.length === 0) return;
  const storePath = bookmarkStorePath(targetApp.getPath('userData'));
  const store = readStore(storePath);
  let changed = false;
  for (let i = 0; i < paths.length; i += 1) {
    const targetPath = paths[i];
    const bookmark = bookmarks[i];
    if (typeof targetPath === 'string' && targetPath.length > 0 && typeof bookmark === 'string' && bookmark.length > 0) {
      store[targetPath] = bookmark;
      changed = true;
      activateBookmark(targetPath, bookmark, targetApp);
    }
  }
  if (changed) writeStore(storePath, store);
}

export function restoreSecurityBookmarks(targetApp: BookmarkApp): number {
  if (typeof targetApp.startAccessingSecurityScopedResource !== 'function') return 0;
  const store = readStore(bookmarkStorePath(targetApp.getPath('userData')));
  let restored = 0;
  for (const [targetPath, bookmark] of Object.entries(store)) {
    if (activateBookmark(targetPath, bookmark, targetApp)) restored += 1;
  }
  return restored;
}

export function releaseSecurityBookmarks(): void {
  for (const stop of activeStops.values()) {
    try { stop(); } catch { /* ignore release errors on quit */ }
  }
  activeStops.clear();
}
