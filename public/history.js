import { archivedReset, snapshot } from './runs.js'
// Only replay data crosses this boundary. Never store /state, credentials or sign-in previews.
const saved = new Map(),
  inflight = new Map(),
  copying = new Map()
export let available = false
let db
export const request = (operation) =>
  new Promise((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result)
    operation.onerror = () => reject(operation.error)
  })

function write(change) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['runs', 'frames'], 'readwrite')
    tx.oncomplete = resolve
    tx.onabort = () => reject(tx.error || Error('Storage unavailable'))
    try {
      change(tx.objectStore('runs'), tx.objectStore('frames'))
    } catch (err) {
      tx.abort()
      reject(err)
    }
  })
}
export async function open() {
  const req = indexedDB.open('mando-browser-gym', 1)
  req.onupgradeneeded = () => {
    req.result.createObjectStore('runs', { keyPath: 'id' })
    req.result.createObjectStore('frames')
  }
  db = await request(req)
  const rows = await request(db.transaction('runs').objectStore('runs').getAll())
  available = true
  for (const r of rows) if (!r.practice && r.model !== 'demo') saved.set(r.id, { ...r, reset: archivedReset(r) })
}
export function merge(state) {
  const live = new Map(state.runs.map((r) => [r.id, r]))
  const groups = new Map()
  for (const r of saved.values()) {
    const active = live.get(r.id)
    if (!active) state.runs.push({ ...r, archived: true })
    else {
      if (r.review) active.review = r.review
      if (r.incompleteFrames) active.incompleteFrames = true
    }
    if (r.billing) groups.set(r.billing.ids[0], r.billing)
  }
  state.settlements = [...groups.values()]
  state.runs.sort((a, b) => b.start - a.start)
}
export const finish = () => Promise.allSettled([...copying.values()])
export async function remove(id) {
  if (copying.has(id)) await copying.get(id).catch(() => {})
  await write((runs, frames) => {
    runs.delete(id)
    frames.delete(IDBKeyRange.bound([id, 0], [id, Infinity]))
  })
  saved.delete(id)
}
const frameKey = (id, i) => [id, i]
export function frame(r, i, signal) {
  const key = r.id + '-' + i
  if (inflight.has(key)) return inflight.get(key)
  const work = (async () => {
    const blob = await request(db.transaction('frames').objectStore('frames').get(frameKey(r.id, i)))
    if (blob) return blob
    if (r.archived) throw Error('Missing screen')
    const response = await fetch('/' + key + '.png', { signal: signal ?? AbortSignal.timeout(15000) })
    if (!response.ok || !response.headers.get('content-type')?.startsWith('image/png')) throw Error('Missing screen')
    return response.blob()
  })().finally(() => inflight.delete(key))
  inflight.set(key, work)
  return work
}
async function record(r) {
  const current = saved.get(r.id)
  if ((current?.review?.at || 0) > (r.review?.at || 0)) r.review = current.review
  if (available)
    await write((runs) => {
      const prior = runs.get(r.id)
      prior.onsuccess = () => {
        // Another tab may have graded the run while this one was copying frames.
        if ((prior.result?.review?.at || 0) > (r.review?.at || 0)) r.review = prior.result.review
        if (
          prior.result &&
          r.interrupted &&
          (!prior.result.interrupted || prior.result.steps.length > r.steps.length || prior.result.frame > r.frame)
        ) {
          r = prior.result
          return
        }
        runs.put(r)
      }
    })
  saved.set(r.id, r)
}
// Persist receipts and usage before downloading images. Never invent a final
// answer or verified reset for a run whose terminal state was never received.
async function copy(run, previous) {
  const r = snapshot(run)
  delete r.incompleteFrames
  const last = saved.get(r.id)
  const gaps = [...(last?.gaps || [])]
  for (let i = (last?.frame ?? -1) + 1; i <= r.frame; i++) gaps.push(i)
  if (!r.end) {
    r.interrupted = true
    r.end = r.steps.at(-1)?.at || r.start
    r.error = 'Recording interrupted. Check Workday before retrying.'
    delete r.result
    if (r.reset) r.reset = { ...r.reset, status: 'blocked', integrity: undefined, message: r.error }
  }
  if (!gaps.length) return record(r)
  await record({ ...r, incompleteFrames: true, gaps })
  // Never queue a final receipt behind an earlier screenshot transfer.
  await previous?.catch(() => {})
  const deadline = AbortSignal.timeout(15000)
  const missing = []
  for (const [index, i] of gaps.entries()) {
    if (deadline.aborted) {
      // Rotate a slow image to the back before the next poll.
      missing.unshift(...gaps.slice(index))
      break
    }
    const image = await frame(run, i, deadline).catch(() => null)
    if (image) await write((_, frames) => frames.put(image, frameKey(r.id, i)))
    else missing.push(i)
  }
  if (missing.length < gaps.length || deadline.aborted)
    await record(missing.length ? { ...r, incompleteFrames: true, gaps: missing } : r)
}
export function capture(r) {
  const previous = copying.get(r.id)
  const stored = saved.get(r.id)
  if (previous && (!r.end || previous.terminal)) return
  if (
    stored &&
    !stored.incompleteFrames &&
    (r.end
      ? stored.end === r.end && stored.error === r.error
      : stored.frame >= r.frame &&
        stored.steps.length >= r.steps.length &&
        stored.meter?.responses === r.meter?.responses &&
        stored.approvals?.length === r.approvals?.length)
  )
    return
  const promise = copy(r, previous).finally(() => {
    if (copying.get(r.id) === promise) copying.delete(r.id)
  })
  promise.terminal = !!r.end
  copying.set(r.id, promise)
  return promise
}
export async function grade(r, review) {
  await copying.get(r.id)
  const existing = available ? saved.get(r.id) : snapshot(r)
  if (!existing || (available && r.end !== existing.end)) throw Error('Replay is still saving. Try again.')
  await record({ ...existing, review })
}
