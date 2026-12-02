CREATE TABLE IF NOT EXISTS signals (
  pair_tag TEXT NOT NULL,
  session_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('pc', 'phone')),
  spki_fp TEXT NOT NULL,
  spki_der TEXT NOT NULL,
  payload_b64 TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (pair_tag, session_id, role)
);

CREATE INDEX IF NOT EXISTS idx_signals_pair_role_exp
  ON signals (pair_tag, role, expires_at);

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS turn_usage (
  month_key TEXT PRIMARY KEY,
  reported_bytes INTEGER NOT NULL DEFAULT 0,
  issued_tickets INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
