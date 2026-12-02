import type { D1Database } from './types.js';

const ipBuckets = new Map<string, { count: number; resetAt: number }>();

export function checkMemoryIpLimit(ip: string, bucket: string, maxCount: number, windowSec: number, nowSec: number): boolean {
  const key = `${bucket}:${ip}`;
  const current = ipBuckets.get(key);
  if (!current || current.resetAt <= nowSec) {
    if (ipBuckets.size > 2000) ipBuckets.clear();
    ipBuckets.set(key, { count: 1, resetAt: nowSec + windowSec });
    return true;
  }
  if (current.count >= maxCount) return false;
  current.count += 1;
  return true;
}

export function resetMemoryLimitsForTest(): void {
  ipBuckets.clear();
}

export async function checkD1RateLimit(
  db: D1Database,
  bucketKey: string,
  maxCount: number,
  windowSec: number,
  nowSec: number,
): Promise<boolean> {
  const existing = await db
    .prepare('SELECT count, reset_at FROM rate_limits WHERE bucket_key = ?1')
    .bind(bucketKey)
    .first<{ count: number; reset_at: number }>();
  if (!existing || existing.reset_at <= nowSec) {
    await db
      .prepare('INSERT INTO rate_limits (bucket_key, count, reset_at) VALUES (?1, 1, ?2) ON CONFLICT(bucket_key) DO UPDATE SET count = 1, reset_at = excluded.reset_at')
      .bind(bucketKey, nowSec + windowSec)
      .run();
    return true;
  }
  if (existing.count >= maxCount) return false;
  await db
    .prepare('UPDATE rate_limits SET count = count + 1 WHERE bucket_key = ?1')
    .bind(bucketKey)
    .run();
  return true;
}
