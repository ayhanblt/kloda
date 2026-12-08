import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  recordSecurityBookmarks,
  releaseSecurityBookmarks,
  restoreSecurityBookmarks,
} from './security-bookmarks.js';

const roots: string[] = [];
afterEach(() => {
  releaseSecurityBookmarks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixtureDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kloda-bookmarks-')));
  roots.push(dir);
  return dir;
}

describe('macOS security-scoped bookmarks', () => {
  it('is a no-op when bookmarks are absent or empty', () => {
    const dir = fixtureDir();
    const startAccessing = vi.fn(() => vi.fn());
    const app = { getPath: () => dir, startAccessingSecurityScopedResource: startAccessing };

    recordSecurityBookmarks(['/Users/alice/Backups'], undefined, app);
    recordSecurityBookmarks(['/Users/alice/Backups'], [], app);

    expect(existsSync(join(dir, 'security-bookmarks.json'))).toBe(false);
    expect(startAccessing).not.toHaveBeenCalled();
  });

  it('persists and activates security-scoped bookmarks on record', () => {
    const dir = fixtureDir();
    const stop = vi.fn();
    const startAccessing = vi.fn(() => stop);
    const app = { getPath: () => dir, startAccessingSecurityScopedResource: startAccessing };

    recordSecurityBookmarks(['/Users/alice/Backups'], ['bmk-data-1'], app);

    const saved = JSON.parse(readFileSync(join(dir, 'security-bookmarks.json'), 'utf8')) as Record<string, string>;
    expect(saved).toEqual({ '/Users/alice/Backups': 'bmk-data-1' });
    expect(startAccessing).toHaveBeenCalledWith('bmk-data-1');

    releaseSecurityBookmarks();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('restores persisted bookmarks and ignores stale entries gracefully', () => {
    const dir = fixtureDir();
    writeFileSync(
      join(dir, 'security-bookmarks.json'),
      JSON.stringify({
        '/Users/alice/Stale': 'bad-bmk',
        '/Users/alice/Valid': 'good-bmk',
      }),
    );
    const stopValid = vi.fn();
    const startAccessing = vi.fn((bookmark: string) => {
      if (bookmark === 'bad-bmk') throw new Error('stale bookmark');
      return stopValid;
    });
    const app = { getPath: () => dir, startAccessingSecurityScopedResource: startAccessing };

    const count = restoreSecurityBookmarks(app);
    expect(count).toBe(1);
    expect(startAccessing).toHaveBeenCalledTimes(2);

    releaseSecurityBookmarks();
    expect(stopValid).toHaveBeenCalledTimes(1);
  });
});
