// Only operation names and digests go to the coordinator. The acting agent never sees snapshots.
import { createHash } from 'node:crypto'
import { GymError, requireThat } from './browser.mjs'
import { requestXML, resetPlan, resolve } from './workday.mjs'
import { complete, journalEntry, rollbackOrder } from './restoration.ts'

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
const sortedRows = (rows) => [...rows.keys()].sort().map((id) => rows.get(id))
const rowDigest = (rows) => digest(sortedRows(rows))
const irreversible = /^(Approve|Cancel|Delete|Hire|Import|Launch|Publish|Reject|Rescind|Run|Send|Submit|Terminate)_/i

async function confirm(approve, ...args) {
  requireThat(approve && (await approve(...args)) !== false, 'Review required. Check Workday before retrying.')
}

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

function receiptWID(plan, response) {
  const refs = Object.keys(response ?? {}).filter((k) => k.endsWith('_Reference'))
  if (refs.length === 1 && refs[0] === plan.receipt) return response[plan.receipt]?.ids?.WID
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

export async function beginReset(
  r,
  workday,
  checkpoint,
  signal,
  { approve, observe, stop, resources: declared = [] } = {},
) {
  const { reset } = r
  reset.journal = []
  reset.integrity = { scope: 'tracked', status: 'pending' }
  const { journal, integrity } = reset
  const tenant = r.tenant.toLowerCase()
  const task = digest([tenant, r.task])
  const watched = new Map(),
    screens = [],
    order = []
  let uncertain = false,
    browser = false,
    failure,
    restoring,
    busy = false
  const pin = (resource, fingerprint) => {
    const scope = digest([tenant, resource])
    return { resource, scope, series: digest([scope, task]), task, fingerprint }
  }
  const screenPin = pin('browser', digest('review'))
  function fail(error) {
    failure = error
    integrity.status = 'quarantined'
    stop?.(failure)
    throw failure
  }
  async function fence() {
    if (!protectedLease) return
    try {
      await checkpoint({ op: 'fence' })
    } catch {
      fail(new GymError('Tenant reservation expired. Check Workday before retrying.'))
    }
  }
  async function authorize(hooks, info, state) {
    if ((await hooks.authorize(info)) === false) return false
    if (state && (await state.read(signal)).fingerprint !== state.expected) fail(new GymError(conflict))
    await fence()
    requireThat(!restoring, 'Comparison closed.')
  }
  async function compare(key) {
    try {
      await checkpoint({ op: 'compare', ...key })
    } catch (error) {
      fail(error instanceof GymError ? error : new GymError('Could not verify the starting state.'))
    }
  }
  async function markBrowser() {
    await fence()
    if (browser) return
    await compare(screenPin)
    browser = true
  }
  async function watch(plan, preflight = false) {
    if (watched.has(plan.read)) return watched.get(plan.read)
    const read = (s) => snapshot(plan, workday, s)
    const before = await read(signal)
    const key = pin(plan.read, before.fingerprint)
    // A prior edit could already have changed this collection. Keep undo data local.
    const late = browser || order.length > 0
    if (late) {
      await markBrowser()
      await checkpoint({ op: 'discover', ...key, series: digest(['watch', key.series]), fingerprint: digest('watch') })
      reset.late ??= []
      reset.late.push(plan.read)
    } else await compare(key)
    if (!preflight && (await read(signal)).fingerprint !== before.fingerprint) fail(new GymError(conflict))
    const state = { plan, read, before, key, late, receipts: new Map(), expected: before.fingerprint }
    watched.set(plan.read, state)
    reset.resources = [...watched.keys()].sort()
    reset.fingerprint = reset.late ? undefined : fingerprint(watched)
    if (reset.fingerprint) integrity.before = reset.fingerprint
    reset.message = reset.late ? 'Additional records need independent review.' : 'Starting records captured.'
    return state
  }

  // Re-open every earlier baseline for this prompt and any interrupted reset, before billing.
  const { resources, protected: protectedLease, unresolved } = await checkpoint({ op: 'list', task })
  requireThat(Array.isArray(resources) && Array.isArray(declared), 'The comparison service needs an update.')
  const recovering = resources.includes('browser')
  if (recovering || unresolved) {
    integrity.recovery = 'manual'
    await confirm(
      approve,
      'A previous run needs independent review. Check pending workflows and restore all changes in Workday, including browser and late-tracked edits, before confirming.',
      null,
      false,
      'Confirm restored',
    )
    if (recovering) await compare(screenPin)
  }
  for (const resource of new Set([...resources, ...declared])) {
    if (resource !== 'browser') {
      const plan = resetPlan(resource)
      requireThat(plan?.read === resource, 'A saved Workday operation is unavailable. Check the tenant.')
      await watch(plan, true)
    }
  }
  for (const { read, before } of watched.values())
    if ((await read(signal)).fingerprint !== before.fingerprint) fail(new GymError(conflict))
  reset.status = 'running'
  reset.message = watched.size ? 'Starting records matched.' : 'Watching for changes.'

  async function capture(options) {
    requireThat(!restoring && !uncertain, 'Comparison closed.')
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
    if (spec?.write && irreversible.test(spec.operation))
      return { error: 'Potentially irreversible operation. No checkpoint can undo it.' }
    if (operation && (!spec?.write || resetPlan(operation)))
      return { error: 'Only name an operation here if it has no automatic restore.' }
    const image = await observe()
    await markBrowser()
    r.beforeFrame ??= r.frame
    screens.push({ before, restore, image, frame: r.frame, operation: spec && spec.service + '.' + spec.operation })
    reset.message = 'Browser starting state saved at step ' + r.frame + '.'
    return { captured: true, frame: r.frame }
  }

  async function dispatch(...args) {
    requireThat(!restoring && !busy, 'Comparison closed or another request is in progress.')
    busy = true
    try {
      return await send(...args)
    } catch (error) {
      if (journal.at(-1)?.status === 'pending') {
        journal.at(-1).status = 'unverified'
        uncertain = true
      }
      throw error
    } finally {
      busy = false
    }
  }
  async function send(name, options, signal, trace, hooks) {
    if (failure) throw failure
    if (uncertain) return { error: 'Unverified write. No more requests were dispatched.', uncertain: true }
    const spec = resolve(name)
    if (!spec?.write) return workday(name, options, signal, trace, hooks)
    if (irreversible.test(spec.operation))
      return { error: 'Potentially irreversible operation. No checkpoint can undo it.' }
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
      await fence()
      const entry = journalEntry('forward', operation)
      journal.push(entry)
      const result = await workday(name, options, signal, trace, {
        ...hooks,
        review: true,
        authorize: (info) => authorize(hooks, info),
      })
      if (result.uncertain) uncertain = true
      entry.status = uncertain ? 'unverified' : result.saved ? 'manual' : 'rejected'
      return result
    }
    let state, prior, target
    const body = options?.body ?? options
    try {
      const first = !watched.has(plan.read)
      state = await watch(plan)
      prior = first ? state.before : await state.read(signal)
      if (prior.fingerprint !== state.expected) fail(new GymError(conflict))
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
          [true, 1, '1', 'true'].includes(body?.['@Add_Only']) && spec.schema.types[spec.type]?.['@Add_Only'],
          'Use a target reference for an update or @Add_Only for a new record.',
        )
      }
    } catch (e) {
      if (failure) throw failure
      signal.throwIfAborted()
      return { error: (e instanceof GymError ? e.message : 'Snapshot unavailable.') + ' ' + manual }
    }
    const entry = journalEntry('forward', plan.write, prior.fingerprint)
    entry.source = plan.read
    if (target) entry.target = digest([plan.read, target.id])
    journal.push(entry)
    const result = await workday(name, options, signal, trace, {
      ...hooks,
      authorize: (info) => authorize(hooks, info, state),
    })
    if (result.uncertain) uncertain = true
    entry.status = result.saved || uncertain ? 'unverified' : 'rejected'
    if (result.saved) {
      uncertain = true
      const id = receiptWID(plan, result.response)
      const observed = id && (await state.read(signal).catch(() => null))
      const row = observed?.rows.get(id)
      if (
        result.uncertain ||
        !row ||
        (target ? target.id !== id : prior.rows.has(id)) ||
        !matchesEdit(plan, target, body[plan.data], row) ||
        observed.fingerprint !== rowDigest(new Map(prior.rows).set(id, row))
      ) {
        const error =
          !row || (target && target.id !== id) ? 'Write identity unverified. Do not repeat the save.' : conflict
        if (trace.length) {
          Object.assign(trace.at(-1), { status: 'unverified', error })
          hooks.update?.(trace)
        }
        return { error, uncertain: true }
      }
      order.push([state, id])
      entry.target ??= digest([plan.read, id])
      state.receipts.set(id, row)
      state.expected = entry.after = observed.fingerprint
      entry.status = 'verified'
      uncertain = false
    }
    return result
  }

  function restore(options) {
    // All callers share one outcome, including an unknown transport result. Never replay a Put.
    restoring ??= rollback(options).catch((error) => {
      const last = journal.at(-1)
      if (last?.phase === 'restore' && last.status === 'pending') last.status = 'unverified'
      integrity.status = 'quarantined'
      throw error
    })
    return restoring
  }
  async function rollback({ signal, approve, remove, record, stopped }) {
    if (failure) throw failure
    requireThat(!busy && !journal.some((entry) => entry.status === 'pending'), 'A request is still unverified.')
    await fence()
    reset.changes = []
    const { changes } = reset
    const edits = [],
      created = []
    for (const state of watched.values()) {
      const { before, receipts } = state
      const after = await state.read(signal)
      state.current = new Map(after.rows)
      recordChanges(r, state.plan.read, before, after, state.late)
      if (state.assessed) requireThat(after.fingerprint === state.assessed, conflict)
      for (const row of before.rows.values())
        if (!after.rows.has(row.id)) {
          changes.push('Missing ' + label(row))
          throw new GymError('An original record is missing. Restore it in Workday before retrying.')
        }
      for (const [id, receipt] of receipts) requireThat(same(after.rows.get(id), receipt), conflict)
      for (const row of after.rows.values()) {
        const original = before.rows.get(row.id)
        if (same(row, original)) continue
        changes.push((original ? 'Edited ' : 'Created ') + label(row))
        if (!receipts.has(row.id)) {
          requireThat(!stopped && screens.length, conflict)
          await confirm(
            approve,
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
    let updates, removals
    try {
      updates = rollbackOrder(edits, 'edit')
      removals = rollbackOrder(created, 'remove')
    } catch {
      throw new GymError('Ambiguous or cyclic restoration dependencies. Check Workday before retrying.')
    }
    for (const { state, row, original } of updates) {
      const { plan } = state
      const entry = journalEntry('restore', plan.write, rowDigest(state.current))
      entry.source = plan.read
      entry.target = digest([plan.read, row.id])
      journal.push(entry)
      const result = await workday(plan.write, inverse(plan, original), signal, [], {
        authorize: async ({ review }) => {
          if (review) {
            requireThat(!stopped, 'Stopped. Review the remaining changes in Workday.')
            await confirm(approve, 'Restore ' + label(original) + ' to its previous values?')
          }
          requireThat((await state.read(signal)).fingerprint === entry.before, conflict)
          await fence()
        },
      })
      entry.status = 'unverified'
      const saved = !!result.saved && !result.uncertain && receiptWID(plan, result.response) === original.id
      record(plan.write + ' · ' + label(original), saved)
      requireThat(saved, 'Could not confirm the restore. Check Workday before retrying.')
      entry.after = (await state.read(signal)).fingerprint
      requireThat(
        entry.after === rowDigest(state.current.set(row.id, original)),
        'Workday differs from the expected restoration. Check Workday before retrying.',
      )
      entry.status = 'verified'
    }
    if (created.length || screens.length) {
      requireThat(!stopped, 'Stopped. Check remaining changes in Workday.')
      const targets = removals.map(({ row }) => label(row))
      const check = async () => {
        await fence()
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
        await confirm(
          approve,
          'Allow a metered browser cleanup of only these changes? ' + [...targets, ...notes].join(', '),
        )
        await markBrowser()
        await remove(targets, check, [...screens].reverse())
      }
    }
    // Check undo before a reviewer corrects any earlier, indirect effects.
    for (const state of watched.values()) {
      if (state.late && (await state.read(signal)).fingerprint !== state.before.fingerprint)
        throw new GymError('Late-tracked records changed. Check the original tenant state independently.')
    }
    if (browser) {
      requireThat(!stopped, 'Stopped. Check browser changes in Workday before retrying.')
      await confirm(
        approve,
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
    const verified = new Map()
    // Two sweeps bound drift across non-transactional collections. They cannot lock out Workday users.
    for (let pass = 0; pass < 2; pass++) {
      for (const [name, state] of watched) {
        if (state.late) continue
        const restored = await state.read(signal)
        verified.set(name, { before: { fingerprint: restored.fingerprint } })
        requireThat(
          restored.fingerprint === state.before.fingerprint,
          'Workday still differs from the starting records. Restore them before retrying.',
        )
      }
    }
    if (failure) throw failure
    const pins = [...watched.values()].filter((state) => !state.late).map((state) => state.key)
    if (browser || recovering) pins.push(screenPin)
    if (protectedLease && pins.length) await checkpoint({ op: 'verifiedAll', pins })
    else for (const key of pins) await checkpoint({ op: 'verified', ...key })
    reset.status = browser ? 'reviewed' : watched.size ? 'verified' : 'unchanged'
    integrity.status = reset.status === 'unchanged' ? 'unobserved' : reset.status
    if (!reset.late && verified.size) integrity.after = fingerprint(verified)
    reset.message = reset.late
      ? 'Manually reviewed. No pre-edit baseline for ' + reset.late.join(', ') + '.'
      : browser
        ? 'Browser state confirmed by reviewer.' + (watched.size ? ' Tracked records verified.' : '')
        : !watched.size
          ? 'No configuration write observed.'
          : changes.length
            ? 'Tracked records restored and verified.'
            : 'Tracked records verified unchanged.'
  }
  function consumeCheckpoint() {
    const screen = screens.at(-1)
    if (!screen || screen.operation || screen.used) return false
    screen.used = true
    return true
  }
  return {
    dispatch,
    restore,
    capture,
    ...observations(watched),
    consumeCheckpoint,
    async markBrowser() {
      requireThat(!restoring && !uncertain, 'Comparison closed.')
      await markBrowser()
    },
  }
}

const fingerprint = (watched) =>
  digest([...watched.keys()].sort().map((name) => [name, watched.get(name).before.fingerprint]))

function observations(watched, reconstructed = false) {
  function evidence(rows, late) {
    const result = { records: structuredClone(sortedRows(rows)), total: rows.size }
    if (!reconstructed && !late) result.complete = true
    return result
  }
  function baseline(onlyNames) {
    return Object.fromEntries(
      [...watched]
        .filter(([name, s]) => !s.late && (!onlyNames || onlyNames.includes(name)))
        .map(([name, s]) => [name, evidence(s.before.rows)]),
    )
  }
  async function changes(signal, records) {
    const sets = {}
    for (const [name, state] of watched) {
      const before = state.before.rows,
        after = (await state.read(signal)).rows
      const observed = rowDigest(after)
      requireThat(!state.assessed || state.assessed === observed, conflict)
      state.assessed = observed
      if (records) records[name] = evidence(after, state.late)
      sets[name] = {
        originalCount: state.late ? null : before.size,
        currentCount: after.size,
        changed: structuredClone(changedRows(before, after)),
      }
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
  return { ...observations(watched, true), reconstructed: true, read }
}
