import { useCallback, useEffect, useState } from 'react';
import { ArrowRight, Download, Sparkles } from 'lucide-react';
import {
  dismissUpdateVersion,
  isNewerVersion,
  normalizeVersion,
  readDismissedVersion,
  summarizeReleaseNotes,
} from '../../lib/versionCheck';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';

/**
 * Notifikasi pembaruan aplikasi desktop (macOS & Windows).
 *
 * Hanya aktif di dalam Electron: memakai jembatan `window.warsipDesktop`
 * (preload) untuk menerima info rilis dari main process dan membuka tautan
 * unduhan di browser default. Di build web (tanpa preload) komponen ini
 * langsung mengembalikan `null` sehingga tidak memengaruhi produksi web.
 *
 * "Nanti saja" menyimpan **versi** yang di-dismiss di `sessionStorage`, jadi
 * tidak mengganggu berulang selama sesi aplikasi yang sama.
 */
export function UpdateNotification() {
  const desktop = typeof window !== 'undefined' ? window.warsipDesktop : null;
  const [info, setInfo] = useState(null);
  const [dismissed, setDismissed] = useState(false);

  const handleUpdateInfo = useCallback((payload) => {
    if (!payload?.latestVersion) return;
    const latest = normalizeVersion(payload.latestVersion);
    if (readDismissedVersion() === latest) return;
    // Pastikan hanya versi yang benar-benar lebih baru yang diberitahukan.
    if (!isNewerVersion(latest, payload.currentVersion)) return;
    setInfo({
      currentVersion: normalizeVersion(payload.currentVersion),
      latestVersion: latest,
      releaseNotes: payload.releaseNotes || '',
      downloadUrl: payload.downloadUrl || payload.releaseUrl || '',
      releaseUrl: payload.releaseUrl || '',
    });
    setDismissed(false);
  }, []);

  useEffect(() => {
    if (!desktop?.onUpdateAvailable) return undefined;
    const unsubscribe = desktop.onUpdateAvailable(handleUpdateInfo);

    // Sinkronkan dengan hasil cek terakhir di main process: event bisa saja
    // terkirim sebelum listener renderer terpasang.
    Promise.resolve(desktop.checkForUpdates?.())
      .then((result) => {
        if (result?.ok && result.status === 'update-available' && result.info) handleUpdateInfo(result.info);
      })
      .catch(() => {
        /* offline / rate-limit → abaikan (notifikasi bersifat opsional) */
      });

    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [desktop, handleUpdateInfo]);

  if (!desktop?.onUpdateAvailable || !info || dismissed) return null;

  const isMac = desktop.platform === 'darwin';
  const notes = summarizeReleaseNotes(info.releaseNotes, 700);
  const downloadUrl = info.downloadUrl || info.releaseUrl;

  const dismiss = () => {
    dismissUpdateVersion(info.latestVersion);
    setDismissed(true);
  };

  const openDownload = () => {
    if (!downloadUrl) return;
    if (desktop.openExternalUrl) {
      desktop.openExternalUrl(downloadUrl);
    } else {
      window.open(downloadUrl, '_blank', 'noopener,noreferrer');
    }
    dismiss();
  };

  return (
    <Modal
      open
      onClose={dismiss}
      size="sm"
      title="Pembaruan WArsip Tersedia"
      description={`Versi ${info.latestVersion} sudah tersedia untuk diunduh.`}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={dismiss}>
            Nanti saja
          </Button>
          <Button variant="primary" size="sm" icon={Download} onClick={openDownload} disabled={!downloadUrl}>
            Unduh Pembaruan
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-field border border-line bg-surface-muted px-2.5 py-1 text-xs font-medium text-muted">
            v{info.currentVersion}
          </span>
          <ArrowRight size={15} className="text-faint" aria-hidden="true" />
          <span className="inline-flex items-center gap-1.5 rounded-field border border-line bg-accent-soft px-2.5 py-1 text-xs font-semibold text-accent">
            <Sparkles size={13} aria-hidden="true" />
            v{info.latestVersion}
          </span>
        </div>

        <p className="text-sm leading-relaxed text-muted">
          Versi terbaru WArsip sudah dapat diunduh. Unduhan akan dibuka di browser default Anda, lalu
          pasang installer {isMac ? 'macOS (.dmg)' : 'Windows (.exe)'} untuk memperbarui aplikasi.
        </p>

        {notes ? (
          <div className="max-h-40 overflow-y-auto rounded-card border border-line bg-surface-muted px-3 py-2.5">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-faint">Catatan rilis</p>
            <p className="mt-1.5 whitespace-pre-line break-words text-xs leading-relaxed text-ink-soft">
              {notes}
            </p>
          </div>
        ) : null}

        {isMac ? (
          <p className="text-[11px] leading-relaxed text-faint">
            Pengguna macOS: jika muncul peringatan keamanan saat membuka aplikasi baru, jalankan{' '}
            <code className="rounded bg-surface-muted px-1 py-0.5 text-[11px] text-ink-soft">
              xattr -cr /Applications/WArsip.app
            </code>
            .
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
