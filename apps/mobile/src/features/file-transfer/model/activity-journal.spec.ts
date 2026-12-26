import type { FileJob, FileQueue } from '../../../shared/api/file-transfer';
import { activityNowJobs, activityPastJobs } from './activity-journal';

const job = (id: string, state: FileJob['state']): FileJob => ({ id, sourceId: `source-${id}`, recordId: 'AAAAAAAAAAAAAAAAAAAAAA', name: `${id}.bin`, state,
  acknowledgedBytes: state === 'completed' ? '4' : '0', totalBytes: '4' });
// Native order is intentionally not chronological; the projection must keep it untouched.
const mixed: FileQueue = { running: true, totalJobs: '8', hasMore: false, jobs: [
  job('j-queued', 'queued'), job('j-done-b', 'completed'), job('j-preparing', 'preparing'), job('j-paused', 'paused'),
  job('j-uploading', 'uploading'), job('j-blocked', 'blocked'), job('j-done-a', 'completed'), job('j-deleted', 'owner_deleted'),
] };
const ids = (jobs: FileJob[]) => jobs.map(({ id }) => id);

it('projects one mixed native snapshot into Now and Past sets without reordering or mutating it', () => {
  const snapshot = JSON.stringify(mixed);
  expect(ids(activityNowJobs(mixed))).toEqual(['j-queued', 'j-preparing', 'j-paused', 'j-uploading', 'j-blocked', 'j-deleted']);
  expect(ids(activityPastJobs(mixed, 'all'))).toEqual(['j-done-b', 'j-paused', 'j-blocked', 'j-done-a', 'j-deleted']);
  expect(ids(activityPastJobs(mixed, 'done'))).toEqual(['j-done-b', 'j-done-a']);
  expect(ids(activityPastJobs(mixed, 'issues'))).toEqual(['j-paused', 'j-blocked', 'j-deleted']);
  expect(JSON.stringify(mixed)).toBe(snapshot);
});

it('never treats finalizing or fully acknowledged upload as a past success', () => {
  const pending: FileQueue = { running: true, totalJobs: '2', hasMore: false, jobs: [
    { ...job('j-full', 'uploading'), acknowledgedBytes: '4' }, { ...job('j-final', 'finalizing'), acknowledgedBytes: '4' },
  ] };
  expect(activityPastJobs(pending, 'all')).toEqual([]);
  expect(activityPastJobs(pending, 'done')).toEqual([]);
  expect(ids(activityNowJobs(pending))).toEqual(['j-full', 'j-final']);
});

it('keeps skipped jobs out of Now and Past > Done while showing them in Past > All', () => {
  const queue: FileQueue = { running: false, totalJobs: '3', hasMore: false, jobs: [
    job('j-done', 'completed'), job('j-skipped', 'skipped'), job('j-blocked', 'blocked'),
  ] };
  expect(ids(activityNowJobs(queue))).toEqual(['j-blocked']);
  expect(ids(activityPastJobs(queue, 'done'))).toEqual(['j-done']);
  expect(ids(activityPastJobs(queue, 'issues'))).toEqual(['j-blocked']);
  expect(ids(activityPastJobs(queue, 'all'))).toEqual(['j-done', 'j-skipped', 'j-blocked']);
});

it('hides technical photo manifest JSON rows except when blocked or paused', () => {
  const manifest = (id: string, state: FileJob['state']): FileJob => ({
    ...job(id, state),
    name: `kloda-photo-v1-dev-${id}-1.json`,
  });
  const queue: FileQueue = {
    running: true,
    totalJobs: '7',
    hasMore: false,
    jobs: [
      job('photo-ok', 'completed'),
      manifest('m-done', 'completed'),
      manifest('m-up', 'uploading'),
      manifest('m-del', 'owner_deleted'),
      manifest('m-skip', 'skipped'),
      manifest('m-blk', 'blocked'),
      manifest('m-pause', 'paused'),
    ],
  };
  expect(ids(activityNowJobs(queue))).toEqual(['m-blk', 'm-pause']);
  expect(ids(activityPastJobs(queue, 'all'))).toEqual(['photo-ok', 'm-blk', 'm-pause']);
  expect(ids(activityPastJobs(queue, 'done'))).toEqual(['photo-ok']);
  expect(ids(activityPastJobs(queue, 'issues'))).toEqual(['m-blk', 'm-pause']);
});
