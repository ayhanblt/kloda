// @vitest-environment node
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DesktopSyncJournal } from './journal.js';
import type { PendingUpload } from './journal.js';

describe('DesktopSyncJournal source selection', () => {
  let root: string;
  let journal: DesktopSyncJournal;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'kloda-journal-'));
    journal = new DesktopSyncJournal(join(root, 'journal.sqlite'));
  });

  afterEach(() => {
    journal.database.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('restores the most recently updated run rather than the greatest ID or last inserted run', () => {
    const progress = { id: 'a', status: 'running' as const, bytesTransferred: 3, bytesTotal: 7, completedFiles: 1, totalFiles: 2 };
    journal.saveProgress(progress);
    journal.saveProgress({ ...progress, id: 'z', status: 'completed', bytesTransferred: 7, completedFiles: 2 });
    journal.saveProgress({ ...progress, status: 'failed' });
    journal.database.close();
    journal = new DesktopSyncJournal(join(root, 'journal.sqlite'));
    expect(journal.getLatestProgress()).toEqual({ ...progress, status: 'failed' });
    expect(journal.database.prepare("SELECT status FROM sync_progress WHERE id = 'z'").get()).toEqual({ status: 'completed' });
  });

  function seedReceipt(targetId: string, sourceId: string, relativePath: string, revision: string): void {
    journal.database.prepare(
      'INSERT INTO upload_receipt (target_id, source_id, relative_path, revision) VALUES (?, ?, ?, ?)',
    ).run(targetId, sourceId, relativePath, revision);
  }

  it('preserves retained source identity and receipt/pending links across reopen and reselection', () => {
    journal.replaceSources([{ path: '/fixture/a', displayName: 'a' }, { path: '/fixture/removed', displayName: 'removed' }]);
    const original = journal.getSourcePaths().find(source => source.path === '/fixture/a')!;
    seedReceipt('target-a', original.id, 'done.txt', 'revision');
    journal.savePendingUpload('target-a', original.id, 'pending.txt', 'revision', 'temporary');
    journal.database.close();
    journal = new DesktopSyncJournal(join(root, 'journal.sqlite'));
    journal.replaceSources([
      { path: '/fixture/new', displayName: 'new' },
      { path: '/fixture/a', displayName: 'changed label' },
      { path: '/fixture/a', displayName: 'duplicate' },
    ]);
    const sources = journal.getSourcePaths();
    expect(sources.filter(source => source.path === '/fixture/a')).toEqual([{ ...original, displayName: 'changed label' }]);
    expect(sources.some(source => source.path === '/fixture/removed')).toBe(false);
    const added = sources.find(source => source.path === '/fixture/new')!;
    expect(added.id).not.toBe(original.id);
    expect(journal.hasUploadReceipt('target-a', original.id, 'done.txt', 'revision')).toBe(true);
    expect(journal.hasUploadReceipt('target-a', added.id, 'done.txt', 'revision')).toBe(false);
    expect(journal.getPendingUploads('target-a')).toEqual([
      { targetId: 'target-a', sourceId: original.id, relativePath: 'pending.txt', revision: 'revision', temporaryPath: 'temporary', phase: 'prepared' },
    ]);
  });

  it('preserves due-time on the same schedule and resets it atomically on configuration change', () => {
    journal.saveSchedule(24, '09:00');
    const due = new Date(2026, 0, 2, 9).getTime();
    journal.saveScheduleDue(due);
    journal.database.close();
    journal = new DesktopSyncJournal(join(root, 'journal.sqlite'));
    journal.saveSchedule(24, '09:00');
    expect(journal.getScheduleDue()).toBe(due);
    journal.database.exec(`CREATE TRIGGER fail_due_reset BEFORE DELETE ON setting
      WHEN OLD.key = 'scheduleDue' BEGIN SELECT RAISE(ABORT, 'fixture failure'); END;`);
    expect(() => journal.saveSchedule(12, '10:00')).toThrow();
    expect(journal.getDraft()).toMatchObject({ intervalHours: 24, localTime: '09:00' });
    expect(journal.getScheduleDue()).toBe(due);
    journal.database.exec('DROP TRIGGER fail_due_reset');
    journal.saveSchedule(12, '10:00');
    expect(journal.getScheduleDue()).toBeUndefined();
  });

  it.each(['null', '"123"', '1.5', '9000000000000000', 'not-json'])(
    'refuses invalid persisted due-time %s without silently resetting it',
    value => {
      journal.database.prepare("INSERT INTO setting(key,value) VALUES ('scheduleDue',?)").run(value);
      expect(() => journal.getScheduleDue()).toThrow();
      expect(journal.database.prepare("SELECT value FROM setting WHERE key = 'scheduleDue'").get()).toEqual({ value });
    },
  );

  it('isolates receipts and pending uploads by target and exact descriptor', () => {
    const sourceId = 'source';
    seedReceipt('target-a', sourceId, 'shared.txt', 'revision');
    expect(journal.hasUploadReceipt('target-b', sourceId, 'shared.txt', 'revision')).toBe(false);
    seedReceipt('target-b', sourceId, 'shared.txt', 'revision');
    journal.savePendingUpload('target-a', sourceId, 'shared.txt', 'revision', 'temporary-a');
    journal.savePendingUpload('target-b', sourceId, 'shared.txt', 'revision', 'temporary-b');
    const pendingA = journal.getPendingUploads('target-a')[0];
    expect(pendingA).toEqual({ targetId: 'target-a', sourceId, relativePath: 'shared.txt', revision: 'revision', temporaryPath: 'temporary-a', phase: 'prepared' });
    expect(journal.getPendingUploads('target-b')[0].temporaryPath).toBe('temporary-b');
    journal.clearPendingUpload('target-a', pendingA);
    expect(journal.getPendingUploads('target-a')).toEqual([]);
    expect(journal.getPendingUploads('target-b')).toHaveLength(1);
    journal.database.close();
    journal = new DesktopSyncJournal(join(root, 'journal.sqlite'));
    expect(journal.hasUploadReceipt('target-a', sourceId, 'shared.txt', 'revision')).toBe(true);
    expect(journal.hasUploadReceipt('target-b', sourceId, 'shared.txt', 'revision')).toBe(true);
    expect(journal.hasUploadReceipt('target-c', sourceId, 'shared.txt', 'revision')).toBe(false);
    expect(journal.getPendingUploads('target-a')).toEqual([]);
    expect(journal.getPendingUploads('target-b')).toEqual([
      { targetId: 'target-b', sourceId, relativePath: 'shared.txt', revision: 'revision', temporaryPath: 'temporary-b', phase: 'prepared' },
    ]);
  });

  it('migrates legacy rows to an unscoped target without adopting them', () => {
    journal.database.close();
    const filename = join(root, 'unscoped-legacy.sqlite');
    const legacy = new Database(filename);
    legacy.exec(`
      CREATE TABLE upload_receipt (
        source_id TEXT NOT NULL, relative_path TEXT NOT NULL, revision TEXT NOT NULL,
        PRIMARY KEY (source_id, relative_path, revision)
      );
      CREATE TABLE pending_upload (
        source_id TEXT NOT NULL, relative_path TEXT NOT NULL, revision TEXT NOT NULL,
        temporary_path TEXT NOT NULL, PRIMARY KEY (source_id, relative_path, revision)
      );
      INSERT INTO upload_receipt VALUES ('legacy-source', 'done.txt', 'legacy-revision');
      INSERT INTO pending_upload VALUES ('legacy-source', 'pending.txt', 'legacy-revision', 'legacy-temporary');
    `);
    legacy.close();
    journal = new DesktopSyncJournal(filename);
    expect(journal.hasUnscopedPendingUploads()).toBe(true);
    for (const targetId of ['target-a', 'target-b']) {
      expect(journal.hasUploadReceipt(targetId, 'legacy-source', 'done.txt', 'legacy-revision')).toBe(false);
      expect(journal.getPendingUploads(targetId)).toEqual([]);
    }
    expect(journal.database.prepare('SELECT target_id, source_id, relative_path, revision FROM upload_receipt').all())
      .toEqual([{ target_id: '', source_id: 'legacy-source', relative_path: 'done.txt', revision: 'legacy-revision' }]);
    const unknown = journal.getPendingUploads('');
    expect(unknown).toEqual([{
      targetId: '', sourceId: 'legacy-source', relativePath: 'pending.txt',
      revision: 'legacy-revision', temporaryPath: 'legacy-temporary', phase: 'unknown',
    }]);
    journal.database.close();
    journal = new DesktopSyncJournal(filename);
    expect(journal.hasUnscopedPendingUploads()).toBe(true);
    expect(journal.getPendingUploads('')).toEqual(unknown);
  });

  it('preserves legacy receipts and pending work when migration fails midway', () => {
    journal.database.close();
    const filename = join(root, 'legacy-failure.sqlite');
    const legacy = new Database(filename);
    legacy.exec(`
      CREATE TABLE upload_receipt (
        source_id TEXT NOT NULL, relative_path TEXT NOT NULL, revision TEXT NOT NULL,
        PRIMARY KEY (source_id, relative_path, revision)
      );
      CREATE TABLE pending_upload (
        source_id TEXT NOT NULL, relative_path TEXT NOT NULL, revision TEXT NOT NULL,
        temporary_path TEXT NOT NULL, PRIMARY KEY (source_id, relative_path, revision)
      );
      INSERT INTO upload_receipt VALUES ('source', 'done', 'revision');
      INSERT INTO pending_upload VALUES ('source', 'pending', 'revision', 'temporary');
      CREATE TABLE scoped_pending_upload (collision TEXT);
    `);
    try {
      expect(() => new DesktopSyncJournal(filename)).toThrow();
      expect(legacy.prepare('SELECT * FROM upload_receipt').all()).toEqual([
        { source_id: 'source', relative_path: 'done', revision: 'revision' },
      ]);
      expect(legacy.prepare('SELECT * FROM pending_upload').all()).toEqual([
        { source_id: 'source', relative_path: 'pending', revision: 'revision', temporary_path: 'temporary' },
      ]);
      legacy.exec('DROP TABLE scoped_pending_upload');
    } finally {
      legacy.close();
    }
    journal = new DesktopSyncJournal(filename);
    expect(journal.hasUnscopedPendingUploads()).toBe(true);
    expect(journal.getPendingUploads('target-a')).toEqual([]);
  });

  it('migrates target-scoped no-phase rows to unknown and preserves them across reopen without receipts', () => {
    journal.database.close();
    const filename = join(root, 'legacy.sqlite');
    const legacy = new Database(filename);
    legacy.exec(`CREATE TABLE pending_upload (
      target_id TEXT NOT NULL, source_id TEXT NOT NULL, relative_path TEXT NOT NULL, revision TEXT NOT NULL,
      temporary_path TEXT NOT NULL, PRIMARY KEY (target_id, source_id, relative_path, revision));
      INSERT INTO pending_upload VALUES ('target-a', 'source', 'pending.txt', 'revision', 'old-temporary');`);
    legacy.close();
    journal = new DesktopSyncJournal(filename);
    const row = journal.getPendingUploads('target-a')[0];
    expect(row).toEqual({ targetId: 'target-a', sourceId: 'source', relativePath: 'pending.txt', revision: 'revision', temporaryPath: 'old-temporary', phase: 'unknown' });
    expect(journal.hasUploadReceipt('target-a', 'source', 'pending.txt', 'revision')).toBe(false);
    journal.database.close();
    journal = new DesktopSyncJournal(filename);
    expect(journal.getPendingUploads('target-a')).toEqual([row]);
    expect(journal.hasUploadReceipt('target-a', 'source', 'pending.txt', 'revision')).toBe(false);
  });

  it('does not replace an existing pending upload on duplicate insert', () => {
    journal.savePendingUpload('target-a', 'source', 'file', 'revision', 'first-temp');
    expect(() => journal.savePendingUpload('target-a', 'source', 'file', 'revision', 'second-temp')).toThrow();
    expect(journal.getPendingUploads('target-a').map(row => row.temporaryPath)).toEqual(['first-temp']);
  });

  it('rejects stale descriptors from another temp or target when advancing or settling', () => {
    journal.savePendingUpload('target-a', 'source', 'file', 'revision', 'temp-a');
    journal.savePendingUpload('target-b', 'source', 'file', 'revision', 'temp-a');
    journal.savePendingUpload('target-c', 'source', 'file', 'revision', 'temp-b');
    const a = journal.getPendingUploads('target-a')[0];
    const b = journal.getPendingUploads('target-b')[0];
    const staleTemp = { ...a, temporaryPath: 'temp-b' } as PendingUpload;
    expect(() => journal.advancePendingUpload('target-a', staleTemp, 'uploaded')).toThrow();
    for (const [targetId, pending] of [['target-a', a], ['target-b', b]] as const) {
      journal.advancePendingUpload(targetId, pending, 'uploaded');
      journal.advancePendingUpload(targetId, pending, 'moving');
      journal.advancePendingUpload(targetId, pending, 'moved');
    }
    expect(() => journal.completePendingUpload('target-b', { ...a })).toThrow();
    expect(journal.getPendingUploads('target-a')[0].phase).toBe('moved');
    expect(journal.getPendingUploads('target-b')[0].phase).toBe('moved');
    expect(journal.getPendingUploads('target-c')[0].phase).toBe('prepared');
    expect(journal.hasUploadReceipt('target-a', 'source', 'file', 'revision')).toBe(false);
    expect(journal.hasUploadReceipt('target-b', 'source', 'file', 'revision')).toBe(false);
  });

  it.each(['receipt', 'delete'] as const)('rolls back moved completion atomically on injected %s SQL failure', failure => {
    journal.savePendingUpload('target-a', 'source', 'file', 'revision', 'temp');
    const pending = journal.getPendingUploads('target-a')[0];
    journal.advancePendingUpload('target-a', pending, 'uploaded');
    journal.advancePendingUpload('target-a', pending, 'moving');
    journal.advancePendingUpload('target-a', pending, 'moved');
    const trigger = failure === 'receipt'
      ? `CREATE TRIGGER reject_receipt BEFORE INSERT ON upload_receipt BEGIN SELECT RAISE(ABORT, 'fixture failure'); END`
      : `CREATE TRIGGER reject_pending_delete BEFORE DELETE ON pending_upload BEGIN SELECT RAISE(ABORT, 'fixture failure'); END`;
    journal.database.exec(trigger);
    expect(() => journal.completePendingUpload('target-a', pending)).toThrow();
    expect(journal.hasUploadReceipt('target-a', 'source', 'file', 'revision')).toBe(false);
    expect(journal.getPendingUploads('target-a')).toEqual([pending]);
    journal.database.exec(failure === 'receipt' ? 'DROP TRIGGER reject_receipt' : 'DROP TRIGGER reject_pending_delete');
    journal.database.close();
    journal = new DesktopSyncJournal(join(root, 'journal.sqlite'));
    journal.completePendingUpload('target-a', pending);
    expect(journal.hasUploadReceipt('target-a', 'source', 'file', 'revision')).toBe(true);
    expect(journal.getPendingUploads('target-a')).toEqual([]);
  });

  it('retains other targets when completing an exact moved descriptor', () => {
    journal.savePendingUpload('target-a', 'source', 'file', 'revision', 'temp-a');
    journal.savePendingUpload('target-b', 'source', 'file', 'revision', 'temp-b');
    const pending = journal.getPendingUploads('target-a')[0];
    journal.advancePendingUpload('target-a', pending, 'uploaded');
    journal.advancePendingUpload('target-a', pending, 'moving');
    journal.advancePendingUpload('target-a', pending, 'moved');
    journal.completePendingUpload('target-a', pending);
    expect(journal.getPendingUploads('target-a')).toEqual([]);
    expect(journal.getPendingUploads('target-b')[0].temporaryPath).toBe('temp-b');
    expect(journal.hasUploadReceipt('target-a', 'source', 'file', 'revision')).toBe(true);
    expect(journal.hasUploadReceipt('target-b', 'source', 'file', 'revision')).toBe(false);
  });

  it('rolls back the entire source selection when persistence fails', () => {
    journal.replaceSources([{ path: '/fixture/a', displayName: 'a' }]);
    const before = journal.getSourcePaths();
    journal.database.exec(`CREATE TRIGGER reject_source BEFORE INSERT ON source
      WHEN NEW.path = '/fixture/rejected' BEGIN SELECT RAISE(ABORT, 'fixture refusal'); END`);
    expect(() => journal.replaceSources([
      { path: '/fixture/new', displayName: 'new' }, { path: '/fixture/rejected', displayName: 'rejected' },
    ])).toThrow();
    expect(journal.getSourcePaths()).toEqual(before);
  });

  it('removes a single source and clears WebDAV storage state while bumping workRevision', () => {
    journal.replaceSources([{ path: '/fixture/a', displayName: 'a' }, { path: '/fixture/b', displayName: 'b' }]);
    const firstRev = journal.getWorkRevision();
    const a = journal.getSourcePaths().find(s => s.displayName === 'a')!;
    journal.removeSource(a.id);
    expect(journal.getSourcePaths().map(s => s.displayName)).toEqual(['b']);
    expect(journal.getWorkRevision()).not.toBe(firstRev);

    journal.saveStorage({ endpoint: 'https://fixture.example/webdav/', targetPath: 'Kloda', username: 'user' });
    journal.setStorageTested();
    journal.saveProgress({ id: 'run-1', status: 'failed', bytesTransferred: 0, bytesTotal: 10, completedFiles: 0, totalFiles: 1 });
    const preClearRev = journal.getWorkRevision();
    journal.clearStorage();
    expect(journal.getDraft().storage).toBeNull();
    expect(journal.getDraft().storageTested).toBe(false);
    expect(journal.getLatestProgress()).toBeNull();
    expect(journal.getWorkRevision()).not.toBe(preClearRev);
  });
});
