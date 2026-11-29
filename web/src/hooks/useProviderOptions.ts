import { useEffect, useState } from 'react';
import { chargeApi, type ProviderOption } from '../api/charge';

let cache: { at: number; data: ProviderOption[] } | null = null;
const CHANGE_EVENT = 'provider-catalog-changed';
const STORAGE_KEY = 'provider-catalog-changed-at';
const REFRESH_MS = 5000;

export function useProviderOptions() {
  const [providers, setProviders] = useState<ProviderOption[]>(cache?.data || []);
  const [loading, setLoading] = useState(!cache);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let requestPending = false;
    const refresh = async () => {
      if (requestPending || document.visibilityState === 'hidden') return;
      requestPending = true;
      try {
        const data = await chargeApi.providers();
        if (cancelled) return;
        cache = { at: Date.now(), data };
        setProviders((current) => JSON.stringify(current) === JSON.stringify(data) ? current : data);
        setError(null);
      } catch (e: any) {
        if (!cancelled) setError(e?.message || 'Provider listesi yüklenemedi');
      } finally {
        requestPending = false;
        if (!cancelled) setLoading(false);
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY) void refresh();
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), REFRESH_MS);
    window.addEventListener(CHANGE_EVENT, refresh);
    window.addEventListener('focus', refresh);
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener(CHANGE_EVENT, refresh);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  return { providers, loading, error };
}

export function invalidateProviderCache() {
  cache = null;
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(CHANGE_EVENT));
  try { window.localStorage.setItem(STORAGE_KEY, String(Date.now())); } catch { /* storage may be disabled */ }
}
