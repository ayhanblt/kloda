import type { FileQueue } from '../../../shared/api/file-transfer';
import type { WebDavBackupStatus } from '../../../shared/api/backup-destinations';
import type { PcScopeState } from '../../../shared/api/pairing';
import { formatBytes } from '../../../shared/lib/format-bytes';

import type { HomeState, DestinationKind } from '../../../shared/model/home-status';
export type { HomeState, DestinationKind } from '../../../shared/model/home-status';
export interface StatusProgress { kind: 'bytes' | 'operations'; completed: string; total: string; percent: number; targetLabel?: string }
export interface HomeObservation {
  sourceCount: number; pcSelected: boolean | null; queue: FileQueue | null;
  webdav: WebDavBackupStatus | null; pcError?: string | null; webdavError?: string | null;
  others?: OtherTarget[]; pcScopeState?: PcScopeState | null;
}
function progress(completed: bigint, total: bigint, kind: StatusProgress['kind']): StatusProgress | undefined {
  if (total <= 0n || completed < 0n || completed > total) return;
  return { kind, completed: completed.toString(), total: total.toString(), percent: Number(completed * 10000n / total) / 100 };
}
// A destination outside the PC queue and the original WebDAV profile: added cloud targets (18A/3), SMB, SFTP, FTPS, S3.
// Each keeps its own run; the home summary only reads it.
export interface OtherRun {
  state: string;
  errorCode?: string;
  counts?: { operations: string; completedOperations: string };
  completedBytes?: string;
  totalBytes?: string;
}
export interface OtherTarget {
  id: string; label: string; kind: DestinationKind; enabled: boolean;
  provider?: string;
  driver?: 'cloud' | 'smb' | 'sftp' | 'ftps' | 's3';
  running?: boolean; run?: OtherRun;
  errorCode?: string; automaticError?: string;
}
export function opsProgressText(active?: boolean, counts?: { operations: string; completedOperations: string }): string | undefined {
  return active && counts && BigInt(counts.operations) > 0n ? `${counts.completedOperations} / ${counts.operations}` : undefined;
}
export function targetProgressText(active: boolean | undefined, run: OtherRun | undefined, locale: string): string | undefined {
  if (!active || !run) return undefined;
  if (run.completedBytes !== undefined && run.totalBytes !== undefined && BigInt(run.totalBytes) > 0n) {
    return `${formatBytes(run.completedBytes, locale)} / ${formatBytes(run.totalBytes, locale)}`;
  }
  return opsProgressText(active, run.counts);
}
export function runProgress(run?: Omit<OtherRun, 'state'>, targetLabel?: string): StatusProgress | undefined {
  if (!run) return undefined;
  let value: StatusProgress | undefined;
  if (run.completedBytes !== undefined && run.totalBytes !== undefined && BigInt(run.totalBytes) > 0n) {
    value = progress(BigInt(run.completedBytes), BigInt(run.totalBytes), 'bytes');
  } else if (run.counts && BigInt(run.counts.operations) > 0n) {
    value = progress(BigInt(run.counts.completedOperations), BigInt(run.counts.operations), 'operations');
  }
  return value && targetLabel ? { ...value, targetLabel } : value;
}
const isBlockingError = (code?: string | null) => Boolean(code && code !== 'automatic_unavailable');

export function otherTargetState(target: OtherTarget): HomeState {
  const state = target.run?.state;
  if (state === 'needs_attention') return 'attention';
  if (state === 'exhausted' || target.errorCode || isBlockingError(target.automaticError)) return 'error';
  if (target.running || state === 'running') return 'syncing';
  // "safe" needs a finished run of this destination; no run yet, waiting or paused stays "waiting".
  return state === 'finished' && !target.run?.errorCode ? 'safe' : 'waiting';
}
const rank: HomeState[] = ['attention', 'error', 'syncing', 'connecting', 'retry_wait', 'waiting', 'safe'];

export function homeStatus(value: HomeObservation): { state: HomeState; progress?: StatusProgress } {
  const base = baseStatus(value);
  const enabledOthers = (value.others ?? []).filter(target => target.enabled);
  const others = enabledOthers.map(otherTargetState);
  if (!others.length || value.sourceCount === 0) return base;
  // Without the PC or WebDAV enabled their "setup" says nothing about the other destinations.
  const states = base.state === 'setup' ? others : [base.state, ...others];
  const state = rank.find(item => states.includes(item)) ?? 'waiting';
  if (state !== 'syncing') return state === base.state ? base : { state };
  if (base.progress) return base;
  for (const target of enabledOthers) {
    if (otherTargetState(target) !== 'syncing') continue;
    const otherProgress = runProgress(target.run, target.label);
    if (otherProgress) return { state: 'syncing', progress: otherProgress };
  }
  return { state: 'syncing' };
}
function baseStatus(value: HomeObservation): { state: HomeState; progress?: StatusProgress } {
  const pc = value.pcSelected === true, dav = value.webdav?.enabled === true;
  const folderPending = pc && value.pcScopeState === 'not_approved';
  const folderOnly = (code?: string | null) => code === 'denied' || code === 'backup_permission_denied';
  const queue = pc ? value.queue : null, webdav = dav ? value.webdav : null;
  const pcError = folderPending && folderOnly(value.pcError) ? null : value.pcError;
  const queueError = folderPending && folderOnly(queue?.errorCode) ? null : queue?.errorCode;
  const queueAutoError = folderPending && folderOnly(queue?.automaticError) ? null : queue?.automaticError;
  const errors = [
    pc && pcError,
    dav && value.webdavError,
    queueError,
    isBlockingError(queueAutoError) ? queueAutoError : null,
    webdav?.errorCode,
    isBlockingError(webdav?.automaticError) ? webdav?.automaticError : null,
  ].filter(Boolean);
  const blockedJob = queue?.jobs.some(j => j.state === 'owner_deleted' || (j.state === 'blocked' && !(folderPending && folderOnly(j.errorCode))));
  const runAttention = queue?.run?.state === 'needs_attention' && !(folderPending && folderOnly(queue.run.errorCode));
  const runFailed = queue?.run?.state === 'failed' && !(folderPending && folderOnly(queue.run.errorCode));
  if (runAttention || webdav?.run?.state === 'needs_attention' || blockedJob) return { state: 'attention' };
  const hasWebDavError = Boolean((dav && value.webdavError) || webdav?.errorCode || isBlockingError(webdav?.automaticError) || webdav?.run?.state === 'exhausted');
  if (!webdav?.running && !hasWebDavError && queue?.run?.state === 'retry_wait') return { state: 'retry_wait' };
  if (queue?.running || webdav?.running) {
    if (webdav?.running && webdav.run) return { state: 'syncing', progress: runProgress(webdav.run) };
    if (queue?.running) {
      const hasUploadingJob = queue.jobs.some(j => j.state === 'uploading' || j.state === 'finalizing');
      const hasPartialAggregateProgress = queue.hasMore
        && queue.acknowledgedBytes !== undefined
        && queue.totalBytes !== undefined
        && BigInt(queue.acknowledgedBytes) < BigInt(queue.totalBytes);
      const hasActivePhotoSync = queue.photoTotalCount !== undefined
        && queue.photoTotalCount > 0
        && (queue.photoCompletedCount ?? 0) > 0
        && (queue.photoCompletedCount ?? 0) < queue.photoTotalCount;
      if (!hasUploadingJob && !hasPartialAggregateProgress && !hasActivePhotoSync) {
        return { state: 'connecting' };
      }
    }
    if (queue?.running && queue.photoTotalCount !== undefined && queue.photoTotalCount > 0) {
      return {
        state: 'syncing',
        progress: progress(BigInt(queue.photoCompletedCount ?? 0), BigInt(queue.photoTotalCount), 'operations'),
      };
    }
    if (queue?.acknowledgedBytes !== undefined && queue?.totalBytes !== undefined && BigInt(queue.totalBytes) > 0n) {
      return { state: 'syncing', progress: progress(BigInt(queue.acknowledgedBytes), BigInt(queue.totalBytes), 'bytes') };
    }
    const jobs = queue?.jobs ?? [];
    const known = !queue?.hasMore && jobs.length > 0 && jobs.every(j => j.totalBytes !== undefined);
    return { state: 'syncing', progress: known ? progress(jobs.reduce((n, j) => n + BigInt(j.acknowledgedBytes), 0n), jobs.reduce((n, j) => n + BigInt(j.totalBytes!), 0n), 'bytes') : undefined };
  }
  if (errors.length || runFailed || webdav?.run?.state === 'exhausted') return { state: 'error' };
  if (value.sourceCount === 0) return { state: 'setup' };
  if (!pc && !dav) return { state: value.pcSelected === null || value.webdav === null ? 'waiting' : 'setup' };
  if (folderPending && !dav) return { state: 'waiting' };
  if (value.queue?.automaticPaused || queue?.run?.state === 'paused' || queue?.automaticRun?.state === 'paused' || webdav?.run?.state === 'paused') return { state: 'waiting' };
  if (value.pcSelected === null || value.webdav === null) return { state: 'waiting' };
  const pcAllCompleted = !!queue && (queue.completedJobs !== undefined
    ? BigInt(queue.totalJobs) > 0n && queue.completedJobs === queue.totalJobs
    : !queue.hasMore && queue.jobs.length > 0 && queue.jobs.every(j => j.state === 'completed'));
  const pcDone = !pc || (!folderPending && queue?.run?.state === 'finished' && pcAllCompleted);
  const davDone = !dav || (webdav?.run?.state === 'finished' && BigInt(webdav.run.counts.operations) > 0n && webdav.run.counts.completedOperations === webdav.run.counts.operations);
  // "safe" describes only native-confirmed observed runs, never whole-library coverage.
  return { state: pcDone && davDone ? 'safe' : 'waiting' };
}
