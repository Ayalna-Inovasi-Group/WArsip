import { useCallback, useEffect, useRef, useState } from 'react';
import { api, apiError } from './api';
import { getCached, getInflight, isCacheFresh, setCached, trackRequest } from './apiCache';

/**
 * Fetch GET dengan loading, error, dan refresh (silent optional).
 * `url` boleh null untuk menunda request.
 *
 * Sejak optimasi performa:
 *  - hasil disimpan di cache memori (`apiCache.js`) → saat menu dibuka lagi,
 *    data tampil **seketika** tanpa request ulang;
 *  - bila cache sudah lebih tua dari `staleTime`, data cache tetap dipakai
 *    sementara pembaruan berjalan di latar belakang (stale-while-revalidate);
 *  - request identik yang berjalan bersamaan dipakai bersama (tidak dobel).
 */
export function useApiQuery(
  url,
  { enabled = true, initialData = null, staleTime = 30_000, cache = true } = {},
) {
  const [data, setData] = useState(() => {
    const cached = cache && url ? getCached(url) : undefined;
    return cached !== undefined ? cached : initialData;
  });
  const [loading, setLoading] = useState(() => {
    if (!enabled || !url) return false;
    return cache ? getCached(url) === undefined : true;
  });
  const [error, setError] = useState(null);
  const requestId = useRef(0);
  const urlRef = useRef(url);
  urlRef.current = url;

  const refresh = useCallback(
    async ({ silent = false } = {}) => {
      const target = urlRef.current;
      if (!target) return null;
      const currentRequest = ++requestId.current;
      if (!silent) setLoading(true);
      try {
        const pending = getInflight(target) || trackRequest(target, api.get(target));
        const response = await pending;
        if (cache) setCached(target, response.data);
        if (currentRequest === requestId.current) {
          setData(response.data);
          setError(null);
        }
        return response.data;
      } catch (err) {
        if (currentRequest === requestId.current) setError(apiError(err));
        return null;
      } finally {
        if (currentRequest === requestId.current) setLoading(false);
      }
    },
    [cache],
  );

  /** Perbarui data + cache sekaligus (dipakai untuk update optimistik). */
  const updateData = useCallback(
    (next) => {
      const target = urlRef.current;
      setData((current) => {
        const value = typeof next === 'function' ? next(current) : next;
        if (cache && target) setCached(target, value);
        return value;
      });
    },
    [cache],
  );

  useEffect(() => {
    if (!enabled || !url) {
      setLoading(false);
      return;
    }
    const cached = cache ? getCached(url) : undefined;
    if (cached !== undefined) {
      // Tampilkan data cache lebih dulu (instan), lalu revalidate di latar belakang.
      requestId.current += 1; // batalkan respons lama yang mungkin masih berjalan
      setData(cached);
      setError(null);
      setLoading(false);
      if (isCacheFresh(url, staleTime)) return;
      refresh({ silent: true });
      return;
    }
    refresh();
  }, [enabled, url, cache, staleTime, refresh]);

  return { data, loading, error, refresh, setData: updateData };
}

export function useDebouncedValue(value, delay = 320) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}
