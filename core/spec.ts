import { createHash } from 'node:crypto'
import { z } from 'zod'

export const versions = { evaluator: '2.0.0', spec: 2, evidence: 1, schema: 'v47.1' } as const
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  )
}
export const hash = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex')
const text = z
  .string()
  .min(1)
  .refine((x) => x.trim() === x)
const key = text.refine((x) => !['__proto__', 'constructor', 'prototype'].includes(x))
const path = z.array(key).min(1)
const source = { source: key }
const identifier = text.refine((v) => !['null', 'undefined'].includes(v))
const row = { ...source, wid: identifier }
const dated = { date: z.iso.date().optional(), datePath: path.optional() }
const field = { ...row, ...dated, path, value: z.json() }
const rule = z
  .discriminatedUnion('op', [
    z.strictObject({ op: z.enum(['equals', 'changedTo', 'outcome']), ...field }),
    z.strictObject({ op: z.literal('link'), ...row, ...dated, path, value: identifier, target: key }),
    z.strictObject({ op: z.literal('absent'), ...row, path: path.optional() }),
    z.strictObject({ op: z.literal('created'), ...row, value: z.record(key, z.json()).optional() }),
    z.strictObject({ op: z.enum(['deleted', 'unchanged']), ...row }),
    z.strictObject({ op: z.enum(['membership', 'collection', 'unknown']), ...source }),
    z.strictObject({ op: z.literal('count'), ...source, value: z.int().nonnegative() }),
    z.strictObject({ op: z.literal('delta'), ...source, value: z.int() }),
    z.strictObject({ op: z.literal('unique'), ...source, path }),
    z.strictObject({
      op: z.literal('only'),
      ...source,
      allowed: z.array(z.strictObject({ wid: identifier, paths: z.array(path).min(1) })),
    }),
  ])
  .refine((p) => 'date' in p === 'datePath' in p, 'Supply both effective date and path')
export type Predicate = z.infer<typeof rule>
const criterion = z.strictObject({
  id: key,
  group: text,
  objective: text,
  post: rule,
  pre: z.array(rule).default([]),
  dependsOn: z.array(key).default([]),
  weight: z.number().positive().default(1),
  critical: z.boolean().default(false),
  constraint: z.boolean().default(false),
  covers: z.array(key).default([]),
})
export type Criterion = z.infer<typeof criterion>
const specification = z.strictObject({
  task: text,
  tenant: text,
  criteria: z.array(criterion).min(1),
  origin: z.enum(['gold', 'generated']).default('gold'),
  requirements: z.array(z.strictObject({ id: key, quote: text })).default([]),
})
export type Spec = z.infer<typeof specification>
export const required = (p: Predicate) =>
  p.op === 'unknown' ? [] : p.op === 'link' ? [p.source, p.target] : [p.source]
export function resources(s: Spec) {
  return [...new Set(s.criteria.flatMap((c) => [...c.pre, c.post].flatMap(required)))].sort()
}

// Independent of the author and the actor. Refuse inconsistent executable clauses.
export function validateSpec(raw: unknown): Spec {
  if (!safeJSON(raw)) throw Error('Unsafe input')
  const s = specification.parse(raw)
  const ids = new Set<string>(),
    weights = new Map<string, number>(),
    assertions = new Map<string, string>()
  const clauses = new Set(s.requirements.map((r) => r.id))
  if (clauses.size !== s.requirements.length) throw Error('Duplicate requirement')
  for (const req of s.requirements)
    if (!s.task.includes(req.quote) || !s.criteria.some((c) => c.covers.includes(req.id)))
      throw Error('Uncovered requirement ' + req.id)
  const pendingCriteria = s.criteria
  const pending = new Map(s.criteria.map((c) => [c.id, c]))
  if (pending.size !== s.criteria.length) throw Error('Duplicate criterion')
  s.criteria = []
  while (pending.size) {
    const c = [...pending.values()].find((x) => x.dependsOn.every((d) => ids.has(d)))
    if (!c) throw Error('Missing dependency or cycle')
    pending.delete(c.id)
    s.criteria.push(c)
    ids.add(c.id)
    if (c.covers.some((k) => !clauses.has(k))) throw Error('Unsupported requirement')
    if (weights.has(c.group) && weights.get(c.group) !== c.weight) throw Error('Inconsistent outcome weight')
    weights.set(c.group, c.weight)
    if (
      c.pre.some((p) =>
        [
          'changedTo',
          'outcome',
          'created',
          'deleted',
          'delta',
          'unchanged',
          'collection',
          'membership',
          'only',
          'unknown',
        ].includes(p.op),
      )
    )
      throw Error('Precondition needs a state predicate')
    const p = c.post
    if (p.op === 'only') c.constraint = true
    if (p.op === 'unknown') continue
    if (p.op === 'changedTo' || p.op === 'outcome' || p.op === 'created' || p.op === 'deleted') {
      for (const { post: limit } of pendingCriteria) {
        if (limit.op !== 'only' || limit.source !== p.source) continue
        if (
          !limit.allowed.some(
            (x) =>
              x.wid === p.wid &&
              x.paths.some(
                (path) => canonical(path) === '["*"]' || ('path' in p && canonical(path) === canonical(p.path)),
              ),
          )
        )
          throw Error('Forbidden mutation ' + c.id)
      }
    }
    const put = (slot: string[], value: unknown, source = p.source) => {
      const k = canonical([source, ...slot]),
        v = canonical(value)
      if (assertions.has(k) && assertions.get(k) !== v) throw Error('Conflicting requirements for ' + c.id)
      assertions.set(k, v)
    }
    if (p.op === 'collection') put(['preserve-all'], true)
    if (['changedTo', 'outcome', 'created', 'deleted'].includes(p.op)) put(['preserve-all'], false)
    if (p.op === 'collection' || p.op === 'membership' || (p.op === 'delta' && p.value === 0)) put(['members'], true)
    if (p.op === 'created' || p.op === 'deleted') put(['members'], false)
    if (p.op === 'link') put(['exists', p.value], true, p.target)
    if ('wid' in p) {
      put(['exists', p.wid], !(p.op === 'deleted' || (p.op === 'absent' && !p.path)))
      if ('path' in p && p.path) put(['field', p.wid, ...p.path], p.op === 'absent' ? [] : [p.value])
      if ('datePath' in p && p.datePath) put(['field', p.wid, ...p.datePath], [p.date])
      if (p.op === 'changedTo' || p.op === 'outcome' || p.op === 'created' || p.op === 'deleted')
        put(['preserve', p.wid], false)
      if (p.op === 'unchanged') put(['preserve', p.wid], true)
    }
    if (p.op === 'count' || p.op === 'delta') put([p.op], p.value)
    if (p.op === 'collection' || p.op === 'membership') put(['delta'], 0)
  }
  if (!Number.isFinite([...weights.values()].reduce((a, b) => a + b))) throw Error('Invalid total weight')
  return s
}

// Structural review cannot certify interpretation of an arbitrary business request.
export function reviewSpec(raw: unknown) {
  const spec = validateSpec(raw)
  const issues: string[] = []
  let uncovered = spec.task
  for (const { quote } of spec.requirements) uncovered = uncovered.replace(quote, ' ')
  if (!spec.requirements.length) issues.push('No independent requirement inventory. Verify the full task manually.')
  else if (/[\p{L}\p{N}]/u.test(uncovered)) issues.push('Unmapped task text · ' + uncovered.trim())
  for (const c of spec.criteria) {
    if (spec.requirements.length && !c.covers.length) issues.push('No supporting requirement · ' + c.id)
    if (c.post.op === 'unknown') issues.push('Requires adjudication · ' + c.id)
    if (c.post.op === 'count' || c.post.op === 'delta') issues.push('Check aggregate intent · ' + c.id)
    if (c.post.op === 'outcome') issues.push('Verify downstream causality · ' + c.id)
  }
  return issues
}

function safeJSON(v: unknown): boolean {
  if (Array.isArray(v)) return Object.keys(v).length === v.length && v.every(safeJSON)
  if (!v || typeof v !== 'object')
    return v === null || typeof v === 'boolean' || typeof v === 'string' || Number.isFinite(v)
  return (
    (Object.getPrototypeOf(v) === null || Object.getPrototypeOf(v) === Object.prototype) &&
    Object.entries(v).every(([k, x]) => k !== '__proto__' && safeJSON(x))
  )
}
const record = z
  .strictObject({
    ids: z.record(key, identifier).refine((ids) => Object.hasOwn(ids, 'WID')),
    data: z
      .record(key, z.json())
      .refine((d) => Object.keys(d).length > 0 && Object.keys(d).every((k) => k !== '*' && !k.startsWith('$'))),
    name: z.string().optional(),
    type: text.optional(),
    id: text.optional(),
  })
  .refine((x) => !x.id || x.id === x.ids.WID)
const collection = z.strictObject({
  records: z.array(record),
  total: z.int().nonnegative(),
  complete: z.literal(true),
  stale: z.literal(false).optional(),
})
export type Row = z.infer<typeof record>
export type State = Record<string, z.infer<typeof collection>>
export type Index = Map<string, Map<string, Row>>
export function index(raw: unknown): Index {
  const out: Index = new Map()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [name, input] of Object.entries(raw)) {
    if (!safeJSON(input)) continue
    const parsed = collection.safeParse(input)
    if (!parsed.success) continue
    const { records, total } = parsed.data
    const map = new Map(records.map((r) => [r.ids.WID!, r]))
    if (records.length === total && map.size === total) out.set(name, map)
  }
  return out
}
// Match the coordinator's two-level digest without sharing its mutable maps.
export function fingerprint(state: Index) {
  return hash(
    [...state.keys()].sort().map((name) => {
      const rows = state.get(name)!
      return [name, hash([...rows.keys()].sort().map((wid) => rows.get(wid)))]
    }),
  )
}
function immutable<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) immutable(child)
    Object.freeze(value)
  }
  return value
}
export function freezeSpec(raw: unknown, before: unknown) {
  const spec = validateSpec(raw)
  const baseline = index(before)
  if (
    !before ||
    typeof before !== 'object' ||
    Array.isArray(before) ||
    Object.keys(before).length !== baseline.size ||
    resources(spec).some((n) => !baseline.has(n))
  )
    throw Error('Incomplete baseline')
  const body = { ...spec, versions, baseline: fingerprint(baseline) }
  return immutable({ ...body, id: hash(body) })
}
export type Plan = ReturnType<typeof freezeSpec>
