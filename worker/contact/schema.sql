-- Archivio facoltativo delle richieste (Cloudflare D1). Vedi README.md.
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
  notified INTEGER NOT NULL DEFAULT 0  -- 1 se almeno una notifica è partita
);
CREATE INDEX IF NOT EXISTS messages_created_at ON messages (created_at);
