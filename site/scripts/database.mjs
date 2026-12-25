// Run the hosted session schema against process-local SQLite in development and tests.
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const db = new DatabaseSync(':memory:')
const migrations = new URL('../drizzle/', import.meta.url)
for (const file of readdirSync(migrations).filter(f => f.endsWith('.sql')).sort())
  db.exec(readFileSync(new URL(file, migrations), 'utf8'))

export const DB = {
  prepare(sql) {
    const query = db.prepare(sql)
    return { bind: (...args) => ({ first: () => query.get(...args), all: () => ({results:query.all(...args)}), run: () => query.run(...args) }) }
  },
}
