ALTER TABLE gym_baseline ADD COLUMN tenant TEXT;
ALTER TABLE gym_baseline ADD COLUMN task TEXT;
ALTER TABLE gym_baseline ADD COLUMN resource TEXT;
CREATE INDEX gym_watch ON gym_baseline(tenant,task);
