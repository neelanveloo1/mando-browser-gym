-- A dirty scope survives runner loss. Only a new matching comparison can reclaim it.
ALTER TABLE gym_baseline ADD COLUMN lease TEXT;
