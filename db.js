// Tiny IndexedDB wrapper. kv: sessions per (code, round). queue: pending uploads with their Blob. Local only.
const DB = 'kouxing-recorder', VER = 2;
let dbp = null;
function open() {
  if (dbp) return dbp;
  dbp = new Promise((ok, bad) => {
    if (!('indexedDB' in globalThis)) return bad(new Error('no indexedDB'));
    const r = indexedDB.open(DB, VER);
    r.onupgradeneeded = () => {
      const db = r.result;
      for (const s of ['kv', 'queue']) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s);
      if (db.objectStoreNames.contains('clips')) db.deleteObjectStore('clips'); // v1 (zip export) store
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => bad(r.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((ok, bad) => {
    const t = db.transaction(store, mode); const s = t.objectStore(store);
    const req = fn(s);
    t.oncomplete = () => ok(req && req.result);
    t.onerror = () => bad(t.error); t.onabort = () => bad(t.error);
  });
}
export const getKV = (k) => tx('kv', 'readonly', (s) => s.get(k));
export const putKV = (k, v) => tx('kv', 'readwrite', (s) => s.put(v, k));
/** Durable upload queue for uploader.js. */
export const queueStore = {
  put: (job) => tx('queue', 'readwrite', (s) => s.put(job, job.id)),
  all: () => tx('queue', 'readonly', (s) => s.getAll()),
  del: (id) => tx('queue', 'readwrite', (s) => s.delete(id)),
};
