ALTER TABLE browser_session ADD COLUMN renew_after INTEGER NOT NULL DEFAULT 0;
CREATE TABLE browser_interval (
  id TEXT PRIMARY KEY,
  issued INTEGER NOT NULL
);
CREATE INDEX browser_interval_time ON browser_interval(issued);
