// Hosted saves expose metadata only. IndexedDB still supports local mode and
// importing encrypted saves from the original device.
import { request } from './history.js'

export const saved = new Map()
let db,
  vault,
  enabled = false
export let candidates = []
export const canSave = () => (vault ? enabled : !!db)
export const savedTenant = () => saved.get('login')?.tenant

async function database(account) {
  const open = indexedDB.open(account ? 'mando-connections-' + account : 'mando-connections', 1)
  open.onupgradeneeded = () => open.result.createObjectStore('connections', { keyPath: 'id' })
  return request(open)
}

const rows = (db) => request(db.transaction('connections').objectStore('connections').getAll())
export async function openDevice(account, api) {
  if (!account) db = await database()
  else {
    vault = (data) => api('connections', data)
    try {
      db = await database(account)
      candidates = await rows(db)
      const owner = localStorage.getItem('gym.import.account')
      if (!owner || owner === account) {
        const old = await database()
        for (const row of await rows(old))
          if (!candidates.some((r) => r.id === row.id)) candidates.push({ ...row, legacy: true })
        old.close()
      }
    } catch {
      /* Account saves also work without browser storage. */
    }
  }
  await readDevice()
}
export async function readDevice(action) {
  if (vault) {
    const result = await vault(action)
    enabled = result.enabled
    saved.clear()
    for (const { id, tenant } of result.saved) saved.set(id, { id, tenant: tenant ?? undefined, account: true })
    candidates = candidates.filter((row) => !saved.has(row.id))
    return result.linked
  }
  if (!db) return
  const entries = await rows(db)
  saved.clear()
  for (const row of entries) saved.set(row.id, row)
}
export async function linkDevice() {
  const link = candidates
  const linked = await readDevice({ link })
  // Leave conflicts and entries updated by another tab untouched.
  for (const { id, legacy, sealed } of link) {
    if (!linked.includes(id)) continue
    const source = legacy ? await database() : db
    const tx = source.transaction('connections', 'readwrite')
    const store = tx.objectStore('connections')
    const entry = store.get(id)
    entry.onsuccess = () => {
      if (entry.result?.sealed === sealed) store.delete(id)
    }
    if (legacy) source.close()
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve
      tx.onabort = () => reject(Error('Saved to your account. Could not remove the old browser copy.'))
    })
  }
}

// Omit the value to remove one credential, or both arguments to forget the device.
export async function remember(id, value) {
  if (vault) return readDevice({ remove: id })
  if (!db) return
  const entry = value && { id, sealed: value.sealed, tenant: value.tenant }
  await new Promise((resolve, reject) => {
    const tx = db.transaction('connections', 'readwrite')
    const store = tx.objectStore('connections')
    tx.oncomplete = resolve
    tx.onabort = () => reject(Error('Could not update saved connections. Check browser storage.'))
    if (!id) store.clear()
    else if (entry) store.put(entry)
    else store.delete(id)
  })
  if (!id) saved.clear()
  else if (entry) saved.set(id, entry)
  else saved.delete(id)
}
