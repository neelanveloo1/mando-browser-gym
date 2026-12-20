// Only operation names and digests go to the coordinator. The acting agent never sees snapshots.
import { GymError, requireThat } from './browser.mjs'
import { resetPlan, resolve } from './workday.mjs'
import { journalEntry } from './restoration.ts'

import {
  conflict,
  digest,
  fingerprint,
  inverse,
  matchesEdit,
  receiptWID,
  rowDigest,
  same,
  snapshot,
} from './records.mjs'
import { confirm, planUndo, restoreEdits, restoreScreens } from './rollback.ts'
export { digest, recordChanges, snapshot } from './records.mjs'

const manual =
  'Use the browser instead. Capture the original settings with workday.checkpoint({before,restore}) before editing.'
const irreversible = /^(Approve|Cancel|Delete|Hire|Import|Launch|Publish|Reject|Rescind|Run|Send|Submit|Terminate)_/i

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
  // Browser coverage and integrity are independent of whether a request is in flight.
  let browser = false,
    reviewStep,
    failure,
    restoring
  let phase = 'ready'
  const uncertain = () => journal.at(-1)?.status === 'unverified'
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
    requireThat(phase === 'dispatching', 'Comparison closed.')
  }
  async function compare(key) {
    try {
      await checkpoint({ op: 'compare', ...key })
    } catch (error) {
      fail(error instanceof GymError ? error : new GymError('Could not verify the starting state.'))
    }
  }
  // Pin every input for crash recovery. Keep the first possible edit for review.
  async function markBrowser({ navigation } = {}) {
    await fence()
    if (!navigation) reviewStep ??= r.steps.length + 1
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
    const late = !!reviewStep || order.length > 0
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
  const { resources, protected: protectedLease, unresolved, pending } = await checkpoint({ op: 'list', task })
  requireThat(Array.isArray(resources) && Array.isArray(declared), 'The comparison service needs an update.')
  const recovering = resources.includes('browser')
  if (pending) {
    integrity.recovery = 'manual'
    await confirm(
      approve,
      `Interrupted Keep changes runs: ${pending.count}. Last possible edit at ${new Date(pending.recorded).toISOString()} (${pending.channel}, step ${pending.step}). Check Workday audit history and pending business processes for all interrupted runs. Confirm only after verifying or correcting the changes.`,
      { confirm: 'I verified the changes' },
    )
    await checkpoint({ op: 'acknowledge' })
    await fence()
  }
  if (recovering || unresolved) {
    integrity.recovery = 'manual'
    await confirm(
      approve,
      'A previous run needs independent review. Check pending workflows and restore all changes in Workday, including browser and late-tracked edits, before confirming.',
      { confirm: 'Confirm restored' },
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
  reset.preflight = reset.resources || []
  reset.status = 'running'
  reset.message = watched.size ? 'Starting records matched.' : 'Watching for changes.'

  async function capture(options) {
    requireThat(phase === 'ready' && !uncertain(), 'Comparison closed.')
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
    requireThat(phase === 'ready', 'Comparison closed or another request is in progress.')
    phase = 'dispatching'
    try {
      return await send(...args)
    } catch (error) {
      if (journal.at(-1)?.status === 'pending') journal.at(-1).status = 'unverified'
      throw error
    } finally {
      if (phase === 'dispatching') phase = 'ready'
    }
  }
  async function send(name, options, signal, trace, hooks) {
    if (failure) throw failure
    if (uncertain()) return { error: 'Unverified write. No more requests were dispatched.', uncertain: true }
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
      entry.status = result.uncertain ? 'unverified' : result.saved ? 'manual' : 'rejected'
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
        // A current snapshot cannot undo a different effective-dated version.
        const date = body[plan.data]?.Effective_Date
        if (plan.effectiveDated && date != null && date !== target.data.Effective_Date)
          return {
            error: target.data.Effective_Date
              ? 'No write sent. Reset covers only the version read for ' +
                target.data.Effective_Date +
                '. A different effective date needs its own baseline.'
              : 'No write sent. Workday did not return the effective date of the original record.',
          }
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
    entry.status = result.saved || result.uncertain ? 'unverified' : 'rejected'
    if (result.saved) {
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
    }
    return result
  }

  function restore(options) {
    // All callers share one outcome, including an unknown transport result. Never replay a Put.
    if (restoring) return restoring
    const busy = phase === 'dispatching'
    phase = 'closed'
    restoring = rollback(options, busy).catch((error) => {
      const last = journal.at(-1)
      if (last?.phase === 'restore' && last.status === 'pending') last.status = 'unverified'
      integrity.status = 'quarantined'
      throw error
    })
    return restoring
  }
  async function rollback(options, busy) {
    const { signal, approve, stopped } = options
    if (failure) throw failure
    requireThat(!busy && !journal.some((entry) => entry.status === 'pending'), 'A request is still unverified.')
    await fence()
    const { updates, removals } = await planUndo(r, watched, screens, order, options)
    const { changes } = reset
    requireThat(
      !uncertain() && !r.steps.some((s) => s.uncertain) && !r.error?.startsWith('Unverified API write'),
      'An action is unverified. Check the tenant before retrying.',
    )
    await restoreEdits(updates, journal, workday, fence, options)
    await restoreScreens(removals, screens, changes, fence, markBrowser, options)
    // Check undo before a reviewer corrects any earlier, indirect effects.
    for (const state of watched.values()) {
      if (state.late && (await state.read(signal)).fingerprint !== state.before.fingerprint)
        throw new GymError('Late-tracked records changed. Check the original tenant state independently.')
    }
    if (reviewStep) {
      requireThat(!stopped, 'Stopped. Check browser changes in Workday before retrying.')
      await confirm(
        approve,
        (reset.late
          ? 'No pre-edit baseline for ' +
            reset.late.join(', ') +
            '. Check these independently against the original tenant state. '
          : '') +
          'Check the replay from step ' +
          reviewStep +
          ' and confirm no changes remain in Workday.',
        { confirm: 'Confirm restored' },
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
    reset.status = reviewStep ? 'reviewed' : watched.size ? 'verified' : 'unchanged'
    integrity.status = reset.status === 'unchanged' ? 'unobserved' : reset.status
    if (!reset.late && verified.size) integrity.after = fingerprint(verified)
    reset.message = reset.late
      ? 'Manually reviewed. No pre-edit baseline for ' + reset.late.join(', ') + '.'
      : reviewStep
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
    consumeCheckpoint,
    async markBrowser(info) {
      requireThat(phase === 'ready' && !uncertain(), 'Comparison closed.')
      await markBrowser(info)
    },
  }
}
