import { useEffect, useState } from 'react';
import { cardImageApi, type GeneratedCardImage } from '../api/cardImage';

type Props = {
  cardId: number;  
  onClose: () => void;
};

export default function CardImageModal({ onClose }: Props) {
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [retryAfterSeconds, setRetryAfterSeconds] = useState<number | null>(null);
  const [result, setResult] = useState<GeneratedCardImage | null>(null);
  const [retryAttempt, setRetryAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true); setErr('');
    cardImageApi.generateMock()
      .then((d) => { if (!cancelled) setResult(d); })
      .catch((e) => {
        if (!cancelled) {
          setErr(e?.response?.data?.error || e.message || 'Görsel üretilemedi.');
          const retry = Number(e?.response?.data?.retryAfterSeconds);
          setRetryAfterSeconds(Number.isFinite(retry) && retry > 0 ? retry : null);
        }
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [retryAttempt]);

  useEffect(() => {
    if (retryAfterSeconds === null || retryAfterSeconds <= 0) return;
    const timer = window.setTimeout(() => setRetryAfterSeconds((value) => value === null ? null : Math.max(0, value - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [retryAfterSeconds]);

  function retry() {
    setResult(null);
    setRetryAfterSeconds(null);
    setRetryAttempt((value) => value + 1);
  }

  function download() {
    if (!result) return;
    const url = result.images.front;
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sample-card-concept.png';
    a.click();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70">
      <div className="bg-bg-card border border-border rounded-lg w-full max-w-3xl max-h-[90vh] overflow-auto">
        <div className="flex items-center justify-between p-4 border-b border-border">
          <h3 className="text-sm font-bold">🖼️ Örnek Kart Tasarımı</h3>
          <button onClick={onClose} className="text-gray-400 hover:text-white">✕</button>
        </div>

        <div className="p-4">
          {loading && <div className="py-8 text-center text-gray-500">Filigranlı örnek tasarım üretiliyor…</div>}
          {err && <div role="alert" className="p-3 text-xs border rounded bg-dead/10 border-dead text-dead">
            ❌ {err}
            {retryAfterSeconds !== null && <div className="mt-1">Tekrar denemeden önce {retryAfterSeconds} saniye bekleyin. Süre bilgisi yoksa Replicate hesap kredisi ve hız sınırını kontrol edin.</div>}
            {err.includes('sınırına ulaştı') && <button type="button" onClick={retry} disabled={loading || (retryAfterSeconds !== null && retryAfterSeconds > 0)} className="px-3 py-1 mt-2 rounded bg-white/10 disabled:opacity-50">Tekrar dene</button>}
          </div>}

          {result && (
            <>
              <div className="mb-3 text-xs">
                SAMPLE · Geçerli bir ödeme kartı değildir
              </div>

              <img
                src={result.images.front}
                alt="Sample front and back payment-card mockup"
                className="w-full mb-3 border rounded border-border"
              />

              <div className="flex gap-2">
                <button onClick={download}
                  className="px-4 py-2 text-xs font-bold text-white rounded bg-accent">
                  ⬇ Örnek Tasarımı İndir
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
