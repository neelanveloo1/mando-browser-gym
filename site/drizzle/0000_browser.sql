CREATE TABLE browser_session (
  hash TEXT PRIMARY KEY,
  endpoint TEXT,
  started INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  requests INTEGER DEFAULT 0 NOT NULL
);
