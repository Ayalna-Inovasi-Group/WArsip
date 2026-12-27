/**
 * Cache memori ringan untuk GET API (pola *stale-while-revalidate*).
 *
 * Tujuan performa: perpindahan menu tidak lagi memicu fetch ulang dari nol.
 * Data yang sudah pernah diambil (daftar perusahaan, kategori, folder, dsb.)
 * ditampilkan seketika dari cache, lalu diperbarui di latar belakang bila
 * sudah melewati `staleTime`.
 *
 * Cache dibuang otomatis setiap ada operasi tulis (POST/PUT/PATCH/DELETE)
 * lewat interceptor di `lib/api.js`, dan bisa juga manual lewat
 * `invalidateCache(prefix)`.
 */
const store = new Map(); // url -> { data, ts }
const inflight = new Map(); // url -> Promise
const invalidateListeners = new Set();

/** Daftarkan callback yang dipanggil setiap cache dibuang (mis. cache node tree). */
export function subscribeCacheInvalidation(handler) {
  if (typeof handler !== 'function') return () => {};
  invalidateListeners.add(handler);
  return () => invalidateListeners.delete(handler);
}

export function getCached(url) {
  const entry = store.get(url);
  return entry ? entry.data : undefined;
}

export function hasCached(url) {
  return store.has(url);
}

export function isCacheFresh(url, staleTimeMs = 0) {
  const entry = store.get(url);
  if (!entry) return false;
  return Date.now() - entry.ts < staleTimeMs;
}

export function setCached(url, data) {
  store.set(url, { data, ts: Date.now() });
}

export function invalidateCache(prefix = '') {
  if (!prefix) {
    store.clear();
  } else {
    for (const key of [...store.keys()]) {
      if (key.startsWith(prefix)) store.delete(key);
    }
  }
  for (const listener of invalidateListeners) {
    try {
      listener(prefix);
    } catch {
      /* listener tidak boleh menggagalkan request */
    }
  }
}

/** Simpan promise yang sedang berjalan supaya request identik tidak dobel. */
export function trackRequest(url, promise) {
  inflight.set(url, promise);
  const cleanup = () => {
    if (inflight.get(url) === promise) inflight.delete(url);
  };
  promise.then(cleanup, cleanup);
  return promise;
}

export function getInflight(url) {
  return inflight.get(url);
}

export function cacheSize() {
  return store.size;
}
