-- One row per session. The page resends its whole summary as it grows, so each
-- report replaces the last one, where the file on the box appended.
-- WITHOUT ROWID and no extra indexes: every index is another row written, and
-- rows written per day is the limit that matters on the free plan.
CREATE TABLE sessions (
  session_id  TEXT PRIMARY KEY,
  pilot_id    TEXT NOT NULL,
  received_at TEXT NOT NULL,
  name        TEXT NOT NULL,
  build       TEXT NOT NULL,
  version     TEXT NOT NULL,
  armed_s     REAL NOT NULL,
  crashes     INTEGER NOT NULL,
  secure      INTEGER NOT NULL,
  isolated    INTEGER NOT NULL,
  maps        TEXT NOT NULL, -- JSON array, numbers already checked
  report      TEXT NOT NULL  -- the report as it was sent
) WITHOUT ROWID;

-- One row per page visit or radio-package download. v is a keyed one-way hash
-- of the visitor's address; the address itself is never stored.
CREATE TABLE events (
  id   INTEGER PRIMARY KEY,
  t    TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  ver  TEXT NOT NULL,
  v    TEXT NOT NULL,
  cc   TEXT NOT NULL,
  bot  INTEGER NOT NULL
);

-- The stats page's password (a hash) and the last setup link that was used.
CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) WITHOUT ROWID;
