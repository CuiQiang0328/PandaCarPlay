-- D1 建表：wrangler d1 execute panda-license --remote --file=schema.sql
CREATE TABLE IF NOT EXISTS codes (
  code        TEXT PRIMARY KEY,
  seats       INTEGER NOT NULL DEFAULT 2,
  expires_at  INTEGER NOT NULL DEFAULT 0,
  status      TEXT NOT NULL DEFAULT 'active',
  note        TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS devices (
  code         TEXT NOT NULL,
  device_id    TEXT NOT NULL,
  activated_at INTEGER NOT NULL DEFAULT 0,
  last_seen    INTEGER NOT NULL DEFAULT 0,
  used_seconds INTEGER NOT NULL DEFAULT 0,
  build_tag    TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (code, device_id)
);

CREATE INDEX IF NOT EXISTS idx_devices_code ON devices(code);
CREATE INDEX IF NOT EXISTS idx_devices_last_seen ON devices(last_seen);
