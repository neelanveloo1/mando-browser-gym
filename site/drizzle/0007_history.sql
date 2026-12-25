ALTER TABLE browser_session ADD COLUMN account TEXT;

CREATE TABLE replay (
  account TEXT NOT NULL,
  id TEXT NOT NULL,
  source TEXT NOT NULL,
  started INTEGER NOT NULL,
  summary TEXT NOT NULL,
  review TEXT,
  complete INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account, id)
);
CREATE INDEX replay_history ON replay(account, started DESC, id DESC);
