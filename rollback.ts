// Reconcile receipts before issuing any inverse. The caller owns final verification.
import { GymError, requireThat } from './browser.mjs'
import { journalEntry, rollbackOrder, type JournalEntry } from './restoration.ts'
import { conflict, digest, inverse, receiptWID, recordChanges, rowDigest, same } from './records.mjs'

type Row = { id: string; type: string; name: string; data: Record<string, unknown> }
type Rows = Map<string, Row>
type Snapshot = { rows: Rows; fingerprint: string }
type Collection = {
  plan: { read: string; write: string; ref: string; data: string; receipt: string }
  before: Snapshot
  read(signal: AbortSignal): Promise<Snapshot>
  receipts: Rows
  late: boolean
}
type Change = { state: Collection; row: Row; index: number }
type Edit = Change & { original: Row; current: Rows }
type Screen = { frame: number; before: string; restore: string; image: Buffer }
type Check = () => Promise<void>
type Review = (action: string, options?: { confirm: string }) => Promise<boolean>
type Cleanup = {
  signal: AbortSignal
  stopped: boolean
  approve: Review
  record(action: string, saved: boolean): void
  remove(targets: string[], check: () => Promise<boolean>, screens: Screen[]): Promise<void>
}
type Write = (
  operation: string,
  request: ReturnType<typeof inverse>,
  signal: AbortSignal,
  trace: unknown[],
  hooks: { authorize(info: { review: boolean }): Promise<void> },
) => Promise<{ saved?: boolean; uncertain?: boolean; response?: unknown }>

const label = (row: Row) => row.type.replaceAll('_', ' ') + ' “' + row.name + '” (' + row.id + ')'

export async function confirm(approve: Review, action: string, options?: { confirm: string }) {
  requireThat(approve && (await approve(action, options)) !== false, 'Review required. Check Workday before retrying.')
}

export async function planUndo(
  r: { reset: { changes?: string[] } },
  watched: Map<string, Collection>,
  screens: Screen[],
  order: [Collection, string][],
  { signal, approve, stopped }: Cleanup,
) {
  const { reset } = r
  reset.changes = []
  const { changes } = reset
  const edits: Edit[] = [],
    created: Change[] = []
  for (const state of watched.values()) {
    const { before, receipts } = state
    const after = await state.read(signal)
    const current = new Map(after.rows)
    recordChanges(r, state.plan.read, before, after, state.late)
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
      if (original) edits.push({ state, row, original, index, current })
      else created.push({ state, row, index })
    }
  }

  try {
    return { updates: rollbackOrder(edits, 'edit'), removals: rollbackOrder(created, 'remove') }
  } catch {
    throw new GymError('Ambiguous or cyclic restoration dependencies. Check Workday before retrying.')
  }
}

export async function restoreEdits(
  updates: Edit[],
  journal: JournalEntry[],
  workday: Write,
  fence: Check,
  { signal, approve, stopped, record }: Cleanup,
) {
  for (const { state, row, original, current } of updates) {
    const { plan } = state
    const entry = journalEntry('restore', plan.write, rowDigest(current))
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
      entry.after === rowDigest(current.set(row.id, original)),
      'Workday differs from the expected restoration. Check Workday before retrying.',
    )
    entry.status = 'verified'
  }
}

export async function restoreScreens(
  removals: Change[],
  screens: Screen[],
  changes: string[],
  fence: Check,
  markBrowser: Check,
  { signal, approve, stopped, remove }: Cleanup,
) {
  if (removals.length || screens.length) {
    requireThat(!stopped, 'Stopped. Check remaining changes in Workday.')
    const targets = removals.map(({ row }) => label(row))
    const check = async () => {
      await fence()
      let remaining = !!screens.length
      for (const { state, row } of removals) {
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
}
