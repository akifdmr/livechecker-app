import { useState } from 'react';
import type { Card } from '../api';

type Props = {
  card: Card;
  onClose: () => void;
};

type FormValues = {
  company: string;
  companyAddress: string;
  companyContact: string;
  amount: string;
  date: string;
  cardholderName: string;
  cardholderAddress: string;
  cardholderPhone: string;
  cardholderEmail: string;
};

function todayForInput() {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

function maskedCardNumber(pan: string | undefined) {
  const digits = String(pan || '').replace(/\D/g, '');
  const lastFour = digits.slice(-4);
  return lastFour ? `•••• •••• •••• ${lastFour}` : '•••• •••• •••• ••••';
}

function Field({
  label,
  value,
  onChange,
  type = 'text',
  required = false,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: string;
  required?: boolean;
  placeholder?: string;
}) {
  return (
    <label className="block text-xs text-gray-300">
      <span className="mb-1 block">{label}{required && <span className="text-dead"> *</span>}</span>
      <input
        type={type}
        required={required}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className="w-full rounded border border-border bg-bg-input px-3 py-2 text-sm text-white outline-none focus:border-accent"
      />
    </label>
  );
}

export default function MailOrderFormModal({ card, onClose }: Props) {
  const [previewVisible, setPreviewVisible] = useState(false);
  const [values, setValues] = useState<FormValues>({
    company: '',
    companyAddress: '',
    companyContact: '',
    amount: '',
    date: todayForInput(),
    cardholderName: card.name || '',
    cardholderAddress: [card.address, card.city, card.state, card.zip, card.country]
      .filter(Boolean)
      .join(', '),
    cardholderPhone: card.phone || '',
    cardholderEmail: card.email || '',
  });

  function update<K extends keyof FormValues>(key: K, value: FormValues[K]) {
    setValues((current) => ({ ...current, [key]: value }));
  }

  const cardNumber = maskedCardNumber(card.pan);
  const formattedDate = values.date
    ? new Date(`${values.date}T00:00:00`).toLocaleDateString('tr-TR')
    : '—';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <div role="dialog" aria-modal="true" aria-labelledby="mail-order-title" className="max-h-[92vh] w-full max-w-5xl overflow-auto rounded-lg border border-border bg-bg-card shadow-2xl">
        <div className="flex items-center justify-between border-b border-border p-4">
          <div>
            <h2 id="mail-order-title" className="text-base font-bold text-white">Ödeme Formu</h2>
            <p className="mt-1 text-xs text-gray-400">Bilgileri düzenleyin ve HTML önizlemesini görüntüleyin.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Kapat" className="rounded px-2 py-1 text-gray-400 hover:bg-white/10 hover:text-white">✕</button>
        </div>

        <div className="grid gap-4 p-4 lg:grid-cols-2">
          <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); setPreviewVisible(true); }}>
            <h3 className="text-sm font-bold text-accent">Firma ve işlem bilgileri</h3>
            <Field label="Şirket ismi" value={values.company} onChange={(value) => update('company', value)} required />
            <Field label="Şirket adresi" value={values.companyAddress} onChange={(value) => update('companyAddress', value)} required />
            <Field label="Şirket iletişim bilgisi" value={values.companyContact} onChange={(value) => update('companyContact', value)} required placeholder="Telefon veya e-posta" />
            <div className="grid grid-cols-2 gap-3">
              <Field label="Tutar (USD)" type="number" value={values.amount} onChange={(value) => update('amount', value)} required placeholder="0.00" />
              <Field label="Tarih" type="date" value={values.date} onChange={(value) => update('date', value)} required />
            </div>

            <h3 className="pt-2 text-sm font-bold text-accent">Kayıttan gelen kart sahibi bilgileri</h3>
            <Field label="Kart sahibi" value={values.cardholderName} onChange={(value) => update('cardholderName', value)} />
            <Field label="Adres" value={values.cardholderAddress} onChange={(value) => update('cardholderAddress', value)} />
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Telefon" value={values.cardholderPhone} onChange={(value) => update('cardholderPhone', value)} />
              <Field label="E-posta" type="email" value={values.cardholderEmail} onChange={(value) => update('cardholderEmail', value)} />
            </div>

            <div className="rounded border border-warn/30 bg-warn/5 p-3 text-xs text-gray-300">
              Kart özeti yalnızca maskeli gösterilir. Bu önizleme ödeme almaz ve kart güvenlik bilgilerini içermez.
            </div>
            <button type="submit" className="rounded bg-accent px-4 py-2 text-sm font-bold text-white hover:brightness-110">
              Önizlemeyi göster
            </button>
          </form>

          <section aria-label="HTML form önizlemesi" className="rounded-lg border border-border bg-[#f8fafc] p-5 text-slate-800">
            <div className="mb-5 flex items-start justify-between border-b border-slate-200 pb-4">
              <div>
                <div className="text-xs font-bold uppercase tracking-[0.18em] text-slate-500">Ödeme formu önizlemesi</div>
                <h3 className="mt-1 text-xl font-bold">{values.company || 'Şirket adı'}</h3>
              </div>
              <div className="text-right text-sm">
                <div className="font-semibold">Tarih</div>
                <div>{formattedDate}</div>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <div className="mb-1 text-xs font-bold uppercase text-slate-500">Şirket</div>
                <p className="whitespace-pre-wrap text-sm">{values.companyAddress || 'Adres'}</p>
                <p className="mt-1 text-sm">{values.companyContact || 'İletişim bilgisi'}</p>
              </div>
              <div>
                <div className="mb-1 text-xs font-bold uppercase text-slate-500">Kart sahibi</div>
                <p className="text-sm font-semibold">{values.cardholderName || '—'}</p>
                <p className="whitespace-pre-wrap text-sm">{values.cardholderAddress || '—'}</p>
                <p className="text-sm">{values.cardholderPhone || '—'}</p>
                <p className="break-all text-sm">{values.cardholderEmail || '—'}</p>
              </div>
            </div>

            <div className="mt-5 rounded border border-slate-200 p-3">
              <div className="text-xs font-bold uppercase text-slate-500">Ödeme yöntemi özeti</div>
              <div className="mt-1 flex items-center justify-between gap-3 text-sm">
                <span>{card.type || 'Kart'} · {cardNumber}</span>
                <span className="font-semibold">${Number(values.amount || 0).toFixed(2)} USD</span>
              </div>
            </div>

            <div className="mt-5 border-t border-slate-200 pt-3 text-xs text-slate-500">
              {previewVisible
                ? 'Önizleme güncel. Bu HTML görünümünde herhangi bir ödeme işlemi başlatılmaz.'
                : 'Alanları doldurun, ardından “Önizlemeyi göster” düğmesine basın.'}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
