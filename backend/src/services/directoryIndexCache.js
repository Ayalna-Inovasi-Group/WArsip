/**
 * Cache singkat untuk "directory index" (companies + categories + folders).
 *
 * Setiap request data (tree, files, folders, dashboard) sebelumnya menjalankan
 * 3 query penuh ke MySQL. Di server produksi satu round trip MySQL ±20-25 ms,
 * jadi index ini menyumbang ±75 ms per request. Dengan cache TTL pendek +
 * invalidasi otomatis saat ada operasi tulis, biayanya turun jadi ~0.
 *
 * Keamanan data: cache hanya berisi daftar perusahaan/kategori/folder (bukan
 * data arsip/file), TTL default 10 detik, dan setiap INSERT/UPDATE/DELETE pada
 * ketiga tabel langsung menginvalidasi cache.
 */
import { subscribeDirectoryMutations } from '../db/writeEvents.js';

const DEFAULT_TTL_MS = Number(process.env.DIRECTORY_INDEX_TTL_MS || 10_000);

let cached = null; // { index, expiresAt }
let inFlight = null; // { promise }
let version = 0;

export function invalidateDirectoryIndex() {
  version += 1;
  cached = null;
}

export async function loadCachedDirectoryIndex(build, { ttlMs = DEFAULT_TTL_MS } = {}) {
  const now = Date.now();
  if (cached && cached.expiresAt > now) return cached.index;
  if (inFlight) return inFlight.promise;

  const startVersion = version;
  const promise = build()
    .then((index) => {
      // Jangan menimpa cache dengan hasil build yang sudah kedaluwarsa karena
      // ada operasi tulis saat build berjalan.
      if (startVersion === version) {
        cached = { index, expiresAt: Date.now() + ttlMs };
      }
      return index;
    })
    .finally(() => {
      if (inFlight && inFlight.promise === promise) inFlight = null;
    });

  inFlight = { promise };
  return promise;
}

/** Statistik ringan untuk log/diagnostik (tidak dipakai di jalur kritis). */
export function directoryCacheState() {
  return { hasCache: Boolean(cached), expiresInMs: cached ? cached.expiresAt - Date.now() : 0, version };
}

// Setiap operasi tulis ke companies/categories/folders otomatis membuang cache.
subscribeDirectoryMutations(() => invalidateDirectoryIndex());
