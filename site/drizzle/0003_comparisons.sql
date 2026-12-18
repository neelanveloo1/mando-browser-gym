ALTER TABLE browser_session ADD COLUMN runner TEXT;
CREATE UNIQUE INDEX gym_runner ON browser_session(runner);
CREATE TABLE gym_run (
  owner TEXT PRIMARY KEY REFERENCES browser_session(hash) ON DELETE CASCADE,
  tenant TEXT NOT NULL,
  attempt TEXT NOT NULL,
  exclusive INTEGER NOT NULL
);
CREATE INDEX gym_run_tenant ON gym_run(tenant);
CREATE TABLE gym_baseline (
  series TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL
);
