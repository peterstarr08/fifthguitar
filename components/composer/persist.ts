// Tiny IndexedDB wrapper: imported audio files (by content hash) and the autosaved session.

const DB = "fifthguitar-composer";
let dbp: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("audio");
      req.result.createObjectStore("kv");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

async function run<T>(store: "audio" | "kv", mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const req = f(db.transaction(store, mode).objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export const putAudio = (key: string, blob: Blob) => run("audio", "readwrite", (s) => s.put(blob, key));
export const getAudio = (key: string) => run<Blob | undefined>("audio", "readonly", (s) => s.get(key));
export const putKv = (key: string, value: string) => run("kv", "readwrite", (s) => s.put(value, key));
export const getKv = (key: string) => run<string | undefined>("kv", "readonly", (s) => s.get(key));
