/**
 * WArsip Desktop — pemeriksa pembaruan (Update Checker).
 *
 * Sumber informasi: GitHub Releases API repo publik `ayalnagroup/WArsip`.
 * Tidak ada URL server produksi, nomor, atau kredensial yang di-hardcode di sini.
 *
 * Modul ini murni (tanpa ketergantungan Electron) agar mudah diuji dengan `node`.
 */

export const RELEASES_API_URL = 'https://api.github.com/repos/ayalnagroup/WArsip/releases/latest';
export const RELEASES_PAGE_URL = 'https://github.com/ayalnagroup/WArsip/releases';

const REQUEST_TIMEOUT_MS = 8000;
const USER_AGENT = 'WArsip-Desktop';

/* ------------------------------------------------------------------ */
/* Semver                                                              */
/* ------------------------------------------------------------------ */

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

/* ------------------------------------------------------------------ */
/* Aset rilis                                                          */
/* ------------------------------------------------------------------ */

/** Ekstensi installer yang dipakai tiap OS (GitHub Actions: .dmg / .exe). */
export function installerExtension(platform) {
  if (platform === 'darwin') return '.dmg';
  if (platform === 'win32') return '.exe';
  return '';
}

function stripQuery(url) {
  return String(url).split(/[?#]/)[0].toLowerCase();
}

/** Pilih aset installer sesuai OS & arsitektur; `null` bila tidak ada. */
export function pickDownloadAsset(assets, platform = process.platform, arch = process.arch) {
  const extension = installerExtension(platform);
  if (!extension || !Array.isArray(assets)) return null;

  const candidates = assets.filter((asset) => {
    const url = asset?.browser_download_url;
    return typeof url === 'string' && stripQuery(url).endsWith(extension);
  });
  if (candidates.length === 0) return null;

  // macOS menyediakan dua arsitektur (arm64 & x64) → utamakan yang cocok.
  const archTag = arch === 'arm64' ? 'arm64' : arch === 'x64' ? 'x64' : '';
  if (archTag) {
    const pattern = new RegExp(`[-_.]${archTag}[-_.]`, 'i');
    const matching = candidates.find((asset) => pattern.test(asset.name || stripQuery(asset.browser_download_url)));
    if (matching) return matching;
  }
  return candidates[0];
}

/* ------------------------------------------------------------------ */
/* Permintaan GitHub Releases API                                      */
/* ------------------------------------------------------------------ */

export async function fetchLatestRelease({
  timeoutMs = REQUEST_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
  userAgent = `${USER_AGENT}/${process.platform}`,
} = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('fetch tidak tersedia di runtime ini.');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(RELEASES_API_URL, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': userAgent,
      },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`GitHub API merespons ${response.status}.`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

/** Ringkas catatan rilis (markdown) agar muat di dialog native. */
export function summarizeReleaseNotes(body, maxLength = 600) {
  const text = String(body ?? '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/[*_`>]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength - 1).trimEnd()}…`;
}

/**
 * Bandingkan versi aplikasi dengan rilis terbaru di GitHub.
 * Melempar error bila jaringan gagal / rate-limit (pemanggil yang memutuskan diam atau tidak).
 */
export async function checkForUpdate({
  currentVersion,
  platform = process.platform,
  arch = process.arch,
  fetchImpl,
  timeoutMs,
} = {}) {
  const release = await fetchLatestRelease({ fetchImpl, timeoutMs });
  const latestVersion = normalizeVersion(release?.tag_name);
  if (!latestVersion) throw new Error('Rilis terbaru tidak memuat tag_name.');

  const current = normalizeVersion(currentVersion);
  const releaseUrl =
    typeof release?.html_url === 'string' && release.html_url ? release.html_url : RELEASES_PAGE_URL;

  if (!isNewerVersion(latestVersion, current)) {
    return { updateAvailable: false, currentVersion: current, latestVersion, releaseUrl };
  }

  const asset = pickDownloadAsset(release?.assets, platform, arch);
  return {
    updateAvailable: true,
    currentVersion: current,
    latestVersion,
    releaseNotes: typeof release?.body === 'string' ? release.body.trim() : '',
    publishedAt: release?.published_at || null,
    // Fallback: halaman rilis bila installer untuk OS ini tidak ditemukan.
    downloadUrl: asset?.browser_download_url || releaseUrl,
    assetName: asset?.name || null,
    releaseUrl,
  };
}

