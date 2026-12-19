// Only operation names and digests go to the coordinator. The acting agent never sees snapshots.
import { createHash } from 'node:crypto'
import { GymError, requireThat } from './browser.mjs'
import { requestXML, resetPlan, resolve } from './workday.mjs'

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

const conflict = 'Workday changed outside the recorded edits. Check the original records before retrying.'
const manual =
  'Use the browser instead. Capture the original settings with workday.checkpoint({before,restore}) before editing.'
const label = (row) => row.type.replaceAll('_', ' ') + ' “' + row.name + '” (' + row.id + ')'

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
      const id = row.ids?.WID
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
      rows.set(id, { type, id, name, ids: row.ids, data })
    }
    if (page >= pages) break
  }
  requireThat(rows.size === total, incomplete)
  return { rows, fingerprint: digest([...rows.keys()].sort().map((id) => rows.get(id))) }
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
function inverse(plan, original) {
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
const same = (a, b) => digest(a ?? null) === digest(b ?? null)

function changedRows(before, after) {
  const changed = []
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(id), b = after.get(id)
    if (!same(a, b)) changed.push({ before: a ?? null, after: b ?? null })
  }
  return changed
}

// Keep only changed fields in the replay. Full snapshots stay in the runner.
export function recordChanges(run, source, before, after, late) {
  const rows = changedRows(before.rows, after.rows).map(({ before: a, after: b }) => {
    const row = b || a, fields = []
    function compare(path, x, y) {
      if (x === y) return
      if (x && y && typeof x === 'object' && typeof y === 'object' && Array.isArray(x) === Array.isArray(y)) {
        for (const key of new Set([...Object.keys(x), ...Object.keys(y)]))
          compare([...path, key], Object.hasOwn(x, key) ? x[key] : undefined, Object.hasOwn(y, key) ? y[key] : undefined)
      } else fields.push({ path, before: x, after: y })
    }
    compare([], a?.data ?? {}, b?.data ?? {})
    if (a && b) {
      compare(['ids'], a.ids, b.ids)
      if (!fields.some((f) => f.before === a.name && f.after === b.name))
        compare(['Display name'], a.name, b.name)
    }
    return { id: row.id, name: row.name, kind: !a ? 'Created' : !b ? 'Removed' : 'Edited', fields }
  })
  ;(run.diff ??= []).push({ source, late, rows })
}

// A successful Put proves neither authorship of other changes nor a safe inverse.
function matchesEdit(plan, target, patch, row) {
  if ((target && !same(target.ids, row.ids)) || !patch) return false
  try {
    const spec = resolve(plan.write)
    const encode = (data) => requestXML(spec, { [plan.data]: data })
    const expected = { ...requestData(target?.data), ...patch }
    return encode(expected) === encode(requestData(row.data, expected))
  } catch {
    return false
  }
}

export async function beginReset(r, workday, checkpoint, signal, { approve, observe, stop } = {}) {
  const { reset } = r
  const tenant = r.tenant.toLowerCase()
  const task = digest([tenant, r.task])
  const watched = new Map(),
    screens = [],
    order = []
  let uncertain = false,
    browser = false,
    failure
  const pin = (resource, fingerprint) => {
    const scope = digest([tenant, resource])
    return { resource, scope, series: digest([scope, task]), task, fingerprint }
  }
  const screenPin = pin('browser', digest('review'))
  function fail(error) {
    failure = error
    stop?.(failure)
    throw failure
  }
  async function compare(key) {
    try {
      await checkpoint({ op: 'compare', ...key })
    } catch (error) {
      fail(error instanceof GymError ? error : new GymError('Could not verify the starting state.'))
    }
  }
  async function markBrowser() {
    if (browser) return
    await compare(screenPin)
    browser = true
  }
  async function watch(plan) {
    if (watched.has(plan.read)) return watched.get(plan.read)
    const read = (s) => snapshot(plan, workday, s)
    const before = await read(signal)
    const key = pin(plan.read, before.fingerprint)
    // A prior edit could already have changed this collection. Keep undo data local.
    const late = browser || order.length > 0
    if (late) {
      await markBrowser()
      await checkpoint({ op: 'discover', ...key, series: digest(['watch', key.series]), fingerprint: digest('watch') })
      ;(reset.late ??= []).push(plan.read)
    } else await compare(key)
    const state = { plan, read, before, key, late, receipts: new Map() }
    watched.set(plan.read, state)
    reset.resources = [...watched.keys()].sort()
    reset.fingerprint = reset.late ? undefined : fingerprint(watched)
    reset.message = reset.late ? 'Additional records need independent review.' : 'Starting records captured.'
    return state
  }

  // Re-open every earlier baseline for this prompt and any interrupted reset, before billing.
  const { resources } = await checkpoint({ op: 'list', task })
  requireThat(Array.isArray(resources), 'The comparison service needs an update.')
  if (resources.includes('browser')) {
    await approve(
      'A previous run needs independent review. Confirm only after checking and restoring all browser and late-tracked changes in Workday.',
      null,
      false,
      'Confirm restored',
    )
    await checkpoint({ op: 'verified', ...screenPin })
  }
  for (const resource of resources) {
    if (resource !== 'browser') {
      const plan = resetPlan(resource)
      requireThat(plan?.read === resource, 'A saved Workday operation is unavailable. Check the tenant.')
      await watch(plan)
    }
  }
  reset.status = 'running'
  reset.message = watched.size ? 'Starting records matched.' : 'Watching for changes.'

  async function capture(options) {
    const { read, before, restore, operation } = options || {}
    if (read) {
      const plan = resetPlan(read)
      if (!plan) return { error: manual }
      try {
        await watch(plan)
      } catch (e) {
        if (failure) throw failure
        return { error: e instanceof GymError ? e.message : 'Cannot capture this record set.' }
      }
      return { captured: plan.read }
    }
    if (![before, restore].every((v) => typeof v === 'string' && v.trim()))
      return { error: 'Provide the original setting and how to restore it.' }
    const spec = resolve(operation)
    if (operation && (!spec?.write || resetPlan(operation)))
      return { error: 'Only name an operation here if it has no automatic restore.' }
    const image = await observe()
    await markBrowser()
    r.beforeFrame ??= r.frame
    screens.push({ before, restore, image, frame: r.frame, operation: spec && spec.service + '.' + spec.operation })
    reset.message = 'Browser starting state saved at step ' + r.frame + '.'
    return { captured: true, frame: r.frame }
  }

  async function dispatch(name, options, signal, trace, hooks) {
    if (failure) throw failure
    if (uncertain) return { error: 'Unverified write. No more requests were dispatched.', uncertain: true }
    const spec = resolve(name)
    if (!spec?.write) return workday(name, options, signal, trace, hooks)
    const plan = resetPlan(name)
    if (!plan) {
      // No inferred inverse. Bind a single reviewed write to a specific browser restoration plan.
      const screen = screens.at(-1)
      const operation = spec.service + '.' + spec.operation
      if (screen?.operation !== operation || screen.used)
        return {
          error:
            'No automatic inverse. If reversible in the browser, show the original and call workday.checkpoint({before,restore,operation:"' +
            operation +
            '"}) for manual review. Otherwise stop.',
        }
      screen.used = true
      const result = await workday(name, options, signal, trace, { ...hooks, review: true })
      if (result.uncertain) uncertain = true
      return result
    }
    let state, prior, target
    const body = options?.body ?? options
    try {
      const first = !watched.has(plan.read)
      state = await watch(plan)
      prior = first ? state.before : await state.read(signal)
      const ref = body?.[plan.ref]
      if (ref) {
        const matches = [...prior.rows.values()].filter(
          (row) =>
            typeof ref.type === 'string' && ref.id && Object.hasOwn(row.ids, ref.type) && row.ids[ref.type] === ref.id,
        )
        requireThat(matches.length === 1, 'Use the unique existing record reference.')
        target = matches[0]
        if (!same(target, state.receipts.get(target.id) || state.before.rows.get(target.id)))
          fail(new GymError(conflict))
        if (state.before.rows.has(target.id)) inverse(plan, state.before.rows.get(target.id))
      } else {
        // A Put without a reference can silently upsert by a business ID.
        requireThat(
          ['1', 'true'].includes(String(body?.['@Add_Only'])) && spec.schema.types[spec.type]?.['@Add_Only'],
          'Use a target reference for an update or @Add_Only for a new record.',
        )
      }
    } catch (e) {
      if (failure) throw failure
      signal.throwIfAborted()
      return { error: (e instanceof GymError ? e.message : 'Snapshot unavailable.') + ' ' + manual }
    }
    const result = await workday(name, options, signal, trace, {
      ...hooks,
      async authorize(info) {
        await hooks.authorize(info)
        if (target && !same((await state.read(signal)).rows.get(target.id), target)) fail(new GymError(conflict))
      },
    })
    if (result.uncertain) uncertain = true
    if (result.saved) {
      uncertain = true
      const id = result.response?.[plan.ref]?.ids?.WID
      const row =
        id &&
        (await state
          .read(signal)
          .then((s) => s.rows.get(id))
          .catch(() => null))
      if (!row || (!target && prior.rows.has(id)) || !matchesEdit(plan, target, body[plan.data], row)) {
        const error =
          !row || (target && target.id !== id) ? 'Write identity unverified. Do not repeat the save.' : conflict
        if (trace.length) {
          Object.assign(trace.at(-1), { status: 'unverified', error })
          hooks.update?.(trace)
        }
        return { error, uncertain: true }
      }
      order.push([state, id])
      state.receipts.set(id, row)
      uncertain = false
    }
    return result
  }

  async function restore({ signal, approve, remove, record, stopped }) {
    if (failure) throw failure
    const changes = (reset.changes = [])
    const edits = [],
      created = []
    for (const state of watched.values()) {
      const { before, receipts } = state
      const after = await state.read(signal)
      recordChanges(r, state.plan.read, before, after, state.late)
      for (const row of before.rows.values())
        if (!after.rows.has(row.id)) {
          changes.push('Missing ' + label(row))
          throw new GymError('An original record is missing. Restore it in Workday before retrying.')
        }
      for (const row of after.rows.values()) {
        const original = before.rows.get(row.id)
        if (same(row, original)) continue
        changes.push((original ? 'Edited ' : 'Created ') + label(row))
        const receipt = receipts.get(row.id)
        if (receipt) requireThat(same(row, receipt), conflict)
        else {
          requireThat(!stopped && screens.length, conflict)
          await approve(
            'Check the original screen. Did this run ' +
              (original ? 'edit ' : 'create ') +
              label(row) +
              '? Only allow cleanup if certain.',
          )
          // A browser edit has no API receipt. Leave it to the reviewed screen pass.
          if (original) continue
        }
        const index = order.findLastIndex(([owner, id]) => owner === state && id === row.id)
        ;(original ? edits : created).push({ state, row, original, index })
      }
    }
    requireThat(
      !uncertain && !r.steps.some((s) => s.uncertain) && !r.error?.startsWith('Unverified API write'),
      'An action is unverified. Check the tenant before retrying.',
    )
    const reverse = (a, b) => b.index - a.index
    for (const { state, row, original } of edits.sort(reverse)) {
      const { plan } = state
      const result = await workday(plan.write, inverse(plan, original), signal, [], {
        authorize: async ({ review }) => {
          if (review) {
            requireThat(!stopped, 'Stopped. Review the remaining changes in Workday.')
            await approve('Restore ' + label(original) + ' to its previous values?')
          }
          requireThat(same((await state.read(signal)).rows.get(row.id), row), conflict)
        },
      })
      record(plan.write + ' · ' + label(original), !!result.saved)
      requireThat(result.saved, 'Could not confirm the restore. Check Workday before retrying.')
    }
    if (created.length || screens.length) {
      requireThat(!stopped, 'Stopped. Check remaining changes in Workday.')
      const targets = created.sort(reverse).map(({ row }) => label(row))
      const check = async () => {
        let remaining = !!screens.length
        for (const { state, row } of created) {
          const { rows } = await state.read(signal)
          requireThat(![...rows.values()].some((x) => x.name === row.name && x.id !== row.id), conflict)
          const now = rows.get(row.id)
          if (now) {
            requireThat(same(now, row), conflict)
            remaining = true
          }
        }
        return remaining
      }
      if (await check()) {
        const notes = screens.map((x) => 'Step ' + x.frame + ' · ' + x.before + ' · ' + x.restore)
        changes.push(...notes)
        await approve('Allow a metered browser cleanup of only these changes? ' + [...targets, ...notes].join(', '))
        await markBrowser()
        await remove(targets, check, screens)
      }
    }
    // Check undo before a reviewer corrects any earlier, indirect effects.
    for (const state of watched.values()) {
      if (state.late && (await state.read(signal)).fingerprint !== state.before.fingerprint)
        throw new GymError('Late-tracked records changed. Check the original tenant state independently.')
    }
    if (browser) {
      requireThat(!stopped, 'Stopped. Check browser changes in Workday before retrying.')
      await approve(
        (reset.late
          ? 'No pre-edit baseline for ' +
            reset.late.join(', ') +
            '. Check these independently against the original tenant state. '
          : '') + 'Check the replay and confirm no changes remain in Workday.',
        null,
        false,
        'Confirm restored',
      )
    }
    // A model answer, a successful save or an approval cannot substitute for API readback.
    for (const state of watched.values()) {
      if (state.late) continue
      requireThat(
        (await state.read(signal)).fingerprint === state.before.fingerprint,
        'Workday still differs from the starting records. Restore them before retrying.',
      )
    }
    if (failure) throw failure
    for (const state of watched.values()) if (!state.late) await checkpoint({ op: 'verified', ...state.key })
    if (browser) await checkpoint({ op: 'verified', ...screenPin })
    reset.status = browser ? 'reviewed' : watched.size ? 'verified' : 'unchanged'
    reset.message = reset.late
      ? 'Manually reviewed. No pre-edit baseline for ' + reset.late.join(', ') + '.'
      : browser
        ? 'Browser state confirmed by reviewer.' + (watched.size ? ' Tracked records verified.' : '')
        : !watched.size
          ? 'No configuration write observed.'
          : changes.length
            ? 'Original records restored and verified.'
            : 'Starting records verified unchanged.'
  }
  function consumeCheckpoint() {
    const screen = screens.at(-1)
    if (!screen || screen.operation || screen.used) return false
    screen.used = true
    return true
  }
  return { dispatch, restore, capture, ...observations(watched), markBrowser, consumeCheckpoint }
}

const fingerprint = (watched) =>
  digest([...watched.keys()].sort().map((name) => [name, watched.get(name).before.fingerprint]))

function observations(watched) {
  function baseline() {
    return Object.fromEntries(
      [...watched].filter(([, s]) => !s.late).map(([name, s]) => [name, { records: [...s.before.rows.values()] }]),
    )
  }
  async function changes(signal, records) {
    const sets = {}
    for (const [name, state] of watched) {
      const before = state.before.rows,
        after = (await state.read(signal)).rows
      if (records) records[name] = { records: [...after.values()], total: after.size }
      sets[name] = { originalCount: state.late ? null : before.size, currentCount: after.size, changed: changedRows(before, after) }
    }
    return sets
  }
  return { baseline, changes }
}

// Reconstruct only attributable updates. Archived scripts and write operations never execute.
export async function replayEvidence({ resources, fingerprint: expected, edits }, workday, signal) {
  const watched = new Map()
  for (const name of resources) {
    const plan = resetPlan(name)
    requireThat(plan?.read === name, 'Unknown saved collection.')
    const before = await snapshot(plan, workday, signal)
    const rows = new Map(before.rows)
    watched.set(name, { before, rows, read: () => ({ rows }) })
  }
  requireThat(
    watched.size && fingerprint(watched) === expected,
    'Starting records have changed. Cannot reconstruct this replay.',
  )
  requireThat(edits.length, 'No confirmed edits to reconstruct.')
  for (const { operation, body, wid } of edits) {
    const plan = resetPlan(operation)
    const rows = watched.get(plan?.read)?.rows
    const row = rows?.get(wid)
    const ref = body?.[plan?.ref]
    requireThat(
      row && plan.write === operation && ref?.id && row.ids[ref.type] === ref.id && body[plan.data],
      'This replay needs manual review. Only verified updates to existing records are supported.',
    )
    requestXML(resolve(operation), { body })
    const data = { ...row.data, ...body[plan.data] }
    // Do not carry a stale display label forward as evidence after a rename.
    rows.set(wid, { ...row, name: undefined, data })
  }
  function read(name, options, signal, calls) {
    const plan = resetPlan(name)
    const rows = watched.get(plan?.read)?.rows
    if (!rows || resolve(name).operation !== plan.read.split('.').at(-1)) return { error: 'Outside saved coverage.' }
    calls.push({ operation: name, kind: 'read' })
    return { records: [...rows.values()], total: rows.size, reconstructed: true }
  }
  return { ...observations(watched), reconstructed: true, read }
}
