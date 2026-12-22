-- Archivio facoltativo delle richieste (Cloudflare D1). Vedi README.md.
-- Schema completo, per un database nuovo. Quelli esistenti: migrations/.
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token TEXT NOT NULL UNIQUE,          -- parte segreta del link di lettura
  created_at TEXT NOT NULL,            -- ISO 8601, UTC
  type TEXT NOT NULL,
  lang TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL,
  details TEXT NOT NULL,               -- oggetto JSON con i codici del form
  message TEXT NOT NULL,
  notified INTEGER NOT NULL DEFAULT 0, -- 1 se almeno una notifica è partita
  ip_hash TEXT                         -- impronta dell'IP, diversa ogni giorno
);
CREATE INDEX IF NOT EXISTS messages_created_at ON messages (created_at);
CREATE INDEX IF NOT EXISTS messages_ip_hash ON messages (ip_hash);

-- Giorni (UTC) in cui è già partito l'avviso "limite raggiunto".
CREATE TABLE IF NOT EXISTS limit_alerts (
  day TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);
