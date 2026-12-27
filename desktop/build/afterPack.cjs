/**
 * WArsip Desktop — electron-builder `afterPack` hook.
 *
 * macOS: buang extended attributes (com.apple.FinderInfo / fileprovider /
 * quarantine / provenance) dari bundle hasil ekstraksi Electron SEBELUM ad-hoc
 * signing (`identity: "-"`). Tanpa langkah ini `codesign` bisa gagal dengan:
 *
 *   "...: resource fork, Finder information, or similar detritus not allowed"
 *   "file with invalid attached data: Disallowed xattr com.apple.FinderInfo ..."
 *
 * xattr seperti itu bisa muncul pada folder yang disinkronkan (iCloud/File
 * Provider) atau hasil ekstraksi zip, dan tidak terhapus oleh `xattr -c` bila
 * hanya file yang dibersihkan — bundle `.app`-nya juga harus kena.
 *
 * Hook ini dipanggil sebelum `doSignAfterPack`, jadi berlaku untuk CI maupun
 * build lokal. Ekstensi .cjs dipakai karena `desktop/package.json` bertipe
 * "module" (ESM).
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/**
 * `true` bila path berada di dalam folder yang dikelola iCloud Drive
 * (`~/Documents` / `~/Desktop` saat "Desktop & Documents Folders" aktif).
 *
 * Di folder seperti itu file membawa metadata File Provider yang tidak bisa
 * dihapus dengan `xattr -cr`, sehingga `codesign` selalu gagal dengan:
 *
 *   "...: resource fork, Finder information, or similar detritus not allowed"
 *
 * Build CI (runner GitHub) tidak terkena masalah ini.
 */
function isInsideICloudManagedFolder(target) {
  const home = os.homedir();
  const cloudDocs = path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
  let resolvedTarget;
  try {
    resolvedTarget = fs.realpathSync(target);
  } catch {
    return false;
  }
  for (const name of ['Documents', 'Desktop']) {
    let resolvedSynced;
    try {
      // Di macOS folder iCloud berupa symlink ke folder aslinya (mis. ~/Documents).
      resolvedSynced = fs.realpathSync(path.join(cloudDocs, name));
    } catch {
      continue;
    }
    if (resolvedTarget === resolvedSynced || resolvedTarget.startsWith(resolvedSynced + path.sep)) {
      return true;
    }
  }
  return false;
}

/** Cari semua bundle `.app` (termasuk yang bersarang) di dalam satu folder. */
function findAppBundles(dir, acc = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const full = path.join(dir, entry.name);
    if (entry.name.endsWith('.app')) acc.push(full);
    findAppBundles(full, acc);
  }
  return acc;
}

module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') {
    return;
  }

  const appName = context.packager.appInfo.productFilename || 'WArsip';
  const appPath = path.join(context.appOutDir, `${appName}.app`);

  // Gagal cepat dengan pesan jelas: signing di folder iCloud pasti gagal dan
  // pesan error `codesign` aslinya membingungkan.
  if (isInsideICloudManagedFolder(appPath)) {
    throw new Error(
      [
        'Folder output build berada di dalam folder yang dikelola iCloud Drive:',
        `  ${appPath}`,
        'macOS menempelkan metadata File Provider yang tidak bisa dihapus, sehingga',
        '`codesign` gagal dengan "resource fork, Finder information, or similar detritus',
        'not allowed". Solusi:',
        '  1) jalankan `npm --prefix desktop run dist:mac:local` (build di folder',
        '     sementara di luar iCloud, lalu .dmg disalin ke release/), atau',
        '  2) pindahkan repo ke folder yang tidak disinkronkan iCloud Drive.',
      ].join('\n')
    );
  }

  const targets = [appPath, ...findAppBundles(path.join(appPath, 'Contents', 'Frameworks'))];

  for (const target of targets) {
    execFileSync('xattr', ['-cr', target], { stdio: 'inherit' });
  }
  console.log(`  • afterPack: xattr -cr pada ${targets.length} bundle (sebelum signing)`);
};
