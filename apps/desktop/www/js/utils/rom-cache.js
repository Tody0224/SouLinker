/**
 * Cache local de ROMs em IndexedDB para restaurar automaticamente a última ROM
 * carregada após F5/recarregamento sem precisar escolher o arquivo novamente.
 */

const DB_NAME = 'soulinker_rom_cache_v1';
const STORE_NAME = 'roms';
const DB_VERSION = 1;

export function buildRomCacheKeys(consoleMode, roomCode = '') {
  const mode = consoleMode === 'nds' ? 'nds' : 'gba';
  const cleanCode = String(roomCode || '').trim().toUpperCase();
  const keys = [];
  if (cleanCode && !/^[0-9A-F]{16}$/.test(cleanCode)) {
    keys.push(`${mode}:room:${cleanCode}`);
  }
  keys.push(`${mode}:last`);
  return keys;
}

function openRomCacheDb() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveCachedRom(consoleMode, roomCode, fileName, bytes) {
  if (!fileName || !bytes || bytes.byteLength === 0) return false;
  const db = await openRomCacheDb();
  if (!db) return false;

  const buffer =
    bytes instanceof Uint8Array
      ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
      : bytes instanceof ArrayBuffer
        ? bytes.slice(0)
        : null;
  if (!buffer) return false;

  const record = {
    fileName: String(fileName),
    bytes: buffer,
    savedAt: Date.now()
  };
  const keys = buildRomCacheKeys(consoleMode, roomCode);

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const k of keys) {
        store.put(record, k);
      }
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
    } catch {
      try {
        db.close();
      } catch {}
      resolve(false);
    }
  });
}

export async function loadCachedRom(consoleMode, roomCode = '') {
  const db = await openRomCacheDb();
  if (!db) return null;
  const keys = buildRomCacheKeys(consoleMode, roomCode);

  const readKey = (key) =>
    new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });

  try {
    for (const k of keys) {
      const rec = await readKey(k);
      if (rec && rec.fileName && rec.bytes && rec.bytes.byteLength > 0) {
        return rec;
      }
    }
    return null;
  } finally {
    try {
      db.close();
    } catch {}
  }
}

export async function clearCachedRom(consoleMode, roomCode = '') {
  const db = await openRomCacheDb();
  if (!db) return false;
  const keys = buildRomCacheKeys(consoleMode, roomCode);
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const k of keys) {
        store.delete(k);
      }
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
    } catch {
      try {
        db.close();
      } catch {}
      resolve(false);
    }
  });
}
