import { canonical, required, type Predicate, type Row, type Index } from './spec.ts'

type Check = { verdict: 'PASS' | 'FAIL' | 'UNKNOWN'; reason: string; actual?: unknown }
const unknown = (reason: string): Check => ({ verdict: 'UNKNOWN', reason })
const result = (ok: boolean, actual: unknown, reason: string): Check => ({
  verdict: ok ? 'PASS' : 'FAIL',
  actual,
  reason,
})
const same = (a: unknown, b: unknown) => canonical(a) === canonical(b)
function field(obj: unknown, path: string[]): unknown {
  for (const k of path) {
    if (Array.isArray(obj) && !/^\d+$/.test(k)) return undefined
    if (!obj || typeof obj !== 'object' || !Object.hasOwn(obj, k)) return undefined
    obj = (obj as Record<string, unknown>)[k]
  }
  return obj
}
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
function diff(a: unknown, b: unknown, path: string[]): string[][] {
  if (same(a, b)) return []
  if (!object(a) || !object(b)) return [path]
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].sort().flatMap((k) => diff(a[k], b[k], [...path, k]))
}
type Rows = Map<string, Row>
export function changes(a: Rows, b: Rows) {
  return [...new Set([...a.keys(), ...b.keys()])].sort().flatMap((wid) => {
    const old = a.get(wid),
      next = b.get(wid)
    if (!old || !next) return [{ wid, path: ['*'], before: old ?? null, after: next ?? null, had: !!old, has: !!next }]
    const pair = (before: unknown, after: unknown) => ({
      before: before ?? null,
      after: after ?? null,
      had: before !== undefined,
      has: after !== undefined,
    })
    const paths = diff(old.data, next.data, [])
    const meta = diff({ ...old, data: null }, { ...next, data: null }, [])
    return [
      ...paths.map((path) => ({ wid, path, ...pair(field(old.data, path), field(next.data, path)) })),
      ...meta.map(([k, ...tail]) => ({
        wid,
        path: ['$' + k, ...tail],
        ...pair(field(old, [k!, ...tail]), field(next, [k!, ...tail])),
      })),
    ]
  })
}

export function execute(p: Predicate, before: Index, after: Index): Check {
  for (const name of required(p))
    if (!before.has(name) || !after.has(name)) return unknown('Missing or incomplete collection ' + name)
  const a = before.get(p.source)!,
    b = after.get(p.source)!
  const members = () => a.size === b.size && [...a.keys()].every((k) => b.has(k))
  switch (p.op) {
    case 'unknown':
      return unknown('No executable evidence for this outcome')
    case 'count':
      return result(b.size === p.value, b.size, 'Final cardinality only')
    case 'delta':
      return result(
        b.size - a.size === p.value && (p.value !== 0 || members()),
        { delta: b.size - a.size, sameMembers: members() },
        'Net count, including identity for zero delta',
      )
    case 'membership':
      return result(members(), [...b.keys()].sort(), 'Exact WID set')
    case 'collection':
    case 'only': {
      const violations = changes(a, b).filter(
        ({ wid, path }) =>
          p.op !== 'only' ||
          !p.allowed.some((rule) => rule.wid === wid && rule.paths.some((x) => same(x, ['*']) || same(x, path))),
      )
      if (
        violations.length &&
        p.op === 'only' &&
        violations.every(
          (v) =>
            Array.isArray(v.after) &&
            object(v.before) &&
            p.allowed.some(
              (rule) => rule.wid === v.wid && rule.paths.some((path) => same(path.slice(0, v.path.length), v.path)),
            ),
        )
      )
        return unknown('Ambiguous repeated field at a scalar path')
      return result(violations.length === 0, violations, 'Changes outside permitted paths')
    }
    case 'unique': {
      const values = new Set<string>()
      for (const k of [...b.keys()].sort()) {
        const v = field(b.get(k)!.data, p.path)
        if (v == null || typeof v === 'object' || v === '') return unknown('Missing or ambiguous uniqueness key')
        if (values.has(canonical(v))) return result(false, v, 'Duplicate business key')
        values.add(canonical(v))
      }
      return result(true, values.size, 'Distinct keys')
    }
  }
  const old = a.get(p.wid),
    next = b.get(p.wid)
  switch (p.op) {
    case 'created':
      return result(
        !old && !!next && (p.value === undefined || same(next.data, p.value)),
        { existed: !!old, data: next?.data ?? null },
        'New WID and requested content',
      )
    case 'deleted':
      return result(!!old && !next, { existed: !!old, exists: !!next }, 'Original WID removed')
    case 'unchanged':
      return result(
        !!old && same(old, next),
        { before: old ?? null, after: next ?? null },
        'Complete record including IDs',
      )
    case 'absent': {
      if (!p.path) return result(!next, !!next, 'Record absence')
      if (!next || !object(field(next.data, p.path.slice(0, -1)))) return unknown('Missing parent')
      const value = field(next.data, p.path)
      return result(value === undefined, { present: value !== undefined, value: value ?? null }, 'Field absence')
    }
  }
  if (!next) return result(false, null, 'Required WID absent')
  const value = field(next.data, p.path)
  if (value === undefined) return unknown('Missing field')
  if (p.datePath) {
    const date = field(next.data, p.datePath)
    if (date === undefined) return unknown('Missing effective date')
    if (date !== p.date) return result(false, date, 'Wrong effective date')
  }
  if (p.op === 'link') {
    const exists = after.get(p.target)!.has(p.value)
    return result(value === p.value && exists, { value, exists }, 'Reference and target WID')
  }
  if (p.op === 'equals') return result(same(value, p.value), value, 'Exact typed value')
  const prior = field(old?.data, p.path)
  if (prior === undefined) return unknown('Missing prior value')
  return result(!same(prior, value) && same(value, p.value), { before: prior, after: value }, 'Observed transition')
}
