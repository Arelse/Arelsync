// Private Safe storage. Lives in its own IndexedDB database so it never
// touches the rest of the app's data. Three stores:
//   items - one small record per photo/video (includes a tiny thumbnail Blob)
//   files - the full-size Blob for each item, keyed by item id (read only when viewing)
//   meta  - small key/value data (the album list)
const DB_NAME = 'arelsync_vault'
let dbPromise = null

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains('items')) db.createObjectStore('items', { keyPath: 'id' })
        if (!db.objectStoreNames.contains('files')) db.createObjectStore('files')
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta')
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => { dbPromise = null; reject(req.error) }
    })
  }
  return dbPromise
}

const asPromise = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result)
  req.onerror = () => reject(req.error)
})
const txDone = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve(true)
  tx.onerror = () => reject(tx.error)
  tx.onabort = () => reject(tx.error || new Error('Storage write was cancelled'))
})

export async function getMeta(key, fallback = null) {
  const db = await open()
  const v = await asPromise(db.transaction('meta').objectStore('meta').get(key))
  return v === undefined ? fallback : v
}

export async function setMeta(key, value) {
  const db = await open()
  const tx = db.transaction('meta', 'readwrite')
  tx.objectStore('meta').put(value, key)
  return txDone(tx)
}

export async function listItems() {
  const db = await open()
  return asPromise(db.transaction('items').objectStore('items').getAll())
}

export async function saveItem(item, file) {
  const db = await open()
  const tx = db.transaction(['items', 'files'], 'readwrite')
  tx.objectStore('items').put(item)
  if (file) tx.objectStore('files').put(file, item.id)
  return txDone(tx)
}

export async function getFile(id) {
  const db = await open()
  return asPromise(db.transaction('files').objectStore('files').get(id))
}

// patch can be an object (merged in) or a function (record) => newRecord
export async function patchItems(ids, patch) {
  const db = await open()
  const tx = db.transaction('items', 'readwrite')
  const store = tx.objectStore('items')
  for (const id of ids) {
    const req = store.get(id)
    req.onsuccess = () => {
      const cur = req.result
      if (cur) store.put(typeof patch === 'function' ? patch(cur) : { ...cur, ...patch })
    }
  }
  return txDone(tx)
}

export async function deleteForever(ids) {
  const db = await open()
  const tx = db.transaction(['items', 'files'], 'readwrite')
  for (const id of ids) {
    tx.objectStore('items').delete(id)
    tx.objectStore('files').delete(id)
  }
  return txDone(tx)
}

export async function wipeVault() {
  const db = await open()
  const tx = db.transaction(['items', 'files', 'meta'], 'readwrite')
  tx.objectStore('items').clear()
  tx.objectStore('files').clear()
  tx.objectStore('meta').clear()
  return txDone(tx)
}
