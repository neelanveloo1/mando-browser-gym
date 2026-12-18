CREATE TABLE browser_credit (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  checked INTEGER NOT NULL,
  allowed INTEGER NOT NULL CHECK (allowed IN (0,1))
);
