/**
 * Cache TTL generik untuk hasil query agregat yang mahal
 * (mis. daftar perusahaan/kategori beserta hitungan file).
 *
 * Diinvalidasi otomatis setiap ada operasi tulis pada tabel data
 * (lihat `db/writeEvents.js` → `publishDataMutation`).
 */
import { subscribeDataMutations } from '../db/writeEvents.js';

const store = new Map(); // key -> { value, expiresAt }
const DEFAULT_TTL_MS = Number(process.env.QUERY_CACHE_TTL_MS || 15_000);

export function invalidateQueryCache(prefix = '') {
  if (!prefix) {
    store.clear();
    return;
  }
  for (const key of [...store.keys()]) {
    if (key.startsWith(prefix)) store.delete(key);
  }
}

/**
 * Jalankan `producer` hanya bila cache kosong/kedaluwarsa.
 * Promise yang sedang berjalan dipakai bersama → tidak ada query ganda
 * saat beberapa request datang bersamaan.
 */
export async function cachedQuery(key, producer, { ttlMs = DEFAULT_TTL_MS } = {}) {
  const hit = store.get(key);
  const now = Date.now();
  if (hit && hit.expiresAt > now) return hit.value;
  if (hit && hit.pending) return hit.pending;

  const pending = Promise.resolve()
    .then(producer)
    .then((value) => {
      const current = store.get(key);
      if (!current || current.pending === pending) {
        store.set(key, { value, expiresAt: Date.now() + ttlMs });
      }
      return value;
    })
    .catch((error) => {
      store.delete(key);
      throw error;
    });

  store.set(key, { ...(hit || {}), pending });
  return pending;
}

export function queryCacheStats() {
  return { keys: store.size };
}

subscribeDataMutations(() => invalidateQueryCache());
