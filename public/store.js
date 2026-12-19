// Server state is replaced on each poll. Import these live bindings instead of
// retaining references to individual runs between requests.
import * as recordings from './history.js'
import { openDevice } from './device.js'
export { available as archive } from './history.js'
import { notice } from './dom.js'

export let state,
  known = false,
  recordingProblem = false
let selected,
  serial = 0
// A live runner still sends finished attempts until expiry. Do not save them again in another tab.
const hiddenRuns = new Set()
const deletionKey = 'gym.deleted'
function syncDeletions(value) {
  if (!value) return
  const { expires, ids } = JSON.parse(value)
  if (expires > Date.now()) {
    for (const id of ids) {
      if (!hiddenRuns.has(id) && recordings.available) recordings.remove(id).catch(storageProblem)
      hiddenRuns.add(id)
    }
  }
}
globalThis.addEventListener?.('storage', (event) => {
  if (event.key === deletionKey) syncDeletions(event.newValue)
})

export function select(id) {
  selected = id
}
export const ids = () => Object.keys(state.models)
export const current = () => findRun(selected)
export const findRun = (id) => state?.runs.find((r) => r.id === id)
export const running = () => state?.runs.find((r) => !r.end)

export async function api(path, data = {}, retryState = true) {
  const res = await fetch('/' + path, {
    method: 'POST',
    body: JSON.stringify(data),
    headers: { 'Content-Type': 'application/json', 'X-Gym-Replay': '10' },
  })
  const value = await res.json()
  if (value.expired && path === 'state' && retryState) return api('state', {}, false)
  if (value.expired && path === 'end') return
  if (value.error) throw Error(value.error)
  return value
}
export async function exitSession(end = false) {
  await recordings.finish()
  if (end) await api('end')
  if (location.hash === '#new') history.replaceState(null, '', '#runs')
  location.reload()
}

function storageProblem() {
  if (!recordingProblem) notice('Could not save the full replay. Check browser storage before ending this session.')
  recordingProblem = true
}
async function openArchive() {
  try {
    await recordings.open()
    known = localStorage.getItem('gym.visited') === '1'
    syncDeletions(localStorage.getItem(deletionKey))
  } catch {
    storageProblem()
  }
}

function mergeArchive() {
  state.runs = state.runs.filter((r) => !hiddenRuns.has(r.id))
  if (recordings.available) for (const run of state.runs) recordings.capture(run)?.catch(storageProblem)
  if (!known && state.workday === 'Ready') {
    known = true
    try {
      localStorage.setItem('gym.visited', '1')
    } catch {}
  }
  recordings.merge(state)
}

export async function provision() {
  const session = await api('session')
  ++serial
  state.expires = session.expires
}

export async function loadState() {
  const seq = ++serial
  const live = state?.runs.filter((r) => !r.archived && r.frame) || []
  const frames = Object.fromEntries(live.map((r) => [r.id, r.frame]))
  const packets = Object.fromEntries(live.filter(r=>r.experiment?.packet).map(r=>[r.id,r.experiment.packet.digest]))
  const next = await api('state', { frames, packets, present: typeof document !== 'undefined' && document.hasFocus() })
  if (seq !== serial) return
  for (const r of next.runs) {
    if (r.experiment?.cached) {
      const packet = findRun(r.id)?.experiment?.packet
      if (packet?.digest === r.experiment.cached) r.experiment.packet = packet
      delete r.experiment.cached
    }
    if (r.from) r.steps = findRun(r.id).steps.slice(0, r.from).concat(r.steps)
  }
  if (state?.expires && !next.expires) {
    await recordings.finish()
    if (seq !== serial) return
  }
  const first = !state
  state = next

  if (first && typeof window !== 'undefined') await Promise.all([openArchive(), openDevice().catch(() => {})])
  mergeArchive()
  return first
}

export async function removeRun(key) {
  await recordings.remove(key)
  hiddenRuns.add(key)
  try {
    localStorage.setItem(
      deletionKey,
      JSON.stringify({ expires: state.expires || Date.now() + 60_000, ids: [...hiddenRuns] }),
    )
  } catch {
    storageProblem()
  }
}

export async function saveReview(r, draft) {
  const review = { ...draft, wrong: draft.verdict === 'fail' ? draft.wrong : null, at: Date.now() }
  await recordings.grade(r, review)
  const run = findRun(r.id)
  if (run) run.review = review
}

export async function saveRegrade(r, evaluation) {
  await recordings.grade(r, null, evaluation)
  const run = findRun(r.id)
  if (run) run.regrade = evaluation
}
