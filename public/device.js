// Only opaque, tenant- or provider-bound values go here. The browser cannot
// read the HttpOnly device key through JavaScript. Replays use a separate DB.
import { request } from './history.js'

export const saved = new Map()
let db
export const canSave = () => !!db
export const savedTenant = () => saved.get('login')?.tenant

export async function openDevice(account) {
  const open = indexedDB.open(account ? 'mando-connections-' + account : 'mando-connections', 1)
  open.onupgradeneeded = () => open.result.createObjectStore('connections', { keyPath: 'id' })
  db = await request(open)
  await readDevice()
}

export async function readDevice() {
  if (!db) return
  const rows = await request(db.transaction('connections').objectStore('connections').getAll())
  saved.clear()
  for (const row of rows) saved.set(row.id, row)
}

// Omit the value to remove one credential, or both arguments to forget the device.
export async function remember(id, value) {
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
