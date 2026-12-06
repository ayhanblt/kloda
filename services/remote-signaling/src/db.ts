import type { D1Database, PeerRole, SignalRow, TurnUsageRow } from './types.js';

export async function readOffers(db: D1Database, pairTag: string, nowSec: number): Promise<SignalRow[]> {
  const result = await db
    .prepare(
      `SELECT pair_tag, session_id, role, spki_fp, spki_der, payload_b64, created_at, expires_at
       FROM signals
       WHERE pair_tag = ?1 AND role = 'phone' AND expires_at > ?2
       ORDER BY created_at DESC
       LIMIT 8`,
    )
    .bind(pairTag, nowSec)
    .all<SignalRow>();
  return result.results;
}

export async function readSignal(
  db: D1Database,
  pairTag: string,
  sessionId: string,
  role: PeerRole,
  nowSec: number,
): Promise<SignalRow | null> {
  return db
    .prepare(
      `SELECT pair_tag, session_id, role, spki_fp, spki_der, payload_b64, created_at, expires_at
       FROM signals
       WHERE pair_tag = ?1 AND session_id = ?2 AND role = ?3 AND expires_at > ?4`,
    )
    .bind(pairTag, sessionId, role, nowSec)
    .first<SignalRow>();
}

export async function upsertSignal(
  db: D1Database,
  row: SignalRow,
  nowSec: number,
): Promise<void> {
  await db.prepare('DELETE FROM signals WHERE expires_at <= ?1').bind(nowSec).run();
  await db
    .prepare(
      `INSERT INTO signals (pair_tag, session_id, role, spki_fp, spki_der, payload_b64, created_at, expires_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
       ON CONFLICT(pair_tag, session_id, role) DO UPDATE SET
         spki_fp = excluded.spki_fp,
         spki_der = excluded.spki_der,
         payload_b64 = excluded.payload_b64,
         created_at = excluded.created_at,
         expires_at = excluded.expires_at`,
    )
    .bind(
      row.pair_tag,
      row.session_id,
      row.role,
      row.spki_fp,
      row.spki_der,
      row.payload_b64,
      row.created_at,
      row.expires_at,
    )
    .run();
}

export async function readTurnUsage(db: D1Database, monthKey: string): Promise<TurnUsageRow | null> {
  return db
    .prepare('SELECT month_key, reported_bytes, issued_tickets, updated_at FROM turn_usage WHERE month_key = ?1')
    .bind(monthKey)
    .first<TurnUsageRow>();
}

export async function saveTurnUsage(db: D1Database, row: TurnUsageRow): Promise<void> {
  await db
    .prepare(
      `INSERT INTO turn_usage (month_key, reported_bytes, issued_tickets, updated_at)
       VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(month_key) DO UPDATE SET
         reported_bytes = excluded.reported_bytes,
         issued_tickets = excluded.issued_tickets,
         updated_at = excluded.updated_at`,
    )
    .bind(row.month_key, row.reported_bytes, row.issued_tickets, row.updated_at)
    .run();
}

export async function cleanupExpiredRecords(
  db: D1Database,
  nowSec: number,
): Promise<{ deletedSignals: number; deletedRateLimits: number }> {
  const sigRes = await db.prepare('DELETE FROM signals WHERE expires_at <= ?1').bind(nowSec).run();
  const rlRes = await db.prepare('DELETE FROM rate_limits WHERE reset_at <= ?1').bind(nowSec).run();
  return {
    deletedSignals: Number(sigRes.meta?.changes ?? 0),
    deletedRateLimits: Number(rlRes.meta?.changes ?? 0),
  };
}
