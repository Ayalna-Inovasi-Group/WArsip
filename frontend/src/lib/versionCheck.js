/**
 * Utilitas pembanding versi untuk notifikasi pembaruan aplikasi desktop.
 * Dipakai bersama `UpdateNotification` (renderer) — tanpa dependensi tambahan.
 */

/** `v1.1.5` → `1.1.5` (spasi & awalan `v`/`V` dibuang). */
export function normalizeVersion(value) {
  return String(value ?? '')
    .trim()
    .replace(/^v/i, '');
}

/** Pecah versi menjadi angka + label prerelease. `null` bila tidak valid. */
export function parseSemver(value) {
  const match = normalizeVersion(value).match(
    /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/,
  );
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] || '',
  };
}

/** -1 bila a < b, 0 bila sama, 1 bila a > b. Prerelease lebih rendah dari rilis stabil. */
export function compareSemver(a, b) {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) return 0;

  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return left[key] > right[key] ? 1 : -1;
  }
  if (left.prerelease === right.prerelease) return 0;
  if (!left.prerelease) return 1;
  if (!right.prerelease) return -1;
  return left.prerelease > right.prerelease ? 1 : -1;
}

/** `true` bila `latest` lebih baru daripada `current`. */
export function isNewerVersion(latest, current) {
  if (!parseSemver(latest) || !parseSemver(current)) return false;
  return compareSemver(latest, current) > 0;
}

/**
 * Status "Nanti saja" untuk notifikasi pembaruan — disimpan di `sessionStorage`
 * berisi **versi** yang di-dismiss, sehingga selama sesi aplikasi yang sama
 * modal tidak muncul berulang untuk versi tersebut (rilis lebih baru tetap
 * diberitahukan).
 */
export const UPDATE_DISMISS_KEY = 'warsip_update_dismissed_v1';

export function readDismissedVersion() {
  try {
    return sessionStorage.getItem(UPDATE_DISMISS_KEY) || '';
  } catch {
    return '';
  }
}

export function dismissUpdateVersion(version) {
  try {
    sessionStorage.setItem(UPDATE_DISMISS_KEY, normalizeVersion(version));
  } catch {
    /* penyimpanan tidak tersedia — abaikan */
  }
}

/**
 * Ringkas catatan rilis (markdown) agar muat di modal: heading & penanda
 * markdown sederhana dibuang, baris kosong berlebih dirapatkan.
 */
export function summarizeReleaseNotes(body, maxLength = 700) {
  const text = String(body ?? '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/[*_`>]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength - 1).trimEnd()}…`;
}
