// Comparison snapshots live only in this runner. The coordinator sees digests.
import { createHash } from 'node:crypto'
import { requireThat } from './browser.mjs'

export const scopes = {
  schedules: ['Work_Schedule_Calendar', 'Work_Schedule_Calendar_Group'],
  training: ['Training_Type'],
}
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

export async function snapshot(scope, workday, signal) {
  const rows = new Map()
  for (const type of scopes[scope]) {
    let total,
      pages,
      count = 0
    const include =
      type === 'Work_Schedule_Calendar' ? ['Include_Reference', 'Include_Work_Schedule_Calendar_Data'] : []
    const incomplete = 'Cannot verify all ' + type.replaceAll('_', ' ') + ' records. Check Workday API access.'
    for (let page = 1; ; page++) {
      signal.throwIfAborted()
      const result = await workday('Get_' + type + 's', { page, count: 100, include }, signal, [])
      total ??= result.total
      pages ??= result.pages
      requireThat(
        !result.error &&
          Array.isArray(result.records) &&
          Number.isSafeInteger(total) &&
          total >= 0 &&
          Number.isSafeInteger(pages) &&
          pages >= Number(total > 0) &&
          pages <= Math.max(total, 1) &&
          total === result.total &&
          pages === result.pages &&
          (!total || result.records.length),
        incomplete,
      )
      for (const row of result.records) {
        const id = row.ids?.WID
        const name = row.data?.Name || row.data?.Training_Type_Name
        requireThat(typeof id === 'string' && id && !rows.has(id) && typeof name === 'string' && name, incomplete)
        rows.set(id, { type, id, name, ids: row.ids, data: row.data })
        count++
      }
      if (page >= pages) break
    }
    requireThat(count === total, incomplete)
  }
  return { rows, fingerprint: digest([...rows.keys()].sort().map((id) => rows.get(id))) }
}

// Convert returned reference descriptors to typed WIDs, never to name lookups.
function requestData(value) {
  if (Array.isArray(value)) return value.map(requestData)
  if (!value || typeof value !== 'object') return value
  if (value.ids) {
    requireThat(value.ids.WID, 'A linked record has no Workday ID. Restore it manually.')
    return { type: 'WID', id: value.ids.WID }
  }
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k.replace(/^@_/, '@'), requestData(v)]))
}
const label = (row) => row.type.replaceAll('_', ' ') + ' “' + row.name + '” (' + row.id + ')'
const conflict = 'Records changed during the run. Check Workday and restore the original records before retrying.'

export async function beginReset(r, workday, checkpoint, signal) {
  const reset = r.reset
  const read = (s) => snapshot(reset.scope, workday, s)
  const before = await read(signal)
  const { fingerprint } = before
  const scope = digest([r.tenant.toLowerCase(), reset.scope])
  const series = digest([scope, r.task])
  // The task pin persists. The scope pin also catches crashes and interrupted cleanups across tasks.
  await checkpoint({ op: 'compare', series, scope, fingerprint })
  Object.assign(reset, { fingerprint, status: 'running', message: 'Starting records captured.' })

  const receipts = new Map()
  let uncertain = false
  async function dispatch(name, options, signal, trace, hooks) {
    const operation = name?.split?.('.').at(-1)
    if (operation?.startsWith('Get_')) return workday(name, options, signal, trace, hooks)
    const type = scopes[reset.scope].find((t) => operation === 'Put_' + t)
    if (!type) return { error: 'This write is outside the selected reset scope.' }
    const prior = await read(signal)
    const result = await workday(name, options, signal, trace, hooks)
    if (result.uncertain) uncertain = true
    if (result.saved) {
      const id = result.response?.[type + '_Reference']?.ids?.WID
      const row = id && (await read(signal)).rows.get(id)
      const expected = receipts.get(id) || digest(before.rows.get(id) ?? null)
      if (row?.type === type && digest(prior.rows.get(id) ?? null) === expected) receipts.set(id, digest(row))
      else uncertain = true
    }
    return result
  }

  async function restore({ signal, approve, remove, record, stopped }) {
    const after = await read(signal)
    const removed = [...before.rows.values()].filter((x) => !after.rows.has(x.id))
    const changed = [...after.rows.values()].filter((x) => digest(x) !== digest(before.rows.get(x.id) ?? null))
    reset.changes = [
      ...removed.map((x) => 'Missing ' + label(x)),
      ...changed.map((x) => (before.rows.has(x.id) ? 'Edited ' : 'Created ') + label(x)),
    ]
    requireThat(
      !uncertain && !r.steps.some((s) => s.uncertain) && !r.error?.startsWith('Unverified API write'),
      'An action is unverified. Check the tenant before retrying.',
    )
    requireThat(!removed.length, 'An original record is missing. Restore it in Workday before retrying.')
    const created = [],
      edits = []
    for (const row of changed) {
      const original = before.rows.get(row.id)
      const receipt = receipts.get(row.id)
      if (receipt) requireThat(receipt === digest(row), conflict)
      else {
        // A browser action has no signed API receipt. Never infer ownership from elapsed time.
        requireThat(
          !stopped && r.steps.some((s) => s.type === 'type' && s.action === 'Type “' + row.name + '”'),
          conflict,
        )
        if (original) await approve('Restore the browser edit to ' + label(row) + ' from this run’s snapshot?')
      }
      if (original) edits.push(original)
      else created.push(row)
    }
    for (const original of edits) {
      const { type, id, data } = original
      const operation = 'Put_' + type
      const body = {
        [type + '_Reference']: { type: 'WID', id },
        [type + '_Data']: requestData(data),
      }
      const result = await workday(operation, { body }, signal, [], {
        authorize: async ({ review }) => {
          if (review) {
            requireThat(!stopped, 'Stopped. Review the remaining changes in Workday.')
            await approve('Restore ' + label(original) + ' to its previous values?')
          }
          requireThat(digest((await read(signal)).rows.get(id) ?? null) === digest(after.rows.get(id)), conflict)
        },
      })
      record(operation + ' · ' + label(original), !!result.saved)
      requireThat(result.saved, 'Could not confirm the restore. Check Workday before retrying.')
    }
    if (created.length) {
      requireThat(!stopped, 'Stopped. Review new records in Workday before retrying.')
      const targets = created.map(label)
      requireThat(
        created.every(
          (c) => [...after.rows.values()].filter((x) => c.type === x.type && c.name === x.name).length === 1,
        ),
        'New record names are ambiguous. Review them in Workday.',
      )
      await approve('Use the same model for a metered cleanup of only these new records? ' + targets.join(', '))
      const check = async () => {
        const current = await read(signal)
        let remaining = false
        for (const row of created) {
          requireThat(
            ![...current.rows.values()].some((x) => x.type === row.type && x.name === row.name && x.id !== row.id),
            conflict,
          )
          const now = current.rows.get(row.id)
          if (now) {
            requireThat(digest(now) === digest(row), conflict)
            remaining = true
          }
        }
        return remaining
      }
      if (await check()) await remove(targets, check)
    }
    // No model answer, successful HTTP status or UI toast counts as proof of restoration.
    const verified = await read(signal)
    requireThat(
      verified.fingerprint === fingerprint,
      'Workday still differs from the starting records. Restore them before retrying.',
    )
    await checkpoint({ op: 'verified', series, scope, fingerprint })
    reset.status = 'verified'
    reset.message = changed.length ? 'Original records restored and verified.' : 'Starting records verified unchanged.'
  }
  return { dispatch, restore }
}
