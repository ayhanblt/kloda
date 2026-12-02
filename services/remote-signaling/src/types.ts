export type PeerRole = 'pc' | 'phone';
export type SignalAction = 'poll' | 'offer' | 'answer' | 'answer-poll' | 'turn-ticket';

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta?: { changes?: number } }>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
}

export interface Env {
  DB: D1Database;
  CHALLENGE_HMAC_SECRET?: string;
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
  CF_ACCOUNT_ID?: string;
  CF_ANALYTICS_TOKEN?: string;
  TURN_MONTHLY_CAP_BYTES?: string;
  TURN_TICKET_TTL_SECONDS?: string;
  SIGNAL_TTL_SECONDS?: string;
}

export interface IceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

export interface SignalRow {
  pair_tag: string;
  session_id: string;
  role: PeerRole;
  spki_fp: string;
  spki_der: string;
  payload_b64: string;
  created_at: number;
  expires_at: number;
}

export interface TurnUsageRow {
  month_key: string;
  reported_bytes: number;
  issued_tickets: number;
  updated_at: number;
}
