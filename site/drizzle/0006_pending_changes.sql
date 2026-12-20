-- Keep changes has no inverse. A marker must outlive its browser session.
CREATE TABLE gym_pending (
  tenant TEXT NOT NULL,
  attempt TEXT NOT NULL,
  channel TEXT NOT NULL CHECK(channel IN ('api','browser')),
  step INTEGER NOT NULL,
  recorded INTEGER NOT NULL,
  PRIMARY KEY(tenant, attempt)
);
