import { useEffect, useState } from 'react';
import { api } from '../api/client';

type Entry = { id: number; amount: number; balance_after: number; entry_type: string; reference_type?: string; reference_id?: string; note?: string; created_at: string };
type CreditRequest = { id: number; requested_amount: number; approved_amount?: number | null; admin_note?: string | null; message?: string; status: string; created_at: string; checkout_url?: string | null; payment_status?: string | null; currency?: string | null };

export default function LedgerPage() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [error, setError] = useState('');
  const [balance, setBalance] = useState(0);
  const [requests, setRequests] = useState<CreditRequest[]>([]);
  const [amount, setAmount] = useState('');
  const [message, setMessage] = useState('');
  const [notice, setNotice] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function load() {
    try {
      const creditRequests = await api.get('/credit-requests/me');
      const requestRows: CreditRequest[] = creditRequests.data.requests || [];
      const pendingPayment = requestRows.find((request) => request.status === 'pending' && ['pending', 'paid'].includes(request.payment_status || ''));
      if (pendingPayment) {
        try { await api.get(`/credit-requests/${pendingPayment.id}/payment`); } catch {}
      }
      const [ledger, credits, refreshedRequests] = await Promise.all([
        api.get('/ledger', { params: { limit: 200 } }),
        api.get('/credits/balance'),
        pendingPayment ? api.get('/credit-requests/me') : Promise.resolve(creditRequests),
      ]);
      setEntries(ledger.data.entries || []);
      setBalance(Number(credits.data.balance || 0));
      setRequests(refreshedRequests.data.requests || []);
    } catch (e: any) { setError(e?.response?.data?.error || 'Kredi verileri alınamadı'); }
  }
  useEffect(() => {
    let active = true;
    void load();
    const refresh = () => { if (active && document.visibilityState !== 'hidden') void load(); };
    const timer = window.setInterval(refresh, 15000);
    window.addEventListener('focus', refresh);
    return () => { active = false; window.clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, []);

  async function submitRequest(event: React.FormEvent) {
    event.preventDefault(); setError(''); setNotice(''); setSubmitting(true);
    try {
      const { data } = await api.post('/credit-requests', { amount: Number(amount), message });
      setNotice(data.paymentError
        ? 'Kredi yükleme isteği kaydedildi; güvenli ödeme bağlantısı hazır değil. Daha sonra bağlantıyı yeniden oluşturabilirsiniz.'
        : 'Ödeme bağlantısı hazırlandı. Kart veya kripto ödemenizi Qist’in güvenli sayfasında tamamlayın; ödeme doğrulanınca krediniz otomatik eklenecek.');
      if (data.request?.checkout_url) {
        const checkout = new URL(data.request.checkout_url);
        if (checkout.protocol === 'https:' && checkout.hostname === 'pay.qistdigital.com' && checkout.pathname.startsWith('/session/')) {
          window.location.assign(checkout.toString());
          return;
        }
      }
      setAmount(''); setMessage(''); await load();
    } catch (e: any) { setError(e?.response?.data?.error || 'Talep gönderilemedi'); }
    finally { setSubmitting(false); }
  }

  async function retryPaymentLink(requestId: number) {
    setError('');
    try {
      const { data } = await api.post(`/credit-requests/${requestId}/payment-link`);
      const checkout = new URL(data.checkoutUrl);
      if (checkout.protocol !== 'https:' || checkout.hostname !== 'pay.qistdigital.com' || !checkout.pathname.startsWith('/session/')) {
        throw new Error('Güvenli Qist ödeme bağlantısı alınamadı');
      }
      window.location.assign(checkout.toString());
      await load();
    } catch (e: any) { setError(e?.response?.data?.error || 'Ödeme bağlantısı oluşturulamadı'); }
  }

  async function refreshPayment(requestId: number) {
    setError('');
    try {
      await api.get(`/credit-requests/${requestId}/payment`);
      await load();
    } catch (e: any) { setError(e?.response?.data?.error || 'Ödeme durumu doğrulanamadı'); }
  }

  return (
    <main className="mx-auto max-w-6xl space-y-4 p-4 md:p-8">
      <header><h1 className="text-2xl font-bold">Kredilerim ve yükleme</h1><p className="mt-1 text-sm text-gray-400">Qist’in güvenli hosted checkout sayfasında kart veya kripto ile ödeme yapabilirsiniz. Her 1 USD için 1 kredi eklenir; ödeme sağlayıcı tarafından doğrulanınca bakiye otomatik güncellenir. Kart numarası ve CVV uygulamaya gönderilmez.</p></header>
      {error && <div role="alert" className="rounded-lg border border-red-400/30 bg-red-500/10 p-3 text-sm">{error}</div>}
      <section className="rounded-xl border border-white/10 bg-white/[0.03] p-4">
        <div className="text-sm text-gray-400">Kullanılabilir bakiye</div>
        <div className="mt-1 text-2xl font-bold">{balance.toFixed(2)} kredi</div>
        <form onSubmit={submitRequest} className="mt-4 grid gap-3 md:grid-cols-[180px_1fr_auto]">
          <input required type="number" min="1" max="100000" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Yüklenecek tutar (USD)" className="rounded border border-white/10 bg-black/20 px-3 py-2 text-sm" />
          <input maxLength={500} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Yöneticiye not (isteğe bağlı)" className="rounded border border-white/10 bg-black/20 px-3 py-2 text-sm" />
          <button disabled={submitting || requests.some((r) => r.status === 'pending')} className="rounded bg-accent px-4 py-2 text-sm font-bold disabled:opacity-50">{requests.some((r) => r.status === 'pending') ? 'Yükleme beklemede' : 'Güvenli ödemeye geç'}</button>
        </form>
        {notice && <p className="mt-3 text-sm text-green-300">{notice}</p>}
        {requests.length > 0 && <div className="mt-4 border-t border-white/10 pt-3 text-sm"><strong>Kredi taleplerim</strong><div className="mt-2 space-y-3">{requests.map((request) => <div key={request.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-white/10 p-3 text-gray-400">
          <div><div>Talep #{request.id} · {Number(request.approved_amount ?? request.requested_amount).toFixed(2)} {request.currency || 'USD'} · {request.status} · {new Date(request.created_at).toLocaleString()}</div>{request.message && <div className="mt-1 text-xs text-gray-500">Not: {request.message}</div>}{request.admin_note && <div className="mt-1 text-xs text-amber-200">Yönetici notu: {request.admin_note}</div>}
            {request.payment_status && <div className="mt-1 text-xs">Ödeme: {request.payment_status === 'pending' ? 'Bekleniyor' : request.payment_status}</div>}
          </div>
          <div className="flex flex-wrap gap-2">
            {request.checkout_url && request.status === 'pending' && request.payment_status === 'pending' && <><a href={request.checkout_url} target="_blank" rel="noreferrer" className="rounded bg-accent px-3 py-2 text-xs font-bold text-black">Qist’te kart/kripto ile öde · {Number(request.requested_amount).toFixed(2)} USD</a><button onClick={() => refreshPayment(request.id)} className="rounded border border-white/15 px-3 py-2 text-xs">Durumu yenile</button></>}
            {request.status === 'pending' && (!request.checkout_url || ['expired', 'failed'].includes(request.payment_status || '')) && <button onClick={() => retryPaymentLink(request.id)} className="rounded border border-amber-400/30 px-3 py-2 text-xs text-amber-200">Ödeme bağlantısını oluştur</button>}
          </div>
        </div>)}</div></div>}
      </section>
      <div className="overflow-x-auto rounded-xl border border-white/10">
        <table className="w-full text-left text-sm">
          <thead className="bg-white/[0.03] text-gray-400"><tr><th className="p-3">Zaman</th><th className="p-3">Tür</th><th className="p-3">Referans</th><th className="p-3">Tutar</th><th className="p-3">Bakiye</th><th className="p-3">Not</th></tr></thead>
          <tbody>{entries.map((entry) => <tr key={entry.id} className="border-t border-white/10"><td className="p-3">{new Date(entry.created_at).toLocaleString()}</td><td className="p-3">{entry.entry_type === 'credit_payment' ? 'Kredi yükleme' : entry.entry_type === 'operation_fee' ? 'İşlem ücreti' : entry.entry_type === 'admin_grant' ? 'Yönetici kredisi' : entry.entry_type}</td><td className="p-3">{[entry.reference_type, entry.reference_id].filter(Boolean).join(' · ') || '—'}</td><td className="p-3">{Number(entry.amount).toFixed(2)}</td><td className="p-3">{Number(entry.balance_after).toFixed(2)}</td><td className="p-3">{entry.note || '—'}</td></tr>)}</tbody>
        </table>
        {!entries.length && !error && <p className="p-4 text-sm text-gray-500">Henüz hareket yok.</p>}
      </div>
    </main>
  );
}
