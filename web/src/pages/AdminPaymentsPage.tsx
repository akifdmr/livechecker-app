import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { adminApi } from '../api/admin';

type LedgerEntry = { id: number; user_id: number; username?: string; amount: number; balance_after: number; entry_type: string; reference_type?: string; created_at: string };

const BILLABLE_OPERATIONS = [
  { key: 'bin_check', label: 'BIN metadata sorgusu (her BIN)' },
  { key: 'hosted_checkout', label: 'Hosted checkout oturumu' },
  { key: 'enrollment_create', label: 'Token enrollment kaydı' },
  { key: 'pos_sale', label: 'POS sale (tokenized)' },
  { key: 'pos_preauth', label: 'POS preauthorization (tokenized)' },
  { key: 'capture', label: 'Capture (POS ve provizyon)' },
  { key: 'refund', label: 'Refund (POS)' },
  { key: 'void', label: 'Void (POS)' },
  { key: 'card_image_mock', label: 'Örnek görsel üretimi' },
] as const;

export default function AdminPaymentsPage() {
  const [providers, setProviders] = useState<{ key: string; name: string }[]>([]);
  const [settings, setSettings] = useState<Record<string, any>>({});
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function refresh() {
    const [providerResult, settingsResult, ledgerResult] = await Promise.all([
      adminApi.providers(), adminApi.settings(), adminApi.creditLedger({ limit: 100 }),
    ]);
    setProviders(providerResult.providers || []);
    setSettings(settingsResult || {});
    setLedger(ledgerResult.entries || []);
  }

  useEffect(() => { refresh().catch((error) => setMessage(error?.response?.data?.error || 'Veriler alınamadı')); }, []);

  useEffect(() => {
    let cancelled = false;
    const refreshProviders = async () => {
      if (document.visibilityState === 'hidden') return;
      try {
        const result = await adminApi.providers();
        if (!cancelled) setProviders(result.providers || []);
      } catch { /* preserve current values while offline */ }
    };
    const timer = window.setInterval(() => void refreshProviders(), 5000);
    window.addEventListener('focus', refreshProviders);
    return () => { cancelled = true; window.clearInterval(timer); window.removeEventListener('focus', refreshProviders); };
  }, []);

  async function saveSettings(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setMessage('');
    try {
      const fees = Object.fromEntries(BILLABLE_OPERATIONS.map(({ key }) => [
        key,
        Number(settings.fees?.[key] ?? 0),
      ]));
      await adminApi.saveSettings({
        fees,
        ...(settings.default_currency ? { default_currency: settings.default_currency } : {}),
      });
      setMessage('Ayarlar kaydedildi');
      await refresh();
    } catch (error: any) {
      setMessage(error?.response?.data?.error || 'Ayarlar kaydedilemedi');
    } finally { setBusy(false); }
  }

  async function setProvider(key: string) {
    if (!key) return;
    setBusy(true); setMessage('');
    try {
      await adminApi.setDefaultProvider(key);
      setMessage('Varsayılan provider güncellendi');
      await refresh();
    } catch (error: any) {
      setMessage(error?.response?.data?.error || 'Provider seçilemedi');
    } finally { setBusy(false); }
  }

  return (
    <main className="mx-auto max-w-6xl space-y-6 p-4 md:p-8">
      <header>
        <h1 className="text-2xl font-bold">Ödeme ayarları ve kredi defteri</h1>
        <p className="mt-1 text-sm text-gray-400">İşlem başına kredi bedellerini ve varsayılan token provider’ı buradan tanımlayın.</p>
      </header>
      {message && <div role="status" className="rounded-lg border border-white/10 bg-white/5 p-3 text-sm">{message}</div>}

      <section className="grid gap-5 lg:grid-cols-2">
        <form onSubmit={saveSettings} className="space-y-4 rounded-xl border border-white/10 bg-white/[0.03] p-5">
          <h2 className="font-semibold">İşlem başına kredi bedeli</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {BILLABLE_OPERATIONS.map(({ key, label }) => (
              <label key={key} className="block text-sm">{label}
                <input className="mt-1 w-full rounded-lg bg-black/30 p-2" type="number" min="0" step="0.01" value={settings.fees?.[key] ?? ''} onChange={(e) => setSettings({ ...settings, fees: { ...settings.fees, [key]: e.target.value } })} />
              </label>
            ))}
          </div>
          <p className="text-xs text-gray-500">Bedeller kredi cinsindendir. Her fiyat sunucuda allowlist ile doğrulanır; istek gövdesinden ücret seçilemez. Sıfır bedelli işlemler için de kullanıcı hesabında kredi bakiyesi bulunmalıdır. Yönetici işlemlerinde ücret ve kredi kontrolü uygulanmaz.</p>
          <button disabled={busy} className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold disabled:opacity-50">Ayarları kaydet</button>
        </form>

        <section className="space-y-4 rounded-xl border border-white/10 bg-white/[0.03] p-5">
          <h2 className="font-semibold">Varsayılan token provider</h2>
          <select className="w-full rounded-lg bg-black/30 p-2" value={settings.default_provider || ''} disabled={busy} onChange={(e) => setProvider(e.target.value)}>
            <option value="">Provider seç</option>
            {providers.map((provider) => <option key={provider.key} value={provider.key}>{provider.name || provider.key}</option>)}
          </select>
          <p className="text-xs text-gray-500">Kullanıcı işlemleri bu provider’ı kullanır. Yönetici, işlem başına provider seçebilir.</p>
        </section>
      </section>

      <p className="rounded-lg border border-white/10 bg-white/[0.03] p-4 text-sm text-gray-400">Kullanıcıya kredi yüklemek için Admin → Kullanıcılar tablosundaki ilgili satırı kullanın.</p>

      <section className="overflow-hidden rounded-xl border border-white/10">
        <h2 className="bg-white/[0.03] p-4 font-semibold">Son kredi hareketleri</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-gray-400"><tr><th className="p-3">Zaman</th><th className="p-3">Kullanıcı</th><th className="p-3">Tür</th><th className="p-3">Tutar</th><th className="p-3">Bakiye</th></tr></thead>
            <tbody>{ledger.map((entry) => <tr key={entry.id} className="border-t border-white/10"><td className="p-3">{new Date(entry.created_at).toLocaleString()}</td><td className="p-3">{entry.username || `#${entry.user_id}`}</td><td className="p-3">{entry.reference_type || entry.entry_type}</td><td className="p-3">{Number(entry.amount).toFixed(2)} kredi</td><td className="p-3">{Number(entry.balance_after).toFixed(2)} kredi</td></tr>)}</tbody>
          </table>
        </div>
      </section>
    </main>
  );
}
