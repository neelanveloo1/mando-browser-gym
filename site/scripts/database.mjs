// Run the hosted session schema against process-local SQLite in development and tests.
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const db = new DatabaseSync(':memory:')
db.exec(readFileSync(new URL('../drizzle/0000_browser.sql', import.meta.url), 'utf8'))

export const DB = {
  prepare(sql) {
    const query = db.prepare(sql)
    return { bind: (...args) => ({ first: () => query.get(...args), run: () => query.run(...args) }) }
  },
}
