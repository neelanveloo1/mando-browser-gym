import { createHash } from 'node:crypto'
import { GymError, requireThat } from './browser.mjs'
import { requestXML, resolve } from './workday.mjs'
import { complete } from './restoration.ts'

export const digest = (value) =>
  createHash('sha256')
    .update(
      JSON.stringify(value, (_, v) =>
        v && typeof v === 'object' && !Array.isArray(v)
          ? Object.fromEntries(
              Object.keys(v)
                .sort()
                .map((k) => [k, v[k]]),
            )
          : v,
      ),
    )
    .digest('hex')

export const conflict = 'Workday changed outside the recorded edits. Check the original records before retrying.'
const sortedRows = (rows) => [...rows.keys()].sort().map((id) => rows.get(id))
export const rowDigest = (rows) => digest(sortedRows(rows))

// Record identity is a WID within one service and object type. Names are presentation only.
export async function snapshot(plan, workday, signal) {
  const { read, type, include, paged } = plan
  const rows = new Map()
  const incomplete = 'Cannot read complete records from ' + read + '.'
  let total, pages
  for (let page = 1; ; page++) {
    signal.throwIfAborted()
    const options = paged ? { page, count: 100, include } : { include }
    const result = await workday(read, options, signal, [], { snapshot: plan })
    total ??= result.total
    pages ??= result.pages
    requireThat(
      !result.error &&
        !result.redacted &&
        !result.partial &&
        !result.stale &&
        (result.complete === undefined || result.complete === true) &&
        (result.page === undefined || page === result.page) &&
        Array.isArray(result.records) &&
        Number.isSafeInteger(total) &&
        total >= 0 &&
        Number.isSafeInteger(pages) &&
        pages >= Number(total > 0) &&
        pages <= Math.max(total, 1) &&
        (paged || pages <= 1) &&
        total === result.total &&
        pages === result.pages &&
        (!total || result.records.length),
      incomplete,
    )
    for (const row of result.records) {
      requireThat(complete(row) && row?.ids, incomplete)
      const id = row.ids.WID
      const data = row.data
      requireThat(
        typeof id === 'string' &&
          id &&
          !rows.has(id) &&
          data &&
          typeof data === 'object' &&
          !Array.isArray(data) &&
          Object.keys(data).length,
        incomplete,
      )
      const name = row.name || data.Name || data[type + '_Name'] || data.ID || id
      rows.set(id, structuredClone({ type, id, name, ids: row.ids, data }))
    }
    if (page >= pages) break
  }
  requireThat(rows.size === total, incomplete)
  return { rows, fingerprint: rowDigest(rows) }
}

function requestData(value, expected) {
  if (Array.isArray(value)) return value.map((v, i) => requestData(v, expected?.[i]))
  if (Array.isArray(expected) && expected.length === 1) expected = expected[0]
  if (!value || typeof value !== 'object') return value
  if (value.ids) {
    requireThat(value.ids.WID, 'A linked record has no Workday ID.')
    const type = expected?.type ?? 'WID'
    requireThat(Object.hasOwn(value.ids, type), 'Cannot verify this linked record.')
    return { type, id: value.ids[type] }
  }
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k.replace(/^@_/, '@'), requestData(v, expected?.[k])]),
  )
}
export function inverse(plan, original) {
  const body = {
    [plan.ref]: { type: 'WID', id: original.id },
    [plan.data]: requestData(original.data),
  }
  // Validate the inverse against the exact service before allowing the forward edit.
  try {
    requestXML(resolve(plan.write), { body })
  } catch {
    throw new GymError('This record cannot round-trip through ' + plan.write + '.')
  }
  return { body }
}
export const same = (a, b) => digest(a ?? null) === digest(b ?? null)

function changedRows(before, after) {
  const changed = []
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(id),
      b = after.get(id)
    if (!same(a, b)) changed.push({ before: a ?? null, after: b ?? null })
  }
  return changed
}

// Keep only changed fields in the replay. Full snapshots stay in the runner.
export function recordChanges(run, source, before, after, late) {
  const rows = changedRows(before.rows, after.rows).map(({ before: a, after: b }) => {
    const row = b || a,
      fields = []
    function compare(path, x, y) {
      if (x === y) return
      if (x && y && typeof x === 'object' && typeof y === 'object' && Array.isArray(x) === Array.isArray(y)) {
        for (const key of new Set([...Object.keys(x), ...Object.keys(y)]))
          compare(
            [...path, key],
            Object.hasOwn(x, key) ? x[key] : undefined,
            Object.hasOwn(y, key) ? y[key] : undefined,
          )
      } else fields.push({ path, before: x, after: y })
    }
    compare([], a?.data ?? {}, b?.data ?? {})
    if (a && b) {
      compare(['ids'], a.ids, b.ids)
      if (!fields.some((f) => f.before === a.name && f.after === b.name)) compare(['Display name'], a.name, b.name)
    }
    return { id: row.id, name: row.name, kind: !a ? 'Created' : !b ? 'Removed' : 'Edited', fields }
  })
  run.diff ??= []
  run.diff.push({ source, late, rows })
}

export function receiptWID(plan, response) {
  const refs = Object.keys(response ?? {}).filter((k) => k.endsWith('_Reference'))
  if (refs.length === 1 && refs[0] === plan.receipt) return response[plan.receipt]?.ids?.WID
}

// Some Put operations retain omitted fields inside a structure. Lists and
// references are whole values. Never infer missing fields from the readback.
function overlay(before, patch) {
  if (
    !before ||
    !patch ||
    typeof before !== 'object' ||
    typeof patch !== 'object' ||
    Array.isArray(before) ||
    Array.isArray(patch) ||
    ('type' in before && 'id' in before)
  )
    return patch
  const fields = Object.entries(patch).map(([key, value]) => [key, overlay(before[key], value)])
  return { ...before, ...Object.fromEntries(fields) }
}

// A successful Put proves neither authorship of other changes nor a safe inverse.
export function matchesEdit(plan, target, patch, row) {
  if ((target && !same(target.ids, row.ids)) || !patch) return false
  try {
    const spec = resolve(plan.write)
    const encode = (data) => requestXML(spec, { [plan.data]: data })
    const before = requestData(target?.data)
    const matches = (expected) => encode(expected) === encode(requestData(row.data, expected))
    return matches({ ...before, ...patch }) || (!!target && matches(overlay(before, patch)))
  } catch {
    return false
  }
}

export const fingerprint = (watched) =>
  digest([...watched.keys()].sort().map((name) => [name, watched.get(name).before.fingerprint]))
