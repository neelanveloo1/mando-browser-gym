// These contracts cover the records observable via Workday, never the whole tenant.
type RecordData = { readonly [key: string]: unknown }
type Target = { readonly id: string; readonly data: RecordData }
type Undo = { readonly index: number; readonly row: Target; readonly original?: Target }
export type JournalEntry = {
  phase: 'forward' | 'restore'
  operation: string
  source?: string
  target?: string
  before?: string
  after?: string
  status: 'pending' | 'rejected' | 'unverified' | 'verified' | 'manual'
}
export function journalEntry(phase: JournalEntry['phase'], operation: string, before?: string): JournalEntry {
  return { phase, operation, before, status: 'pending' }
}

const object = (x: unknown): x is RecordData =>
  !!x && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype
const identifier = (x: unknown) =>
  typeof x === 'string' && x !== '' && x.trim() === x && !['undefined', 'null'].includes(x)

// JSON hashing drops undefined, coerces non-finite numbers, and silently fills sparse arrays.
export function complete(value: unknown): boolean {
  if (Array.isArray(value)) {
    const keys = Object.keys(value)
    return keys.length === value.length && keys.every((key, i) => key === String(i) && complete(value[i]))
  }
  if (!object(value))
    return value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)
  if (Object.hasOwn(value, 'ids')) {
    const ids = value.ids
    if (!object(ids) || !identifier(ids.WID) || !Object.values(ids).every(identifier)) return false
  }
  return Object.values(value).every(complete)
}

function links(value: unknown, ids: Set<string>): void {
  if (!value || typeof value !== 'object') return
  if (object(value) && object(value.ids) && typeof value.ids.WID === 'string') ids.add(value.ids.WID)
  for (const child of Object.values(value)) links(child, ids)
}

// Restore parents before children. For removals the inverse holds. Prefer the most recent
// mutation whenever dependencies leave a choice. Never guess when a link is ambiguous.
export function rollbackOrder<T extends Undo>(changes: readonly T[], phase: 'edit' | 'remove'): T[] {
  const byId = new Map<string, T>()
  const needs = new Map<T, Set<T>>()
  for (const change of [...changes].sort((a, b) => b.index - a.index)) {
    if (byId.has(change.row.id)) throw Error('Ambiguous rollback identity.')
    byId.set(change.row.id, change)
    needs.set(change, new Set())
  }
  for (const change of changes) {
    const refs = new Set<string>()
    links((change.original ?? change.row).data, refs)
    for (const id of refs) {
      const target = byId.get(id)
      if (!target || target === change) continue
      if (phase === 'edit') needs.get(change)?.add(target)
      else needs.get(target)?.add(change)
    }
  }
  const ordered: T[] = []
  while (needs.size) {
    const found = [...needs].find(([, deps]) => deps.size === 0)
    if (!found) throw Error('Rollback dependency cycle.')
    const [next] = found
    ordered.push(next)
    needs.delete(next)
    for (const deps of needs.values()) deps.delete(next)
  }
  return ordered
}
