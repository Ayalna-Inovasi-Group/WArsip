#!/usr/bin/env node
/**
 * WArsip Desktop — build DMG macOS dari folder yang tidak dikelola iCloud Drive.
 *
 * Kenapa script ini ada?
 * `codesign` menolak file yang berada di folder yang dikelola iCloud Drive
 * (`~/Documents` / `~/Desktop` saat "Desktop & Documents Folders" aktif) dengan:
 *
 *   "...: resource fork, Finder information, or similar detritus not allowed"
 *
 * electron-builder memaket + menandatangani `WArsip.app` di dalam
 * `directories.output` (`../release`), jadi repo yang tersimpan di `~/Documents`
 * tidak bisa menghasilkan DMG walaupun konfigurasi signing sudah benar.
 *
 * Script ini menjalankan electron-builder di folder sementara (di luar iCloud),
 * lalu menyalin `.dmg` + `.dmg.blockmap` hasilnya ke `release/`.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(desktopDir, '..');
const releaseDir = path.join(repoRoot, 'release');
const cliPath = path.join(desktopDir, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js');

// Folder sementara di /var/folders (macOS) atau /tmp — di luar jangkauan iCloud.
const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'warsip-release-'));

const args = [
  cliPath,
  '--mac',
  'dmg',
  '--x64',
  '--arm64',
  '--publish',
  'never',
  `-c.directories.output=${tmpOut}`,
  ...process.argv.slice(2),
];

console.log(`› electron-builder (output sementara): ${tmpOut}`);

try {
  execFileSync(process.execPath, args, {
    cwd: desktopDir,
    stdio: 'inherit',
    env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' },
  });

  fs.mkdirSync(releaseDir, { recursive: true });
  const copied = [];
  for (const name of fs.readdirSync(tmpOut)) {
    if (!/\.dmg(\.blockmap)?$/.test(name)) continue;
    fs.copyFileSync(path.join(tmpOut, name), path.join(releaseDir, name));
    copied.push(name);
  }

  if (copied.length === 0) {
    throw new Error('Tidak ada .dmg yang dihasilkan oleh electron-builder.');
  }

  console.log('✓ Installer disalin ke release/:');
  for (const name of copied) {
    console.log(`  • ${name}`);
  }
} finally {
  // Bersihkan folder sementara walau build gagal (kecuali user minta simpan).
  if (process.env.WARSIP_KEEP_TMP !== '1') {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
}
