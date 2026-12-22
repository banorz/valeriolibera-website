-- Limiti antispam: da applicare UNA volta a un database creato prima che
-- schema.sql avesse la colonna ip_hash. Per un database nuovo basta schema.sql.
ALTER TABLE messages ADD COLUMN ip_hash TEXT;
CREATE INDEX IF NOT EXISTS messages_ip_hash ON messages (ip_hash);
CREATE TABLE IF NOT EXISTS limit_alerts (
  day TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);
