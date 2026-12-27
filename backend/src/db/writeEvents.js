/**
 * Bus ringan untuk memberi tahu modul cache bahwa tabel direktori
 * (`companies`, `categories`, `folders`) berubah.
 *
 * Modul ini sengaja tanpa import lain supaya aman dipakai oleh `db/pool.js`
 * (menghindari circular import dengan service).
 */
const DIRECTORY_TABLES = new Set(['companies', 'categories', 'folders']);
// Tabel yang perubahannya membatalkan cache hasil query agregat
// (daftar perusahaan/kategori + hitungan file). `activities` & chat tidak
// dimasukkan supaya pencatatan aktivitas tidak terus-menerus menghapus cache.
const DATA_TABLES = new Set([
  'companies',
  'categories',
  'folders',
  'files',
  'users',
  'user_company_access',
  'company_whatsapp_whitelist',
  'user_whatsapp_numbers',
  'settings',
]);
const listeners = new Set();
const dataListeners = new Set();

export function subscribeDirectoryMutations(handler) {
  if (typeof handler !== 'function') return () => {};
  listeners.add(handler);
  return () => listeners.delete(handler);
}

export function subscribeDataMutations(handler) {
  if (typeof handler !== 'function') return () => {};
  dataListeners.add(handler);
  return () => dataListeners.delete(handler);
}

export function publishDirectoryMutation(table = null) {
  if (table && !DIRECTORY_TABLES.has(table)) return;
  for (const handler of listeners) {
    try {
      handler(table);
    } catch {
      /* kegagalan invalidasi cache tidak boleh menggagalkan request */
    }
  }
  publishDataMutation(table);
}

export function publishDataMutation(table = null) {
  if (table && !DATA_TABLES.has(table)) return;
  for (const handler of dataListeners) {
    try {
      handler(table);
    } catch {
      /* abaikan */
    }
  }
}

/** Deteksi nama tabel dari query tulis sederhana (INSERT/REPLACE/UPDATE/DELETE). */
export function writeTableOf(sql) {
  const match =
    /^\s*(?:INSERT\s+(?:IGNORE\s+)?INTO|REPLACE\s+INTO|UPDATE|DELETE\s+FROM)\s+`?([A-Za-z0-9_]+)`?/i.exec(
      String(sql || ''),
    );
  return match ? match[1].toLowerCase() : null;
}

export { DIRECTORY_TABLES };
