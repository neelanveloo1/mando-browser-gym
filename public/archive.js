// A hosted browser keeps only the searchable index and the open replay in memory.
import { request } from './history.js'
import { snapshot, archivedReset } from './runs.js'

let index = new Map(),
  refreshAt = 0,
  revision = 0
export let importCount = 0
const call = async (account, path, data = {}) => {
  const image = data instanceof Blob
  const response = await fetch('/' + path, {
    method: 'POST',
    headers: { 'Content-Type': image ? 'image/png' : 'application/json', 'X-Gym-Account': account },
    body: image ? data : JSON.stringify(data),
    signal: AbortSignal.timeout(30000),
  })
  if (response.status === 401 || response.status === 403) location.reload()
  if (!response.ok) throw Error('Could not sync private history. Try again.')
  return response.headers.get('content-type')?.startsWith('image/png') ? response.blob() : response.json()
}
const path = (id, part) => 'history/' + id + '/' + part
export const frame = (account, id, i) => call(account, path(id, i))
export async function detail(account, id) {
  const run = await call(account, path(id, 'trace'))
  if (!index.has(id)) throw Error('Replay removed.')
  return { ...run, archived: true }
}
export async function grade(account, id, review) {
  const saved = await call(account, path(id, 'review'), review)
  ++revision
  if (index.has(id)) index.get(id).review = saved
  return saved
}
export async function remove(account, id) {
  await call(account, path(id, 'delete'))
  ++revision
  index.delete(id)
}

export function invalidate() {
  refreshAt = 0
}
export async function sync(next, selected) {
  const live = next.runs
  if (Date.now() >= refreshAt) {
    const seq = ++revision
    const rows = new Map()
    let before
    do {
      const page = await call(next.account, 'history', { before })
      for (const r of page.runs) rows.set(r.id, { ...r, archived: true })
      before = page.before
    } while (before)
    if (seq === revision) {
      index = rows
      refreshAt = Date.now() + 30000
    }
  }
  const active = new Set(live.map((r) => r.id))
  for (const row of index.values()) {
    if (active.has(row.id)) continue
    if (row.id !== selected?.id) live.push({ ...row })
    else if (selected.archived) live.push({ ...selected, review: row.review })
    else live.push(await detail(next.account, row.id))
  }
  next.settlements = [...new Map(live.filter((r) => r.billing).map((r) => [r.billing.ids[0], r.billing])).values()]
  live.sort((a, b) => b.start - a.start)
}

// Pre-account recordings have no trustworthy owner. Only import on explicit
// confirmation from the original profile. Never render them as account data first.
const claim = 'gym.import.account'
const copied = 'gym.imported.'
async function legacy(account) {
  const owner = localStorage.getItem(claim)
  if (owner && owner !== account) return
  if (indexedDB.databases && !(await indexedDB.databases()).some((item) => item.name === 'mando-browser-gym')) return
  const db = await request(indexedDB.open('mando-browser-gym', 1))
  if (db.objectStoreNames.contains('runs')) return db
  db.close()
}
async function pending(db) {
  const runs = await request(db.transaction('runs').objectStore('runs').getAll())
  return runs.filter((r) => !r.practice && r.model !== 'demo' && !localStorage.getItem(copied + r.id))
}
export async function checkLegacy(account) {
  const db = await legacy(account)
  if (!db) return
  importCount = (await pending(db)).length
  db.close()
}
export async function migrate(account, progress) {
  return navigator.locks.request(claim, async () => {
    const db = await legacy(account)
    if (!db) throw Error('No recordings to import.')
    localStorage.setItem(claim, account)
    try {
      const runs = await pending(db)
      for (const [n, r] of runs.entries()) {
        progress(n + 1, runs.length)
        const run = snapshot({ ...r, reset: archivedReset(r) })
        const upload = (part, data) => call(account, 'record/' + r.id + '/' + part, data)
        const { saved } = await upload('progress', run)
        if (!saved) {
          const copyFrame = async (i) => {
            const blob = await request(db.transaction('frames').objectStore('frames').get([r.id, i]))
            if (blob) await upload(i, blob)
            else run.incompleteFrames = true
          }
          for (let i = 0; i <= r.frame; i += 4) {
            await Promise.all(Array.from({ length: Math.min(4, r.frame - i + 1) }, (_, n) => copyFrame(i + n)))
          }
          const receipt = await upload('trace', run)
          if (!receipt.saved) throw Error('Upload incomplete. Try again.')
        }
        localStorage.setItem(copied + r.id, '1')
        importCount--
      }
      importCount = 0
    } finally {
      invalidate()
      db.close()
    }
  })
}
