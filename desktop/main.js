/**
 * WArsip Desktop — proses utama Electron (macOS & Windows).
 *
 * Hybrid Mode:
 *  - Mode Lokal (default)  : MySQL lokal → backend WArsip dijalankan otomatis
 *                            (http://127.0.0.1:3333) → frontend di-serve lokal.
 *  - Mode Server Remote    : URL server WArsip milik user (validasi /api/health)
 *                            → jendela langsung memuat aplikasi dari server itu.
 *
 * Tidak ada URL server, nomor, atau kredensial yang di-hardcode di sini.
 */
import { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_APP_PORT,
  DEFAULT_BACKEND_PORT,
  ensureJwtSecret,
  loadConfig,
  localPaths,
  saveConfig,
} from './lib/config.js';
import { normalizeServerUrl, probeRemoteServer } from './lib/remote.js';
import {
  checkBackendHealth,
  findFreePort,
  initLocalDatabase,
  isPortFree,
  spawnLocalBackend,
  stopLocalBackend,
  waitForBackend,
} from './lib/backend.js';
import { startLocalServer } from './lib/localServer.js';
import {
  RELEASES_PAGE_URL,
  checkForUpdate,
  summarizeReleaseNotes,
} from './lib/updater.js';

const APP_TITLE = 'WArsip';
const DESKTOP_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(DESKTOP_DIR, '..');
const DB_NAME_PATTERN = /^[A-Za-z0-9_$]{1,64}$/;

// Pemeriksaan pembaruan: tunda agar startup tetap cepat, lalu ulangi tiap 6 jam.
const UPDATE_CHECK_DELAY_MS = 5000;
const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const UPDATE_CACHE_TTL_MS = 10 * 60 * 1000;

const state = {
  config: null,
  mainWindow: null,
  setupWindow: null,
  splashWindow: null,
  localServer: null,
  backendProcess: null,
  backendPort: 0,
  appOrigin: null,
  loadingErrorPage: false,
  updateCheckTimer: null,
  updateCheckDelay: null,
  updateInfo: null,
  updateListenerReady: false,
  updateCache: { at: 0, result: null },
};

/* ------------------------------------------------------------------ */
/* Path resource (dev vs paket electron-builder)                       */
/* ------------------------------------------------------------------ */

function getStaticDir() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'frontend')
    : path.join(REPO_ROOT, 'frontend', 'dist-desktop');
}

function getBackendDir() {
  return app.isPackaged ? path.join(process.resourcesPath, 'backend') : path.join(REPO_ROOT, 'backend');
}

function getSchemaFile() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'database', 'schema.sql')
    : path.join(REPO_ROOT, 'database', 'schema.sql');
}

function getIconPath() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.join(DESKTOP_DIR, 'build', 'icon.png');
}

function getPreloadPath() {
  return path.join(DESKTOP_DIR, 'preload.cjs');
}

function themeBackground() {
  return nativeTheme.shouldUseDarkColors ? '#111110' : '#faf9f7';
}

/* ------------------------------------------------------------------ */
/* Utilitas                                                            */
/* ------------------------------------------------------------------ */

function openExternalSafe(url) {
  try {
    const parsed = new URL(String(url));
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:') {
      shell.openExternal(parsed.toString());
    }
  } catch {
    /* URL tidak valid → abaikan */
  }
}

function isInternalFileUrl(url) {
  try {
    if (!String(url).startsWith('file://')) return false;
    const filePath = fileURLToPath(url);
    return path.normalize(filePath).startsWith(DESKTOP_DIR);
  } catch {
    return false;
  }
}

/** Validasi & gabungkan input form Mode Lokal dengan konfigurasi tersimpan. */
function sanitizeLocalInput(payload = {}) {
  const current = state.config.local;
  const dbHost = String(payload.dbHost ?? current.dbHost ?? '127.0.0.1').trim() || '127.0.0.1';
  const dbPort = Number.parseInt(String(payload.dbPort ?? current.dbPort ?? 3306), 10);
  const dbUser = String(payload.dbUser ?? current.dbUser ?? 'root').trim() || 'root';
  const dbName = String(payload.dbName ?? current.dbName ?? 'warsip').trim() || 'warsip';
  const dbPassword =
    typeof payload.dbPassword === 'string' && payload.dbPassword !== '' ? payload.dbPassword : current.dbPassword;
  const adminUsername = String(payload.adminUsername ?? current.adminUsername ?? 'admin').trim() || 'admin';
  const adminPassword =
    typeof payload.adminPassword === 'string' && payload.adminPassword !== ''
      ? payload.adminPassword
      : current.adminPassword;

  if (!Number.isFinite(dbPort) || dbPort < 1 || dbPort > 65535) {
    throw new Error('Port MySQL harus berupa angka 1–65535.');
  }
  if (!DB_NAME_PATTERN.test(dbName)) {
    throw new Error('Nama database hanya boleh berisi huruf, angka, garis bawah, atau $.');
  }
  if (!adminPassword) {
    throw new Error('Password admin awal wajib diisi (minimal 8 karakter).');
  }
  if (adminPassword.length < 8) {
    throw new Error('Password admin awal minimal 8 karakter.');
  }
  return {
    local: { dbHost, dbPort, dbUser, dbName, dbPassword, adminUsername, adminPassword },
  };
}

/* ------------------------------------------------------------------ */
/* Pemeriksa pembaruan (GitHub Releases)                               */
/* ------------------------------------------------------------------ */

function showUpToDateDialog(version) {
  dialog.showMessageBox({
    type: 'info',
    title: `${APP_TITLE} — Periksa Pembaruan`,
    message: `Anda sudah menggunakan versi terbaru (v${version})`,
    detail: 'WArsip akan memberi tahu Anda secara otomatis saat pembaruan berikutnya tersedia.',
    buttons: ['Tutup'],
    noLink: true,
  });
}

function showUpdateCheckErrorDialog(message) {
  dialog
    .showMessageBox({
      type: 'warning',
      title: `${APP_TITLE} — Periksa Pembaruan`,
      message: 'Tidak dapat memeriksa pembaruan',
      detail: `${message || 'Permintaan ke GitHub gagal.'}\n\nPeriksa koneksi internet Anda, atau buka halaman rilis secara manual.`,
      buttons: ['Tutup', 'Buka Halaman Rilis'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    })
    .then(({ response }) => {
      if (response === 1) openExternalSafe(RELEASES_PAGE_URL);
    });
}

/** Kirim info pembaruan ke halaman aplikasi (bila jendela utama siap). */
function sendUpdateAvailable(info) {
  const win = state.mainWindow;
  if (!win || win.isDestroyed()) return false;
  try {
    win.webContents.send('updater:update-available', info);
    return true;
  } catch {
    return false;
  }
}

/** Dialog native (fallback bila halaman aplikasi belum siap menerima event). */
function showUpdateAvailableDialog(info) {
  const notes = summarizeReleaseNotes(info.releaseNotes);
  dialog
    .showMessageBox({
      type: 'info',
      title: `${APP_TITLE} — Pembaruan Tersedia`,
      message: `Pembaruan WArsip Tersedia (v${info.currentVersion} → v${info.latestVersion})`,
      detail: notes || 'Installer terbaru sudah dapat diunduh dari halaman rilis.',
      buttons: ['Unduh Pembaruan', 'Nanti saja'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    })
    .then(({ response }) => {
      if (response === 0) openExternalSafe(info.downloadUrl || info.releaseUrl);
    });
}

/**
 * Cek pembaruan ke GitHub Releases API.
 *  - `manual: false` → gagal jaringan / rate-limit ditangani diam-diam (tanpa dialog).
 *  - `manual: true`  → dialog info "sudah versi terbaru" atau peringatan bila gagal.
 */
async function runUpdateCheck({ manual = false } = {}) {
  const cacheFresh = state.updateCache.result && Date.now() - state.updateCache.at < UPDATE_CACHE_TTL_MS;
  if (!manual && cacheFresh) return state.updateCache.result;

  try {
    const result = await checkForUpdate({
      currentVersion: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
    });

    if (result.updateAvailable) {
      const info = {
        currentVersion: result.currentVersion,
        latestVersion: result.latestVersion,
        releaseNotes: result.releaseNotes || '',
        publishedAt: result.publishedAt || null,
        downloadUrl: result.downloadUrl || result.releaseUrl,
        assetName: result.assetName || null,
        releaseUrl: result.releaseUrl,
      };
      const isNewRelease = !state.updateInfo || state.updateInfo.latestVersion !== info.latestVersion;
      state.updateInfo = info;
      const payload = { ok: true, status: 'update-available', info };
      state.updateCache = { at: Date.now(), result: payload };
      if (isNewRelease || manual) {
        const delivered = state.updateListenerReady && sendUpdateAvailable(info);
        if (!delivered && manual) showUpdateAvailableDialog(info);
      }
      return payload;
    }

    state.updateInfo = null;
    const payload = {
      ok: true,
      status: 'up-to-date',
      info: { currentVersion: result.currentVersion, latestVersion: result.latestVersion },
    };
    state.updateCache = { at: Date.now(), result: payload };
    if (manual) showUpToDateDialog(result.currentVersion);
    return payload;
  } catch (error) {
    const payload = { ok: false, status: 'error', error: error?.message || 'Gagal memeriksa pembaruan.' };
    state.updateCache = { at: Date.now(), result: payload };
    if (manual) showUpdateCheckErrorDialog(payload.error);
    return payload;
  }
}

/** Cek otomatis: sekali 5 detik setelah aplikasi siap, lalu berulang tiap 6 jam. */
function scheduleUpdateChecks() {
  stopUpdateChecks();
  state.updateCheckDelay = setTimeout(() => {
    state.updateCheckDelay = null;
    runUpdateCheck().catch(() => {});
  }, UPDATE_CHECK_DELAY_MS);
  state.updateCheckTimer = setInterval(() => {
    runUpdateCheck().catch(() => {});
  }, UPDATE_CHECK_INTERVAL_MS);
}

function stopUpdateChecks() {
  if (state.updateCheckDelay) clearTimeout(state.updateCheckDelay);
  if (state.updateCheckTimer) clearInterval(state.updateCheckTimer);
  state.updateCheckDelay = null;
  state.updateCheckTimer = null;
}

/* ------------------------------------------------------------------ */
/* Jendela                                                             */
/* ------------------------------------------------------------------ */

function closeSplash() {
  if (state.splashWindow && !state.splashWindow.isDestroyed()) {
    state.splashWindow.close();
  }
  state.splashWindow = null;
}

function createSplashWindow() {
  const win = new BrowserWindow({
    width: 420,
    height: 300,
    frame: false,
    resizable: false,
    movable: true,
    center: true,
    show: false,
    backgroundColor: themeBackground(),
    icon: getIconPath(),
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadFile(path.join(DESKTOP_DIR, 'splash.html'));
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    if (state.splashWindow === win) state.splashWindow = null;
  });
  state.splashWindow = win;
  return win;
}

function createMainWindow() {
  if (state.mainWindow && !state.mainWindow.isDestroyed()) return state.mainWindow;

  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    center: true,
    show: false,
    title: APP_TITLE,
    backgroundColor: themeBackground(),
    icon: getIconPath(),
    webPreferences: {
      preload: getPreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      webSecurity: true,
    },
  });

  // Judul jendela selalu "WArsip" (tidak ditimpa <title> halaman).
  win.on('page-title-updated', (event) => {
    event.preventDefault();
    win.setTitle(APP_TITLE);
  });

  win.once('ready-to-show', () => {
    win.show();
    closeSplash();
  });

  // Tautan target="_blank" / window.open → browser default sistem.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isInternalFileUrl(url)) return { action: 'allow' };
    openExternalSafe(url);
    return { action: 'deny' };
  });

  // Navigasi keluar origin aplikasi → buka di browser default.
  win.webContents.on('will-navigate', (event, url) => {
    if (isInternalFileUrl(url)) return;
    let allowed = false;
    try {
      const target = new URL(url);
      if (state.appOrigin && target.origin === new URL(state.appOrigin).origin) allowed = true;
    } catch {
      allowed = false;
    }
    if (allowed) return;
    event.preventDefault();
    openExternalSafe(url);
  });

  // Setiap navigasi baru, halaman belum tentu memasang listener pembaruan lagi.
  win.webContents.on('did-start-loading', () => {
    state.updateListenerReady = false;
  });

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return; // -3 = ERR_ABORTED (navigasi dibatalkan)
    if (state.loadingErrorPage) return;
    state.loadingErrorPage = true;
    win
      .loadFile(path.join(DESKTOP_DIR, 'error.html'), {
        query: {
          url: validatedURL || '',
          code: String(errorCode),
          description: errorDescription || '',
          mode: state.config?.mode || 'local',
        },
      })
      .catch(() => {})
      .finally(() => {
        state.loadingErrorPage = false;
      });
  });

  win.on('closed', () => {
    if (state.mainWindow === win) state.mainWindow = null;
  });

  state.mainWindow = win;
  return win;
}

function openSetupWindow({ firstRun = false, mode = '', notice = '' } = {}) {
  if (state.setupWindow && !state.setupWindow.isDestroyed()) {
    state.setupWindow.focus();
    return state.setupWindow;
  }
  const win = new BrowserWindow({
    width: 760,
    height: 820,
    minWidth: 620,
    minHeight: 600,
    center: true,
    show: false,
    resizable: true,
    title: `${APP_TITLE} — Koneksi`,
    backgroundColor: themeBackground(),
    icon: getIconPath(),
    webPreferences: {
      preload: getPreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setMenuBarVisibility(false);
  win.on('page-title-updated', (event) => {
    event.preventDefault();
    win.setTitle(`${APP_TITLE} — Koneksi`);
  });
  win.loadFile(path.join(DESKTOP_DIR, 'setup.html'), {
    query: {
      firstRun: firstRun ? '1' : '0',
      mode: mode || state.config?.mode || 'local',
      notice: notice || '',
    },
  });
  win.once('ready-to-show', () => {
    win.show();
    closeSplash();
  });
  win.on('closed', () => {
    if (state.setupWindow === win) state.setupWindow = null;
  });
  state.setupWindow = win;
  return win;
}

function closeSetupWindow() {
  if (state.setupWindow && !state.setupWindow.isDestroyed()) state.setupWindow.close();
}

async function loadApp(url) {
  const win = createMainWindow();
  state.appOrigin = new URL(url).origin;
  try {
    await win.loadURL(url);
  } catch {
    /* kegagalan muat ditangani oleh event did-fail-load */
  }
}

/* ------------------------------------------------------------------ */
/* Mode Lokal — stack backend + server statis/proxy                    */
/* ------------------------------------------------------------------ */

function buildBackendEnv(config, { backendPort, appOrigin }) {
  const paths = localPaths();
  return {
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: String(backendPort),
    CLIENT_ORIGIN: appOrigin,
    TRUST_PROXY: 'false',
    COOKIE_SECURE: 'false',
    JWT_SECRET: config.jwtSecret,
    JWT_EXPIRES_IN: '7d',
    ADMIN_USERNAME: config.local.adminUsername || 'admin',
    ADMIN_PASSWORD: config.local.adminPassword || '',
    DB_HOST: config.local.dbHost,
    DB_PORT: String(config.local.dbPort),
    DB_USER: config.local.dbUser,
    DB_PASSWORD: config.local.dbPassword || '',
    DB_NAME: config.local.dbName,
    DB_CONNECTION_LIMIT: '10',
    STORAGE_ROOT: paths.storage,
    WHATSAPP_AUTH_DIR: paths.whatsappAuth,
    PYTHON_SERVICE_URL: 'http://127.0.0.1:4444',
    API_BASE_PATH: '/api',
    LOG_LEVEL: 'info',
    WHATSAPP_LOG_LEVEL: 'info',
  };
}

/** Siapkan Mode Lokal: database → backend → server statis/proxy. */
async function prepareLocalStack(config) {
  if (state.localServer && state.appOrigin) {
    return state.appOrigin;
  }

  const paths = localPaths();
  for (const dir of [paths.storage, paths.whatsappAuth, paths.logs]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  // Pastikan JWT secret tersedia SEBELUM backend dijalankan (wajib >= 32 karakter).
  ensureJwtSecret(config);

  // 1) Database: buat bila belum ada + jalankan schema.sql (idempoten).
  const dbResult = await initLocalDatabase({
    backendDir: getBackendDir(),
    schemaFile: getSchemaFile(),
    db: config.local,
  });
  if (!dbResult.ok) {
    throw new Error(dbResult.error || 'Gagal menyiapkan database MySQL.');
  }

  // 2) Port backend: pakai 3333 bila bebas / sudah ada backend WArsip.
  let backendPort = config.backendPort || DEFAULT_BACKEND_PORT;
  const backendHealthy = await checkBackendHealth(backendPort);
  if (!backendHealthy && !(await isPortFree(backendPort))) {
    backendPort = await findFreePort(backendPort + 1);
  }

  // 3) Port server lokal (stabil antar sesi agar cookie login tetap tersimpan).
  let appPort = config.appPort || DEFAULT_APP_PORT;
  if (!(await isPortFree(appPort))) {
    appPort = await findFreePort(appPort + 1);
  }

  // 4) Server statis + proxy (frontend & /api & /socket.io satu origin).
  const localServer = await startLocalServer({
    staticDir: getStaticDir(),
    backendPort,
    port: appPort,
  });
  state.localServer = localServer.server;
  state.backendPort = backendPort;
  state.appOrigin = localServer.origin;

  // 5) Backend lokal (jalankan bila belum ada yang aktif di port tersebut).
  if (!backendHealthy) {
    const child = spawnLocalBackend({
      backendDir: getBackendDir(),
      backendEntry: path.join(getBackendDir(), 'src', 'server.js'),
      env: buildBackendEnv(config, { backendPort, appOrigin: localServer.origin }),
      logFile: path.join(paths.logs, 'backend.log'),
    });
    state.backendProcess = child;
    try {
      await waitForBackend(backendPort, { child });
    } catch (error) {
      teardownLocalStack();
      throw new Error(`${error.message} Log: ${path.join(paths.logs, 'backend.log')}`);
    }
  }

  // 6) Simpan pilihan port & JWT secret agar sesi berikutnya konsisten.
  config.appPort = localServer.port;
  config.backendPort = backendPort;
  ensureJwtSecret(config);
  await saveConfig(config);

  return localServer.origin;
}

/* ------------------------------------------------------------------ */
/* Alur koneksi                                                        */
/* ------------------------------------------------------------------ */

async function bootstrap() {
  state.config = await loadConfig();
  const config = state.config;

  if (!config.mode) {
    openSetupWindow({ firstRun: true });
    return;
  }

  if (config.mode === 'remote') {
    const probe = await probeRemoteServer(config.remoteUrl);
    if (!probe.ok) {
      openSetupWindow({ mode: 'remote', notice: probe.message });
      return;
    }
    await loadApp(config.remoteUrl);
    return;
  }

  try {
    const origin = await prepareLocalStack(config);
    await loadApp(origin);
  } catch (error) {
    openSetupWindow({ mode: 'local', notice: error.message || 'Gagal menjalankan backend lokal.' });
  }
}

/** Hentikan stack lokal (backend yang dijalankan aplikasi + server statis/proxy). */
function teardownLocalStack() {
  stopLocalBackend(state.backendProcess);
  state.backendProcess = null;
  if (state.localServer) {
    try {
      state.localServer.close();
    } catch {
      /* sudah tertutup */
    }
    state.localServer = null;
  }
  state.appOrigin = null;
  state.backendPort = 0;
}

async function retryConnection() {
  if (state.config?.mode === 'local') {
    teardownLocalStack();
  }
  await bootstrap();
}

/* ------------------------------------------------------------------ */
/* Menu aplikasi                                                       */
/* ------------------------------------------------------------------ */

function showAboutDialog() {
  const config = state.config || {};
  const modeLabel =
    config.mode === 'remote' ? 'Server Remote' : config.mode === 'local' ? 'Lokal (MySQL)' : 'Belum diatur';
  const detail = [
    `Versi ${app.getVersion()}`,
    `Mode koneksi: ${modeLabel}`,
    config.mode === 'remote' && config.remoteUrl ? `Server: ${config.remoteUrl}` : '',
    config.mode === 'local' && state.appOrigin ? `Lokal: ${state.appOrigin}` : '',
    `Electron ${process.versions.electron} · Chromium ${process.versions.chrome} · Node ${process.versions.node}`,
  ]
    .filter(Boolean)
    .join('\n');

  dialog.showMessageBox({
    type: 'info',
    title: `Tentang ${APP_TITLE}`,
    message: `${APP_TITLE} — Arsip Digital Terintegrasi WhatsApp`,
    detail,
    buttons: ['Tutup'],
    noLink: true,
  });
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const currentMode = state.config?.mode || null;

  const template = [
    ...(isMac
      ? [
          {
            label: APP_TITLE,
            submenu: [
              { role: 'about', label: `Tentang ${APP_TITLE}` },
              { type: 'separator' },
              { role: 'hide', label: `Sembunyikan ${APP_TITLE}` },
              { role: 'hideOthers', label: 'Sembunyikan Lainnya' },
              { role: 'unhide', label: 'Tampilkan Semua' },
              { type: 'separator' },
              { role: 'quit', label: `Keluar dari ${APP_TITLE}` },
            ],
          },
        ]
      : []),
    {
      label: 'File',
      submenu: [
        { label: 'Ganti Mode Koneksi…', accelerator: 'CmdOrCtrl+Shift+M', click: () => openSetupWindow() },
        { type: 'separator' },
        isMac ? { role: 'close', label: 'Tutup Jendela' } : { role: 'quit', label: 'Keluar' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo', label: 'Urungkan' },
        { role: 'redo', label: 'Ulangi' },
        { type: 'separator' },
        { role: 'cut', label: 'Potong' },
        { role: 'copy', label: 'Salin' },
        { role: 'paste', label: 'Tempel' },
        { role: 'selectAll', label: 'Pilih Semua' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload', label: 'Muat Ulang' },
        { role: 'forceReload', label: 'Muat Ulang Paksa' },
        { type: 'separator' },
        { role: 'resetZoom', label: 'Ukuran Normal' },
        { role: 'zoomIn', label: 'Perbesar' },
        { role: 'zoomOut', label: 'Perkecil' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Layar Penuh' },
        ...(app.isPackaged ? [] : [{ type: 'separator' }, { role: 'toggleDevTools', label: 'Developer Tools' }]),
      ],
    },
    {
      label: 'Connection',
      submenu: [
        {
          label: 'Mode Lokal (MySQL)',
          type: 'radio',
          checked: currentMode === 'local',
          click: () => openSetupWindow({ mode: 'local' }),
        },
        {
          label: 'Mode Server Remote',
          type: 'radio',
          checked: currentMode === 'remote',
          click: () => openSetupWindow({ mode: 'remote' }),
        },
        { type: 'separator' },
        { label: 'Ganti Mode Koneksi…', click: () => openSetupWindow() },
        { label: 'Muat Ulang Aplikasi', accelerator: 'CmdOrCtrl+Shift+R', click: () => retryConnection() },
      ],
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'Periksa Pembaruan…',
          click: () => {
            runUpdateCheck({ manual: true }).catch(() => {});
          },
        },
        { type: 'separator' },
        { label: `Tentang ${APP_TITLE}`, click: showAboutDialog },
        { label: 'Buka Halaman Rilis', click: () => openExternalSafe(RELEASES_PAGE_URL) },
        ...(isMac ? [] : [{ type: 'separator' }, { role: 'quit', label: 'Keluar' }]),
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ------------------------------------------------------------------ */
/* IPC                                                                 */
/* ------------------------------------------------------------------ */

function registerIpc() {
  ipcMain.handle('desktop:get-state', async () => {
    const config = state.config || (await loadConfig());
    return {
      appVersion: app.getVersion(),
      platform: process.platform,
      mode: config.mode,
      remoteUrl: config.remoteUrl,
      local: {
        dbHost: config.local.dbHost,
        dbPort: config.local.dbPort,
        dbUser: config.local.dbUser,
        dbName: config.local.dbName,
        adminUsername: config.local.adminUsername,
        hasDbPassword: Boolean(config.local.dbPassword),
        hasAdminPassword: Boolean(config.local.adminPassword),
      },
      hasMainWindow: Boolean(state.mainWindow && !state.mainWindow.isDestroyed()),
      currentOrigin: state.appOrigin || '',
    };
  });

  ipcMain.handle('desktop:test-local', async (_event, payload) => {
    try {
      const { local } = sanitizeLocalInput(payload || {});
      const result = await initLocalDatabase({
        backendDir: getBackendDir(),
        schemaFile: getSchemaFile(),
        db: local,
      });
      if (!result.ok) return { ok: false, error: result.error };
      return {
        ok: true,
        message: `MySQL terhubung. Database "${result.database}" siap (${result.tables} tabel).`,
      };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle('desktop:save-local', async (_event, payload) => {
    try {
      const { local } = sanitizeLocalInput(payload || {});
      const dbResult = await initLocalDatabase({
        backendDir: getBackendDir(),
        schemaFile: getSchemaFile(),
        db: local,
      });
      if (!dbResult.ok) return { ok: false, error: dbResult.error || 'Gagal menyiapkan database.' };

      const next = { ...(state.config || (await loadConfig())), local, mode: 'local' };
      ensureJwtSecret(next);
      state.config = next;
      await saveConfig(next);

      const origin = await prepareLocalStack(next);
      await loadApp(origin);
      buildMenu();
      closeSetupWindow();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message || 'Gagal menghubungkan mode lokal.' };
    }
  });

  ipcMain.handle('desktop:test-remote', async (_event, url) => {
    const result = await probeRemoteServer(url);
    if (!result.ok) return { ok: false, error: result.message };
    return {
      ok: true,
      message: result.version
        ? `Terhubung ke server WArsip (versi ${result.version}).`
        : 'Terhubung ke server WArsip.',
    };
  });

  ipcMain.handle('desktop:save-remote', async (_event, url) => {
    try {
      const normalized = normalizeServerUrl(url);
      const probe = await probeRemoteServer(normalized);
      if (!probe.ok) return { ok: false, error: probe.message };

      const next = { ...(state.config || (await loadConfig())), mode: 'remote', remoteUrl: normalized };
      state.config = next;
      await saveConfig(next);
      teardownLocalStack();

      await loadApp(normalized);
      buildMenu();
      closeSetupWindow();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message || 'Gagal menghubungkan ke server.' };
    }
  });

  ipcMain.handle('desktop:close-setup', () => {
    closeSetupWindow();
    if (!state.mainWindow || state.mainWindow.isDestroyed()) {
      app.quit();
    }
    return true;
  });

  ipcMain.handle('desktop:reload-app', async () => {
    await retryConnection();
    return true;
  });

  ipcMain.handle('desktop:open-external', (_event, url) => {
    openExternalSafe(url);
    return true;
  });

  ipcMain.handle('desktop:switch-mode', () => {
    openSetupWindow();
    return true;
  });

  // Pemeriksa pembaruan: pemicu manual dari UI (tanpa dialog native) & buka tautan unduhan.
  ipcMain.on('updater:ready', () => {
    state.updateListenerReady = true;
  });

  ipcMain.handle('updater:check', async (_event, options) => runUpdateCheck({ manual: Boolean(options?.manual) }));

  ipcMain.handle('updater:open-external', (_event, url) => {
    openExternalSafe(url);
    return true;
  });
}

/* ------------------------------------------------------------------ */
/* Lifecycle                                                           */
/* ------------------------------------------------------------------ */

app.setName(APP_TITLE);

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const target =
      (state.mainWindow && !state.mainWindow.isDestroyed() && state.mainWindow) ||
      (state.setupWindow && !state.setupWindow.isDestroyed() && state.setupWindow);
    if (target) {
      if (target.isMinimized()) target.restore();
      target.focus();
    }
  });

  app.whenReady().then(async () => {
    app.setAboutPanelOptions({
      applicationName: APP_TITLE,
      applicationVersion: app.getVersion(),
      copyright: 'WArsip — Arsip Digital Terintegrasi WhatsApp',
    });

    state.config = await loadConfig();
    registerIpc();
    buildMenu();
    createSplashWindow();
    await bootstrap();

    // Pemeriksa pembaruan: mulai setelah aplikasi selesai dimuat (tidak memperlambat startup).
    scheduleUpdateChecks();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        bootstrap().catch(() => {});
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    stopUpdateChecks();
    teardownLocalStack();
  });

  // Pastikan backend lokal ikut berhenti saat proses utama menerima sinyal terminasi.
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      teardownLocalStack();
      app.quit();
    });
  }
}




