/**
 * Prefetch chunk halaman (React.lazy) agar perpindahan menu terasa instan.
 * Dipanggil saat pointer menyentuh item sidebar, dan saat browser idle.
 */
const LOADERS = {
  '/dashboard': () => import('../pages/Dashboard.jsx'),
  '/whatsapp': () => import('../pages/WhatsApp.jsx'),
  '/arsip': () => import('../pages/Archive.jsx'),
  '/dokumen': () => import('../pages/Documents.jsx'),
  '/media': () => import('../pages/Media.jsx'),
  '/unggah': () => import('../pages/Upload.jsx'),
  '/pengaturan': () => import('../pages/Settings.jsx'),
  '/account': () => import('../pages/Account.jsx'),
};

const requested = new Set();

export function prefetchRoute(path) {
  const loader = LOADERS[path];
  if (!loader || requested.has(path)) return;
  requested.add(path);
  // Gagal prefetch tidak boleh mengganggu navigasi — chunk tetap dimuat saat dibutuhkan.
  loader().catch(() => requested.delete(path));
}
