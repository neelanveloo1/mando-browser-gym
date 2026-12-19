import { hash, index } from './spec.ts'
import type { JournalEntry } from '../restoration.ts'

// Check each evidence transition against the runner's per-collection digest chain.
// Browser-only restoration has no such chain and is reviewed separately.
export function verifiedJournal(before: unknown, after: unknown, journal: JournalEntry[]) {
  if (!Array.isArray(journal)) return false
  const start = index(before),
    end = index(after)
  if (start.size !== end.size) return false
  for (const entry of journal) {
    if (!entry?.source || !start.has(entry.source) || !entry.operation) return false
    if (entry.phase !== 'forward' && entry.phase !== 'restore') return false
    if (entry.status === 'rejected' && entry.phase === 'forward') continue
    if (entry.status !== 'verified' || !entry.after || !entry.target) return false
  }
  for (const [source, rows] of start) {
    const final = end.get(source)
    if (!final || rows.size !== final.size) return false
    const base = hash([...rows.keys()].sort().map((id) => rows.get(id)))
    const observed = hash([...final.keys()].sort().map((id) => final.get(id)))
    let current = base,
      restoring = false
    const edits = new Set<string>(),
      undo = new Set<string>()
    for (const e of journal.filter((e) => e.source === source)) {
      if (e.before !== current) return false
      if (e.phase === 'restore' && !restoring) {
        if (current !== observed) return false
        restoring = true
      }
      if (restoring && e.phase !== 'restore') return false
      if (e.status === 'rejected') continue
      current = e.after!
      if (restoring) undo.add(e.target!)
      else edits.add(e.target!)
    }
    if (current !== base || (!restoring && observed !== base)) return false
    for (const [wid, row] of rows) {
      if (!final.has(wid)) return false
      if (hash(row) === hash(final.get(wid))) continue
      const target = hash([source, wid])
      if (!edits.has(target) || !undo.has(target)) return false
    }
  }
  return true
}
