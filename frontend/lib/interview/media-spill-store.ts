/**
 * IndexedDB overflow for proctoring media chunks. When the upload backlog
 * grows past the in-memory budget (slow uplink), new chunks are parked on
 * disk instead of in the JS heap, so a long outage neither crashes the tab nor
 * loses recording data.
 */

export interface MediaSpillStore {
  put: (key: string, blob: Blob) => Promise<void>;
  get: (key: string) => Promise<Blob | null>;
  delete: (key: string) => Promise<void>;
}

const DB_NAME = 'interview-media-spill';
const STORE_NAME = 'chunks';
const DB_VERSION = 1;

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
  });
}

/** Returns null when IndexedDB is unavailable (SSR, private mode, tests). */
export function createIndexedDbSpillStore(): MediaSpillStore | null {
  if (typeof indexedDB === 'undefined') return null;

  let dbPromise: Promise<IDBDatabase> | null = null;
  const openDb = (): Promise<IDBDatabase> => {
    if (!dbPromise) {
      dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains(STORE_NAME)) {
            request.result.createObjectStore(STORE_NAME);
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
      }).catch((error: unknown) => {
        dbPromise = null;
        throw error;
      });
    }
    return dbPromise;
  };

  return {
    put: async (key, blob) => {
      const db = await openDb();
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(blob, key);
      await transactionDone(tx);
    },
    get: async (key) => {
      const db = await openDb();
      const tx = db.transaction(STORE_NAME, 'readonly');
      const value = await requestToPromise(tx.objectStore(STORE_NAME).get(key));
      return value instanceof Blob ? value : null;
    },
    delete: async (key) => {
      const db = await openDb();
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(key);
      await transactionDone(tx);
    },
  };
}
