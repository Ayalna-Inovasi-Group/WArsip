import { Suspense, useCallback, useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { cn } from '../../lib/cn';
import { prefetchRoute } from '../../lib/routePrefetch';
import { WhatsAppOnboardingModal } from '../account/WhatsAppOnboardingModal';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';

/** Fallback ringan saat chunk halaman lazy sedang dimuat (tanpa menggeser layout). */
function PageFallback() {
  return (
    <div className="space-y-4 py-2" aria-hidden="true">
      <div className="h-4 w-28 animate-pulse-soft rounded-full bg-surface-muted" />
      <div className="h-7 w-64 animate-pulse-soft rounded-field bg-surface-muted" />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, index) => (
          <div key={index} className="h-20 animate-pulse-soft rounded-card border border-line bg-surface" />
        ))}
      </div>
      <div className="h-64 animate-pulse-soft rounded-card border border-line bg-surface" />
    </div>
  );
}

export function AppShell() {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem('warsip-sidebar') === 'collapsed';
    } catch {
      return false;
    }
  });
  const [mobileOpen, setMobileOpen] = useState(false);
  const location = useLocation();

  // Callback stabil → komponen Sidebar (memo) tidak ikut render ulang saat pindah menu.
  const toggleCollapse = useCallback(() => setCollapsed((value) => !value), []);
  const closeMobile = useCallback(() => setMobileOpen(false), []);
  const openMobile = useCallback(() => setMobileOpen(true), []);

  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    try {
      localStorage.setItem('warsip-sidebar', collapsed ? 'collapsed' : 'expanded');
    } catch {
      /* abaikan */
    }
  }, [collapsed]);

  // Panaskan chunk halaman lain saat browser idle → perpindahan menu tidak
  // perlu menunggu unduhan JS lagi (halaman Dashboard sudah dimuat saat start).
  useEffect(() => {
    const paths = ['/arsip', '/dokumen', '/media', '/pengaturan', '/whatsapp', '/unggah', '/account'];
    const warm = () => paths.forEach((path) => prefetchRoute(path));
    if (typeof window === 'undefined') return undefined;
    if (typeof window.requestIdleCallback === 'function') {
      const handle = window.requestIdleCallback(warm, { timeout: 2500 });
      return () => window.cancelIdleCallback?.(handle);
    }
    const timer = setTimeout(warm, 1200);
    return () => clearTimeout(timer);
  }, []);

  return (
    <div className="min-h-screen bg-bg text-ink">
      <Sidebar
        collapsed={collapsed}
        onToggleCollapse={toggleCollapse}
        mobileOpen={mobileOpen}
        onCloseMobile={closeMobile}
      />
      <div className={cn('transition-[padding] duration-200', collapsed ? 'lg:pl-[78px]' : 'lg:pl-[262px]')}>
        <Topbar onOpenMobile={openMobile} />
        <main className="mx-auto w-full max-w-[1440px] px-4 pb-16 pt-6 sm:px-6 lg:px-8">
          <Suspense fallback={<PageFallback />}>
            <Outlet />
          </Suspense>
        </main>
      </div>
      {/* Arahan opsional: hanya tampil bila akun belum punya nomor WhatsApp */}
      <WhatsAppOnboardingModal />
    </div>
  );
}
