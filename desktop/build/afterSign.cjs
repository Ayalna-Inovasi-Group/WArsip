/**
 * WArsip Desktop — electron-builder `afterSign` hook.
 *
 * macOS: setelah electron-builder selesai melakukan ad-hoc signing
 * (`mac.identity: "-"`), bundle ditandatangani ulang secara REKURSIF dengan
 * `codesign --force --deep --sign -`, lalu diverifikasi:
 *
 *   codesign --verify --deep --strict --verbose=2 /path/to/WArsip.app
 *
 * Tujuan:
 *  - Setiap framework/helper (Electron Framework, Helper (GPU|Renderer|Plugin)
 *    .app, *.dylib) memiliki signature ad-hoc yang konsisten dengan bundle
 *    utama. Bila ada nested code yang signature-nya tidak cocok, macOS
 *    menganggap bundle tidak valid ("rusak" / "Apple could not verify …").
 *  - xattr (quarantine / FinderInfo / provenance) dibersihkan lebih dulu
 *    karena `codesign` menolak file yang membawa xattr terlarang:
 *    "resource fork, Finder information, or similar detritus not allowed".
 *
 * Hook ini dipanggil SEBELUM target dmg dibuat (`emitAfterSign` → masih di
 * dalam `packMacTargets`), jadi `.app` yang ada di dalam `.dmg` sudah membawa
 * signature final. Ekstensi .cjs dipakai karena `desktop/package.json`
 * bertipe "module" (ESM).
 *
 * Catatan: build ini tetap TIDAK notarized (tanpa Apple Developer ID), jadi
 * pengguna macOS tetap perlu `xattr -cr /Applications/WArsip.app` atau
 * System Settings → Privacy & Security → Open Anyway saat pertama membuka app.
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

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

/** Jalankan perintah macOS dan tampilkan keluarannya di log build. */
function run(command, args) {
  execFileSync(command, args, { stdio: 'inherit' });
}

module.exports = async function afterSign(context) {
  if (context.electronPlatformName !== 'darwin') {
    return;
  }

  const appName = context.packager.appInfo.productFilename || 'WArsip';
  const appPath = path.join(context.appOutDir, `${appName}.app`);
  if (!fs.existsSync(appPath)) {
    console.warn(`  • afterSign: bundle tidak ditemukan, dilewati (${appPath})`);
    return;
  }

  const innerBundles = findAppBundles(path.join(appPath, 'Contents', 'Frameworks'));
  // Helper/child bundle dulu (paling dalam), bundle utama terakhir.
  const targets = [...innerBundles.reverse(), appPath];

  for (const target of targets) {
    run('xattr', ['-cr', target]);
  }

  for (const target of targets) {
    // Ad-hoc signing rekursif: semua nested code ikut ditandatangani ulang.
    run('codesign', ['--force', '--deep', '--sign', '-', target]);
  }

  for (const target of targets) {
    // Gagal keras bila struktur bundle tidak valid (mis. ada nested code
    // yang belum ter-sign), supaya build tidak diam-diam menghasilkan .dmg rusak.
    run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', target]);
  }

  console.log(
    `  • afterSign: ad-hoc deep signing + verifikasi OK pada ${targets.length} bundle (${path.basename(appPath)})`
  );
};
