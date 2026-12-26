import { photoManifestPrefix, type FileJob, type FileJobState, type FileQueue } from '../../../shared/api/file-transfer';

export type ActivityTab = 'now' | 'past';
export type ActivityFilter = 'all' | 'done' | 'issues';

// Retained problem states are both pending work (Now) and the journal's latest result (Past).
// They are not separate events or failed sessions; only native `completed` is a success.
const issueStates: ReadonlySet<FileJobState> = new Set(['paused', 'blocked', 'owner_deleted']);

export function isPhotoManifestJob(job: Pick<FileJob, 'name'>): boolean {
  return job.name.startsWith(photoManifestPrefix);
}

function isVisibleActivityJob(job: FileJob): boolean {
  return !isPhotoManifestJob(job) || job.state === 'blocked' || job.state === 'paused';
}

export function isActivityIssue(job: FileJob): boolean {
  return issueStates.has(job.state);
}

// Read-only projections over one verified queue snapshot: native order, IDs and ACK values are kept as-is.
export function activityNowJobs(queue: FileQueue): FileJob[] {
  return queue.jobs.filter((job) => isVisibleActivityJob(job) && job.state !== 'completed' && job.state !== 'skipped');
}

export function activityPastJobs(queue: FileQueue, filter: ActivityFilter): FileJob[] {
  return queue.jobs.filter((job) => {
    if (!isVisibleActivityJob(job)) return false;
    const done = job.state === 'completed';
    if (filter === 'done') return done;
    if (filter === 'issues') return isActivityIssue(job);
    return done || isActivityIssue(job) || job.state === 'skipped';
  });
}
