// Server state is replaced on each poll. Import these live bindings instead of
// retaining references to individual runs between requests.
import * as recordings from './history.js'
import { openDevice } from './device.js'
import * as cloud from './archive.js'
export let archive = false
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
  for (const id of JSON.parse(value).ids) {
    if (!hiddenRuns.has(id) && recordings.available) recordings.remove(id).catch(storageProblem)
    hiddenRuns.add(id)
  }
}
globalThis.addEventListener?.('storage', (event) => {
  if (state?.account === undefined && event.key === deletionKey) syncDeletions(event.newValue)
})

export function select(id) {
  selected = id
}
export const ids = () => Object.keys(state.models)
// Older sessions advertise just one version per provider.
export function versions(model) {
  const info = state.models[model]
  return info.versions ?? { [info.id]: info.name }
}
export const providerFor = (version) => ids().find((model) => Object.hasOwn(versions(model), version))
export const current = () => findRun(selected)
export const findRun = (id) => state?.runs.find((r) => r.id === id)
export const running = () => state?.runs.find((r) => !r.end)

export async function api(path, data = {}, retryState = true) {
  const res = await fetch('/' + path, {
    signal: path === 'state' ? AbortSignal.timeout(15000) : undefined,
    method: 'POST',
    body: JSON.stringify(data),
    headers: {
      'Content-Type': 'application/json',
      'X-Gym-Replay': '13',
      ...(state?.account && { 'X-Gym-Account': state.account }),
    },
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
  // Expiry can move on renewal. Keep a deletion while the runner still returns that ID.
  for (const id of hiddenRuns) if (!findRun(id)) hiddenRuns.delete(id)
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
  const next = await api('state', { frames, present: typeof document !== 'undefined' && document.hasFocus() })
  if (seq !== serial) return
  if (state && next.account !== state.account) {
    location.reload()
    return
  }
  for (const r of next.runs) {
    if (r.from) r.steps = findRun(r.id).steps.slice(0, r.from).concat(r.steps)
  }
  if (state?.expires && !next.expires) {
    await recordings.finish()
    if (seq !== serial) return
  }
  const first = !state
  if (next.account) {
    if (first || state.completed !== next.completed || (state.expires && !next.expires)) cloud.invalidate()
    await cloud.sync(next, current())
    if (seq !== serial) return
  }
  state = next
  if (first && typeof window !== 'undefined' && next.account !== null) {
    const init = next.account ? cloud.checkLegacy(next.account).catch(() => {}) : openArchive()
    await Promise.all([init, openDevice(next.account, api).catch(() => {})])
  }
  archive = !!next.account || recordings.available
  if (next.account === undefined) mergeArchive()
  return first
}

export async function removeRun(key) {
  if (state.account) return cloud.remove(state.account, key)
  await recordings.remove(key)
  hiddenRuns.add(key)
  try {
    localStorage.setItem(deletionKey, JSON.stringify({ ids: [...hiddenRuns] }))
  } catch {
    storageProblem()
  }
}

export async function saveReview(r, draft) {
  let review = { ...draft, wrong: draft.verdict === 'fail' ? draft.wrong : null, at: Date.now() }
  if (state.account) review = await cloud.grade(state.account, r.id, review)
  else await recordings.grade(r, review)
  const run = findRun(r.id)
  if (run) run.review = review
}
