/**
 * WArsip Desktop — preload aman (contextIsolation: true, sandbox: true).
 * Menjembatani API desktop terbatas ke halaman setup/error **dan** ke halaman
 * aplikasi WArsip (dipakai fitur notifikasi pembaruan otomatis).
 */
const { contextBridge, ipcRenderer } = require('electron');

const UPDATE_EVENT = 'updater:update-available';

contextBridge.exposeInMainWorld('warsipDesktop', {
  getState: () => ipcRenderer.invoke('desktop:get-state'),
  testLocal: (payload) => ipcRenderer.invoke('desktop:test-local', payload),
  saveLocal: (payload) => ipcRenderer.invoke('desktop:save-local', payload),
  testRemote: (url) => ipcRenderer.invoke('desktop:test-remote', url),
  saveRemote: (url) => ipcRenderer.invoke('desktop:save-remote', url),
  closeSetup: () => ipcRenderer.invoke('desktop:close-setup'),
  reloadApp: () => ipcRenderer.invoke('desktop:reload-app'),
  switchMode: () => ipcRenderer.invoke('desktop:switch-mode'),
  openExternal: (url) => ipcRenderer.invoke('desktop:open-external', url),

  /* --- Notifikasi pembaruan otomatis (Update Checker) --- */
  /** Dipanggil saat main process menemukan rilis lebih baru. Mengembalikan fungsi pelepas listener. */
  onUpdateAvailable: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, info) => {
      try {
        callback(info);
      } catch {
        /* error di renderer tidak boleh mematikan pemeriksa pembaruan */
      }
    };
    ipcRenderer.on(UPDATE_EVENT, listener);
    // Beri tahu main process bahwa notifikasi in-app siap menerima event.
    try {
      ipcRenderer.send('updater:ready');
    } catch {
      /* channel belum terdaftar — abaikan */
    }
    return () => ipcRenderer.removeListener(UPDATE_EVENT, listener);
  },
  /** Buka tautan (installer/halaman rilis) di browser default sistem. */
  openExternalUrl: (url) => ipcRenderer.invoke('updater:open-external', url),
  /** Pemicu manual dari UI; hasil: { ok, status: 'update-available'|'up-to-date'|'error', info?, error? }. */
  checkForUpdates: (options) => ipcRenderer.invoke('updater:check', options || {}),

  platform: process.platform,
});
