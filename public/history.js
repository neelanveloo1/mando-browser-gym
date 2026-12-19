import { archivedReset, snapshot, regrades } from './runs.js'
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

// A separate local store survives runner shutdowns and does not upgrade open replay databases.
export async function frozenRubric(tenant, task, create) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([2, tenant, task])))
  const id = Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('')
  return navigator.locks.request('gym-rubric-' + id, async () => {
    const open = indexedDB.open('mando-rubrics', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('rubrics')
    const db = await request(open)
    try {
      const saved = await request(db.transaction('rubrics').objectStore('rubrics').get(id))
      if (saved) return saved
      const { plan } = await create()
      await new Promise((resolve, reject) => {
        const tx = db.transaction('rubrics', 'readwrite')
        tx.oncomplete = resolve
        tx.onabort = () => reject(Error('Could not save the rubric. The task did not run.'))
        tx.objectStore('rubrics').add(plan, id)
      })
      return plan
    } finally {
      db.close()
    }
  })
}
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
      if (r.regrade) active.regrade = r.regrade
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
export function frame(r, i) {
  const key = r.id + '-' + i
  if (inflight.has(key)) return inflight.get(key)
  const work = (async () => {
    const blob = await request(db.transaction('frames').objectStore('frames').get(frameKey(r.id, i)))
    if (blob) return blob
    if (r.archived) throw Error('Missing screen')
    const response = await fetch('/' + key + '.png')
    if (!response.ok || !response.headers.get('content-type')?.startsWith('image/png')) throw Error('Missing screen')
    return response.blob()
  })().finally(() => inflight.delete(key))
  inflight.set(key, work)
  return work
}
async function record(r, next) {
  function append(prior) {
    next.previous = regrades(prior).map(({ previous, ...v }) => v)
    r.regrade = next
  }
  if (next && !available) append(r)
  if (available)
    await write((runs) => {
      const prior = runs.get(r.id)
      prior.onsuccess = () => {
        // Another tab may have graded the run while this one was copying frames.
        if ((prior.result?.review?.at || 0) > (r.review?.at || 0)) r.review = prior.result.review
        if (next) append(prior.result || r)
        else if (prior.result?.regrade) r.regrade = prior.result.regrade
        runs.put(r)
      }
    })
  saved.set(r.id, r)
}
// Commit one frame and its matching action at a time. An expired session can still be replayed through the last saved step.
async function copy(run) {
  const r = snapshot(run)
  if (Number.isInteger(r.frame)) {
    for (let i = (saved.get(r.id)?.frame ?? -1) + 1; i <= r.frame; i++) {
      const image = await frame(run, i)
      const partial = {
        ...r,
        steps: r.steps.slice(0, i),
        frame: i,
        end: r.steps[i - 1]?.at || r.start,
        error: 'Recording interrupted. Showing the last saved screen.',
        reset: r.reset && {
          ...r.reset,
          status: 'blocked',
          integrity: undefined,
          message: 'Recording interrupted. Check the tenant before retrying.',
        },
        result: undefined,
        evaluation: undefined,
        experiment: undefined,
        regrade: undefined,
        review: undefined,
      }
      await write((runs, frames) => {
        frames.put(image, frameKey(r.id, i))
        const prior = runs.get(r.id)
        prior.onsuccess = () => {
          if (!prior.result || (prior.result.error === partial.error && prior.result.frame < i)) runs.put(partial)
        }
      })
      saved.set(r.id, partial)
    }
  }
  if (r.end) await record(r)
}
export function capture(r) {
  const previous = copying.get(r.id)
  const stored = saved.get(r.id)
  if (stored && (r.end ? stored.end === r.end && stored.error === r.error : stored.frame >= r.frame)) return
  // A final response can arrive while a previous screen is still saving.
  // Chain snapshots so End session waits for the last one.
  const promise = (previous || Promise.resolve())
    .catch(() => {})
    .then(() => copy(r))
    .finally(() => {
      if (copying.get(r.id) === promise) copying.delete(r.id)
    })
  copying.set(r.id, promise)
  return promise
}
export async function grade(r, review, regrade) {
  await copying.get(r.id)
  const existing = available ? saved.get(r.id) : snapshot(r)
  if (!existing || (available && r.end !== existing.end)) throw Error('Replay is still saving. Try again.')
  await record(regrade ? { ...existing, regrade: r.regrade } : { ...existing, review }, regrade)
}
