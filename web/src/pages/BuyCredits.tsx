// src/pages/BuyCredits.tsx
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { authApi } from '../api';
import { checkoutApi } from '../api/checkout';
import { useAuthStore } from '../stores/authStore';

const PACKAGES = [10, 25, 50, 100];

export default function BuyCredits() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const updateUser = useAuthStore((s) => s.updateUser);

  const [customAmount, setCustomAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<any>(null);

  const sessionId = searchParams.get('session_id');
  const canceled = searchParams.get('canceled');

  useEffect(() => {
    if (!sessionId) return;
    let cancelled = false;
    let attempts = 0;

    async function poll() {
      try {
        const s = await checkoutApi.getStatus(sessionId!);
        if (cancelled) return;
        setStatus(s);

        if (s.paymentStatus === 'paid' && s.creditsAdded > 0) {
          try {
            const fresh = await authApi.me();
            updateUser(fresh);
          } catch {}
          return;
        }
        if (s.status !== 'expired' && attempts++ < 20) {
          setTimeout(poll, 2000);
        }
      } catch (e: any) {
        if (!cancelled) setError(e?.message || 'Durum alınamadı');
      }
    }
    poll();
    return () => { cancelled = true; };
  }, [sessionId, updateUser]);

  async function start(amount: number) {
    setBusy(true);
    setError(null);
    try {
      const { url } = await checkoutApi.create(amount);
      window.location.href = url;
    } catch (e: any) {
      setError(e?.response?.data?.error || e?.message || 'Checkout başlatılamadı');
      setBusy(false);
    }
  }

  if (sessionId) {
    const paid = status?.paymentStatus === 'paid';
    return (
      <div className="max-w-md p-6 mx-auto mt-16 text-center border rounded bg-bg-card border-border">
        <h1 className="mb-4 text-xl font-bold">Ödeme Durumu</h1>
        {paid ? (
          <div className="text-green-500">
            ✅ Ödeme alındı! <b>{status.creditsAdded} kredi</b> hesabınıza eklendi.
          </div>
        ) : status?.status === 'expired' ? (
          <div className="text-red-500">Oturum süresi doldu.</div>
        ) : (
          <div className="text-gray-400 animate-pulse">Ödeme onaylanıyor…</div>
        )}
        <button
          onClick={() => navigate('/dashboard')}
          className="px-4 py-2 mt-6 text-white rounded bg-accent"
        >
          Dashboard'a Dön
        </button>
      </div>
    );
  }

  const parsed = parseFloat(customAmount);
  const valid = Number.isFinite(parsed) && parsed >= 5 && parsed <= 1000;

  return (
    <div className="max-w-2xl p-6 mx-auto">
      <h1 className="mb-1 text-2xl font-bold">💳 Kredi Satın Al</h1>
      <p className="mb-1 text-sm text-gray-400">
        Mevcut bakiyeniz:{' '}
        <b className="text-accent">{Number(user?.credits || 0).toFixed(2)}</b> kredi
      </p>
      <p className="mb-6 text-xs text-gray-500">
        Kart bilgileriniz güvenli ödeme sağlayıcısı üzerinden işlenir.
      </p>

      {canceled && (
        <div className="p-3 mb-4 text-sm text-yellow-500 border border-yellow-500 rounded bg-yellow-500/10">
          Ödeme iptal edildi.
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 mb-6 md:grid-cols-4">
        {PACKAGES.map((amt) => (
          <button
            key={amt}
            onClick={() => start(amt)}
            disabled={busy}
            className="p-4 text-center transition border rounded bg-bg-card hover:border-accent disabled:opacity-50"
          >
            <div className="text-2xl font-bold text-accent">${amt}</div>
            <div className="mt-1 text-xs text-gray-500">{amt} kredi</div>
          </button>
        ))}
      </div>

      <div className="p-4 border rounded bg-bg-card border-border">
        <h2 className="mb-3 text-sm font-bold">Özel Tutar</h2>
        <div className="flex gap-2">
          <input
            type="number"
            min="5"
            max="1000"
            step="1"
            value={customAmount}
            onChange={(e) => setCustomAmount(e.target.value)}
            placeholder="Tutar ($5 - $1000)"
            className="flex-1 px-3 py-2 border rounded bg-bg-input border-border"
          />
          <button
            onClick={() => valid && start(parsed)}
            disabled={busy || !valid}
            className="px-6 py-2 font-bold text-white rounded bg-accent disabled:opacity-50"
          >
            Öde
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 mt-4 text-sm text-red-500 border border-red-500 rounded bg-red-500/10">
          {error}
        </div>
      )}
    </div>
  );
}