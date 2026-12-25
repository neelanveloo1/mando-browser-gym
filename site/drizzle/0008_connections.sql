CREATE TABLE gym_connection (
  account TEXT NOT NULL,
  id TEXT NOT NULL CHECK (id IN ('login', 'claude', 'openai', 'gemini')),
  tenant TEXT,
  sealed TEXT NOT NULL,
  PRIMARY KEY (account, id)
);

-- Pre-account browser saves can be linked to only one account.
CREATE TABLE gym_device_claim (
  device TEXT PRIMARY KEY,
  account TEXT NOT NULL
);
