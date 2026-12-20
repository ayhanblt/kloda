import { homeStatus, otherTargetState, targetProgressText, type HomeObservation } from './home-status';
import type { FileQueue } from '../../../shared/api/file-transfer';
import type { WebDavBackupStatus } from '../../../shared/api/backup-destinations';
const job = { id: 'job', sourceId: 'source', recordId: 'record', name: 'file', state: 'completed' as const, acknowledgedBytes: '9007199254740993', totalBytes: '9007199254740993' };
const queue: FileQueue = { running: false, jobs: [job], totalJobs: '1', hasMore: false, run: { id: 'run', recordId: 'record', attempts: 1, state: 'finished' } };
const absent: WebDavBackupStatus = { configured: false, enabled: false, running: false };
const dav: WebDavBackupStatus = { configured: true, enabled: true, running: false, run: { id: 'dav', targetId: 'target', automatic: false, attempts: 1, osAttempts: 0, state: 'finished', counts: { operations: '4', completedOperations: '4', files: '1', completedFiles: '1', photos: '0', completedPhotos: '0' } } };
const input: HomeObservation = { sourceCount: 1, pcSelected: true, queue, webdav: absent };

test('safe requires known completed runs from every explicitly enabled target', () => {
  expect(homeStatus(input).state).toBe('safe');
  expect(homeStatus({ ...input, pcSelected: false }).state).toBe('setup');
  expect(homeStatus({ ...input, queue: { ...queue, hasMore: true } }).state).toBe('waiting');
  expect(homeStatus({ ...input, queue: { ...queue, jobs: [] } }).state).toBe('waiting');
  expect(homeStatus({ ...input, webdav: { ...dav, run: undefined } }).state).toBe('waiting');
  expect(homeStatus({ ...input, webdav: dav }).state).toBe('safe');
  expect(homeStatus({ ...input, pcSelected: null, webdav: dav }).state).toBe('waiting');
  expect(homeStatus({ ...input, webdav: null }).state).toBe('waiting');
  expect(homeStatus({ ...input, queue: null, pcSelected: false, webdav: dav, pcError: 'pairing_required' }).state).toBe('safe');
});
test('unknown/paused/error/review stay non-successful and disabled destinations do not authorize backup', () => {
  expect(homeStatus({ ...input, queue: null, webdav: null, pcSelected: null }).state).toBe('waiting');
  expect(homeStatus({ ...input, queue: { ...queue, automaticPaused: true } }).state).toBe('waiting');
  expect(homeStatus({ ...input, pcSelected: false, queue: { ...queue, automaticPaused: true }, webdav: dav }).state).toBe('waiting');
  expect(homeStatus({ ...input, pcError: 'access_revoked' }).state).toBe('error');
  expect(homeStatus({ ...input, queue: { ...queue, jobs: [{ ...job, state: 'blocked' }] } }).state).toBe('attention');
  expect(homeStatus({ ...input, pcSelected: false, webdav: { ...dav, enabled: false } }).state).toBe('setup');
});
test('progress uses exact acknowledged int64 values and never assumes a missing total', () => {
  const result = homeStatus({ ...input, queue: { ...queue, running: true, jobs: [{ ...job, state: 'uploading', acknowledgedBytes: '4503599627370496' }] } });
  expect(result.state).toBe('syncing'); expect(result.progress?.completed).toBe('4503599627370496'); expect(result.progress?.percent).toBe(49.99);
  expect(homeStatus({ ...input, queue: { ...queue, running: true, jobs: [{ ...job, totalBytes: undefined }] } }).progress).toBeUndefined();
  expect(homeStatus({ ...input, pcSelected: false, webdav: { ...dav, running: true, run: { ...dav.run!, state: 'running', counts: { ...dav.run!.counts, completedOperations: '2' } } } }).progress).toEqual({ kind: 'operations', completed: '2', total: '4', percent: 50 });
});
test('other destinations count only when enabled and keep the most urgent state', () => {
  const dropbox = { id: 'dbx', label: 'Dropbox', kind: 'cloud' as const, enabled: true, run: { state: 'finished' } };
  const alone = { ...input, pcSelected: false, queue: null };
  expect(homeStatus({ ...alone, others: [dropbox] }).state).toBe('safe');
  expect(homeStatus({ ...alone, others: [{ ...dropbox, enabled: false }] }).state).toBe('setup');
  expect(homeStatus({ ...alone, others: [{ ...dropbox, run: undefined }] }).state).toBe('waiting');
  expect(homeStatus({ ...alone, others: [dropbox, { ...dropbox, id: 'smb', kind: 'nas', run: { state: 'needs_attention' } }] }).state).toBe('attention');
  expect(homeStatus({ ...alone, others: [dropbox, { ...dropbox, id: 'sftp', automaticError: 'auth_failed' }] }).state).toBe('error');
  expect(homeStatus({ ...input, others: [{ ...dropbox, running: true }] })).toEqual({ state: 'syncing' });
  expect(homeStatus({ ...alone, others: [{ ...dropbox, running: true, run: { state: 'running', counts: { operations: '10', completedOperations: '4' } } }] })).toEqual({
    state: 'syncing',
    progress: { kind: 'operations', completed: '4', total: '10', percent: 40, targetLabel: 'Dropbox' },
  });
  expect(homeStatus({ ...input, others: [dropbox] }).state).toBe('safe');
  expect(homeStatus({ ...input, sourceCount: 0, others: [dropbox] }).state).toBe('setup');
  expect(otherTargetState({ ...dropbox, run: { state: 'finished', errorCode: 'x' } })).toBe('waiting');
  expect(otherTargetState({ ...dropbox, run: { state: 'exhausted' } })).toBe('error');
});

test('folder approval pending stays calm waiting instead of surfacing red denied errors', () => {
  const deniedJob = { ...job, state: 'blocked' as const, errorCode: 'backup_permission_denied' };
  expect(homeStatus({ ...input, pcScopeState: 'not_approved', pcError: 'denied' }).state).toBe('waiting');
  expect(homeStatus({ ...input, pcScopeState: 'not_approved', queue: { ...queue, jobs: [deniedJob], errorCode: 'denied' } }).state).toBe('waiting');
  expect(homeStatus({ ...input, pcScopeState: 'approved', pcError: 'denied' }).state).toBe('error');
});

test('active queue running takes priority over stale errors so live progress stays visible', () => {
  const uploading = { ...job, state: 'uploading' as const, acknowledgedBytes: '100', totalBytes: '1000' };
  const result = homeStatus({
    ...input,
    pcError: 'outcome_unknown',
    queue: { ...queue, running: true, jobs: [uploading], automaticError: 'outcome_unknown' },
  });
  expect(result.state).toBe('syncing');
  expect(result.progress?.percent).toBe(10);
});

test('uses native queue aggregates for byte progress and safe completion when hasMore is true', () => {
  const paginatedSync = homeStatus({
    ...input,
    queue: {
      ...queue,
      running: true,
      totalJobs: '1750',
      hasMore: true,
      completedJobs: '1740',
      acknowledgedBytes: '3500000000',
      totalBytes: '7000000000',
    },
  });
  expect(paginatedSync.state).toBe('syncing');
  expect(paginatedSync.progress).toEqual({
    kind: 'bytes',
    completed: '3500000000',
    total: '7000000000',
    percent: 50,
  });
  expect(homeStatus({
    ...input,
    queue: { ...queue, running: false, totalJobs: '1750', hasMore: true, completedJobs: '1750' },
  }).state).toBe('safe');
  expect(homeStatus({
    ...input,
    queue: { ...queue, running: false, totalJobs: '1750', hasMore: true, completedJobs: '1749' },
  }).state).toBe('waiting');
});

test('prefers live byte progress for cloud, webdav and protocol targets without mixing targets', () => {
  const dropboxRun = {
    state: 'running',
    counts: { operations: '10', completedOperations: '4' },
    completedBytes: '1048576',
    totalBytes: '10485760',
  };
  const status = homeStatus({
    ...input,
    pcSelected: true,
    queue: { ...queue, running: false },
    others: [{ id: 'dbx', label: 'Dropbox', kind: 'cloud', enabled: true, running: true, run: dropboxRun }],
  });
  expect(status).toEqual({
    state: 'syncing',
    progress: { kind: 'bytes', completed: '1048576', total: '10485760', percent: 10, targetLabel: 'Dropbox' },
  });
  expect(homeStatus({
    ...input,
    pcSelected: false,
    webdav: { ...dav, running: true, run: { ...dav.run!, state: 'running', completedBytes: '524288', totalBytes: '1048576' } },
  })).toEqual({
    state: 'syncing',
    progress: { kind: 'bytes', completed: '524288', total: '1048576', percent: 50 },
  });
  expect(targetProgressText(true, dropboxRun, 'en')).toBe('1 MB / 10 MB');
  expect(targetProgressText(true, { state: 'running', counts: { operations: '10', completedOperations: '4' } }, 'en')).toBe('4 / 10');
  expect(targetProgressText(false, dropboxRun, 'en')).toBeUndefined();
});

test('does not treat automatic_unavailable as a blocking home error when backups are safe', () => {
  expect(homeStatus({
    ...input,
    queue: { ...queue, automaticError: 'automatic_unavailable' },
  }).state).toBe('safe');
  expect(otherTargetState({
    id: 'smb',
    label: 'SMB',
    kind: 'nas',
    enabled: true,
    automaticError: 'automatic_unavailable',
    run: { state: 'finished' },
  })).toBe('safe');
  expect(homeStatus({
    ...input,
    queue: { ...queue, automaticError: 'outcome_unknown' },
  }).state).toBe('error');
});

test('uses live photo item count progress instead of lockstep bytes when photoTotalCount is set', () => {
  const result = homeStatus({
    ...input,
    queue: {
      ...queue,
      running: true,
      acknowledgedBytes: '14680064',
      totalBytes: '14680064',
      photoCompletedCount: 14,
      photoTotalCount: 28,
    },
  });
  expect(result).toEqual({
    state: 'syncing',
    progress: { kind: 'operations', completed: '14', total: '28', percent: 50 },
  });
});

test('separates connecting and retry_wait from active syncing when connecting to an offline PC', () => {
  const queuedOnly = { ...job, state: 'queued' as const, acknowledgedBytes: '0', totalBytes: '1000' };
  expect(homeStatus({
    ...input,
    queue: { ...queue, running: true, jobs: [queuedOnly], acknowledgedBytes: '0', totalBytes: '1000' },
  }).state).toBe('connecting');

  expect(homeStatus({
    ...input,
    queue: { ...queue, running: true, jobs: [job], acknowledgedBytes: '1600000', totalBytes: '1600000' },
  }).state).toBe('connecting');

  const uploading = { ...job, state: 'uploading' as const, acknowledgedBytes: '0', totalBytes: '1000' };
  expect(homeStatus({
    ...input,
    queue: { ...queue, running: true, jobs: [uploading], acknowledgedBytes: '0', totalBytes: '1000' },
  }).state).toBe('syncing');

  expect(homeStatus({
    ...input,
    pcError: 'lan_unavailable',
    queue: { ...queue, running: true, jobs: [job], run: { id: 'run', recordId: 'record', attempts: 1, state: 'retry_wait' } },
  }).state).toBe('retry_wait');

  expect(homeStatus({
    ...input,
    pcError: 'lan_unavailable',
    queue: { ...queue, running: false, jobs: [queuedOnly], run: { id: 'run', recordId: 'record', attempts: 1, state: 'retry_wait' } },
  }).state).toBe('retry_wait');

  expect(homeStatus({
    ...input,
    webdav: { ...dav, enabled: true, errorCode: 'access_denied' },
    queue: { ...queue, running: false, jobs: [queuedOnly], run: { id: 'run', recordId: 'record', attempts: 1, state: 'retry_wait' } },
  }).state).toBe('error');
});
