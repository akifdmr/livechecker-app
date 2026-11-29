// ============================================================
// src/pages/CardsPage.tsx — v3
//
// Değişiklikler (v2 → v3):
//   ✅ 2 sekme: "Aktif Kartlar" (LIVE) / "Ölü Kartlar" (DEAD)
//   ✅ fallbackToAuth checkbox — $1.2 + void fallback opsiyonel
//   ✅ Bulk recheck (force + fallbackToAuth)
//   ✅ Kart recheck sonrası otomatik liste yenileme
//   ✅ DEAD sekmesinde "Sil" aksiyonu (listeden çıkar)
//   ✅ Tüm mevcut özellikler korundu
// ============================================================
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'; // ⭐ useLocation eklendi
import type { Card, FavList } from '../api';
import { cardsApi, favoritesApi } from '../api';
import { posApi } from '../api/pos';
import CardDetailModal from '../components/CardDetailModal';
import CardImageArchiveModal from '../components/CardImageArchiveModal';
import CardImageModal from '../components/CardImageModal';
import CardItem from '../components/CardItem';
import ChargeModal from '../components/ChargeModal';
import MailOrderFormModal from '../components/MailOrderFormModal';
import StatCard from '../components/StatCard';

// ============================================================
// SABİTLER
// ============================================================
const PAGE_SIZE = 50;
const BULK_CONCURRENCY = 3;

type TabKey = 'active' | 'dead';

// ============================================================
// NORMALIZER YARDIMCILARI
// ============================================================
function asArray<T = any>(v: any): T[] {
  if (Array.isArray(v)) return v as T[];
  if (v && Array.isArray(v.items)) return v.items as T[];
  if (v && Array.isArray(v.data)) return v.data as T[];
  return [];
}

function asStringArray(v: any): string[] {
  return asArray(v).map((x) => String(x)).filter(Boolean);
}

function normalizeFilterOptions(raw: any) {
  const src = raw?.options ?? raw ?? {};
  return {
    countries: asStringArray(src.countries),
    banks: asStringArray(src.banks),
    statuses: asStringArray(src.statuses),
    cardTypes: asStringArray(src.cardTypes),
  };
}

const EMPTY_FILTER_OPTIONS = {
  countries: [] as string[],
  banks: [] as string[],
  statuses: [] as string[],
  cardTypes: [] as string[],
};

// ============================================================
// COMPONENT
// ============================================================
export default function CardsPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const detailCardId = searchParams.get('cardId');
  const isDeadRoute = location.pathname === '/cards/dead';
  const activeTab: TabKey = isDeadRoute ? 'dead' : 'active';
  const [cards, setCards] = useState<Card[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [filters, setFilters] = useState({
    bin: '',
    cardNumber: '',
    banka: '',
    country: '',
    status: '',
    cardType: '',
  });
  const [cardNumberSearch, setCardNumberSearch] = useState('');
  const [cardNumberError, setCardNumberError] = useState('');

  // ⭐ fallbackToAuth
  const [fallbackToAuth, setFallbackToAuth] = useState(false);

  const [favorites, setFavorites] = useState<FavList[]>([]);
  const [filterOptions, setFilterOptions] = useState(EMPTY_FILTER_OPTIONS);
  const [enrolledCardIds, setEnrolledCardIds] = useState<Set<number>>(new Set());
  const [selectedFavList, setSelectedFavList] = useState<number | ''>('');

  const [page, setPage] = useState(0);
  const [pageInput, setPageInput] = useState('1');
  const cardsRequestsRef = useRef(new Map<string, Promise<void>>());
  const latestCardsRequestRef = useRef(0);
  const filterOptionsRequestRef = useRef<Promise<void> | null>(null);

  const [currentCard, setCurrentCard] = useState<Card | null>(null);
  const [detailLoadError, setDetailLoadError] = useState('');
  const [chargeCard, setChargeCard] = useState<Card | null>(null);
  const [mailOrderCard, setMailOrderCard] = useState<Card | null>(null);

  const [imageCard, setImageCard] = useState<Card | null>(null);
  const [showImageArchive, setShowImageArchive] = useState(false);

  const [recheckLoadingId, setRecheckLoadingId] = useState<number | null>(null);
  const [balanceLoadingId, setBalanceLoadingId] = useState<number | null>(null);

  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const selectAllRef = useRef<HTMLInputElement>(null);

  const [bulkRecheck, setBulkRecheck] = useState<{
    running: boolean;
    done: number;
    total: number;
    live: number;
    dead: number;
    errors: number;
    cooldown: number;
    scope: string;
  } | null>(null);

  // ============================================================
  // TÜRETİLMİŞ
  // ============================================================
  const effectiveStatus = activeTab === 'dead' ? 'DEAD' : '';
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const allOnPageSelected = cards.length > 0 && selectedIds.size === cards.length;
  const someOnPageSelected = selectedIds.size > 0 && !allOnPageSelected;
  const selectedCount = selectedIds.size;

  // ============================================================
  // EFFECT — indeterminate checkbox
  // ============================================================
  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someOnPageSelected;
    }
  }, [someOnPageSelected]);

  useEffect(() => {
    if (!detailCardId) return;
    if (!/^\d+$/.test(detailCardId)) {
      setDetailLoadError('Kart detay bağlantısı geçersiz.');
      return;
    }
    let cancelled = false;
    setDetailLoadError('');
    cardsApi.get(Number(detailCardId))
      .then((card) => { if (!cancelled) setCurrentCard(card); })
      .catch(() => { if (!cancelled) setDetailLoadError('Bu kartın detayına erişilemiyor.'); });
    return () => { cancelled = true; };
  }, [detailCardId]);

  // ============================================================
  // OPTIMISTIC UPDATE
  // ============================================================
  function updateCardInList(cardId: number, patch: Partial<Card>) {
    setCards((prev) =>
      (prev || []).map((c) => (c.id === cardId ? { ...c, ...patch } : c))
    );
    setCurrentCard((prev) =>
      prev && prev.id === cardId ? { ...prev, ...patch } : prev
    );
  }

  function applyRecheckToLocalCard(card: Card, data: any) {
    const isLive = data?.status === 'LIVE';
    const isDead = data?.status === 'DEAD';
    const now = new Date().toISOString();
    const newStatus = data?.status || card.status;

 // ⭐ Aktif sekmede DEAD olduysa listeden çıkar
 // Bu sekmenin karşıtı bir statüye geçtiyse listeden çıkar
  const shouldRemove =
    (activeTab === 'active' && newStatus !== 'LIVE') ||
    (activeTab === 'dead' && newStatus !== 'DEAD');

  if (shouldRemove) {
    setCards((prev) => prev.filter((c) => c.id !== card.id));
    setTotal((t) => Math.max(0, t - 1));
    return;
  }

    updateCardInList(card.id, {
      status: data?.status || card.status,
      last_provider: data?.provider || card.last_provider,
      last_checked_at: now,
      check_count: (card.check_count || 0) + 1,
      dead_reason: isDead ? data?.reason : null,
      dead_reason_short: isDead ? data?.reasonShort : null,
      dead_reason_long: isDead ? data?.reasonLong : null,
      dead_message: isDead ? data?.reasonLong : null,
      dead_at: isDead ? now : null,
      total_declined_count: isDead
        ? (card.total_declined_count || 0) + 1
        : card.total_declined_count,
    });

    return isLive;
  }

  // ============================================================
  // EFFECTS
  // ============================================================
  useEffect(() => {
    if (!filterOptionsRequestRef.current) {
      filterOptionsRequestRef.current = cardsApi
        .filterOptions()
        .then((raw) => setFilterOptions(normalizeFilterOptions(raw)))
        .catch((e) => {
          console.error('[CARDS] Filtre seçenekleri yüklenemedi:', e);
          setFilterOptions(EMPTY_FILTER_OPTIONS);
        }) as Promise<void>;
    }
    loadFavorites();
    loadEnrollments();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    function onCardsUpdated(e: Event) {
      const detail = (e as CustomEvent).detail || {};
      console.log('[CARDS] Auto-refresh:', detail.source, '→', detail.saved);
      loadCards();
      loadFavorites();
    }
    window.addEventListener('cards-updated', onCardsUpdated);
    return () => window.removeEventListener('cards-updated', onCardsUpdated);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
useEffect(() => {
  loadCards();
}, [
  filters.bin,
  filters.cardNumber,
  filters.banka,
  filters.country,
  filters.status,
  filters.cardType,
  page,
  selectedFavList,
  isDeadRoute,   // ⭐
]);

useEffect(() => {
  setSelectedIds(new Set());
  setPage(0);          // ⭐ route değişince sayfa sıfırla
  setPageInput('1');
}, [isDeadRoute]);   // ⭐
  // ============================================================
  // DATA LOADING
  // ============================================================
  async function loadEnrollments() {
    try {
      const data: any = await posApi.enrollments();
      const list = asArray<any>(data?.enrollments ?? data);
      setEnrolledCardIds(
        new Set(
          list
            .filter((e: any) => e?.live_card_id != null)
            .map((e: any) => Number(e.live_card_id))
            .filter((n) => Number.isFinite(n))
        )
      );
    } catch (e) {
      console.error('[CARDS] Enrollment yüklenemedi:', e);
      setEnrolledCardIds(new Set());
    }
  }

  async function loadFavorites() {
    try {
      const raw: any = await favoritesApi.list();
      const list = Array.isArray(raw)
        ? raw
        : asArray<any>(raw?.favorites ?? raw?.lists);

      const enriched: FavList[] = await Promise.all(
        list.map(async (l: any) => {
          try {
            const stats: any = await favoritesApi.matchingCards(l.id);
            const rows = Array.isArray(stats?.stats)
              ? stats.stats
              : Array.isArray(stats)
                ? stats
                : [];
            const count = rows.reduce(
              (s: number, x: any) => s + (Number(x?.count) || 0),
              0
            );
            return { ...l, cardCount: count };
          } catch {
            return { ...l, cardCount: 0 };
          }
        })
      );
      setFavorites(enriched);
    } catch (e) {
      console.error('[CARDS] Favoriler yüklenemedi:', e);
      setFavorites([]);
    }
  }

  async function loadCards() {
    const params: Record<string, string> = {
      limit: String(PAGE_SIZE),
      offset: String(page * PAGE_SIZE),
      status: isDeadRoute ? 'DEAD' : 'LIVE',   // ⭐ Zorla
    };
    if (filters.bin) params.bin = filters.bin;
    if (filters.cardNumber) params.cardNumber = filters.cardNumber;
    if (filters.banka) params.banka = filters.banka;
    if (filters.country) params.country = filters.country;
    if (filters.cardType) params.cardType = filters.cardType;
    if (selectedFavList) params.favoriteId = String(selectedFavList);

    // ⭐ Sekme → status filtresi
    if (effectiveStatus) {
      params.status = effectiveStatus;
    } else if (filters.status) {
      params.status = filters.status;
    }

    const requestKey = JSON.stringify(params);
    const inFlight = cardsRequestsRef.current.get(requestKey);
    if (inFlight) return inFlight;

    const requestId = ++latestCardsRequestRef.current;
    setLoading(true);
    const request = (async () => {
      try {
        const data: any = await cardsApi.list(params);
        if (requestId === latestCardsRequestRef.current) {
          const list: Card[] = Array.isArray(data)
            ? data
            : asArray<Card>(data?.cards ?? data?.items);
          const totalNum = Number(data?.total);
          setTotal(Number.isFinite(totalNum) ? totalNum : list.length);
          setCards(list);
        }
      } catch (e) {
        console.error('[CARDS] Kart listesi yüklenemedi:', e);
        if (requestId === latestCardsRequestRef.current) {
          setCards([]);
          setTotal(0);
        }
      } finally {
        cardsRequestsRef.current.delete(requestKey);
        if (requestId === latestCardsRequestRef.current) setLoading(false);
      }
    })();
    cardsRequestsRef.current.set(requestKey, request);
    return request;
  }
  // ============================================================
  // TAB HANDLER — artık route ile
  // ============================================================
  function switchTab(tab: TabKey) {
    if (tab === activeTab) return;
    if (tab === 'dead') {
      navigate('/cards/dead');
    } else {
      navigate('/cards');
    }
  }

  // ============================================================
  // SELECTION
  // ============================================================
  function toggleSelect(cardId: number) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(cardId)) next.delete(cardId);
      else next.add(cardId);
      return next;
    });
  }

  function toggleSelectAll() {
    if (allOnPageSelected) setSelectedIds(new Set());
    else setSelectedIds(new Set((cards || []).map((c) => c.id)));
  }

  function clearSelection() {
    setSelectedIds(new Set());
  }

  // ============================================================
  // INPUT HANDLERS
  // ============================================================
  function onBinInput(value: string) {
    setFilters((f) => ({ ...f, bin: value.replace(/\D/g, '').slice(0, 6) }));
    setPage(0); setPageInput('1');
  }
  function onCardNumberSearchInput(value: string) {
    const panOnly = value.includes('|') ? value.slice(0, value.indexOf('|')) : value;
    setCardNumberSearch(panOnly.replace(/\D/g, '').slice(0, 19));
    setCardNumberError('');
  }
  function applyCardNumberSearch() {
    const digits = cardNumberSearch.replace(/\D/g, '');
    if (digits && digits.length !== 4 && (digits.length < 13 || digits.length > 19)) {
      setCardNumberError('Son 4 hane veya tam kart numarası girin.');
      return;
    }
    setCardNumberError('');
    setFilters((f) => ({ ...f, cardNumber: digits }));
    setPage(0); setPageInput('1');
  }
  function onBankaInput(value: string) {
    setFilters((f) => ({ ...f, banka: value }));
    setPage(0); setPageInput('1');
  }
  function onCountryChange(value: string) {
    setFilters((f) => ({ ...f, country: value }));
    setPage(0); setPageInput('1');
  }
  function onStatusChange(value: string) {
    setFilters((f) => ({ ...f, status: value }));
    setPage(0); setPageInput('1');
  }
  function onCardTypeChange(value: string) {
    setFilters((f) => ({ ...f, cardType: value }));
    setPage(0); setPageInput('1');
  }
  function onFavListChange(value: string) {
    setSelectedFavList(value ? Number(value) : '');
    setPage(0); setPageInput('1');
  }
  function clearAll() {
    setFilters({ bin: '', cardNumber: '', banka: '', country: '', status: '', cardType: '' });
    setCardNumberSearch('');
    setCardNumberError('');
    setSelectedFavList('');
    setSelectedIds(new Set());
    setPage(0); setPageInput('1');
  }

  // ============================================================
  // PAGINATION
  // ============================================================
  function goToPage(p: number) {
    if (p < 0 || p >= totalPages) return;
    setPage(p);
    setPageInput(String(p + 1));
  }
  function onPageInputSubmit() {
    const n = parseInt(pageInput, 10);
    if (isNaN(n) || n < 1 || n > totalPages) {
      setPageInput(String(page + 1));
      return;
    }
    goToPage(n - 1);
  }
  function refresh() {
    loadCards();
  }

  // ============================================================
  // RECHECK (TEKLİ) — force: true
  // ============================================================
  async function handleRecheck(card: Card) {
    if (recheckLoadingId !== null) return;
    const confirmMsg =
      `${card.pan} tekrar check edilsin mi?\n\n` +
      `Cooldown atlanır.\n` +
      (fallbackToAuth ? `Fallback: AKTİF ($1.2 + void)\n` : `Fallback: KAPALI (sadece $0)\n`);
    if (!confirm(confirmMsg)) return;

    setRecheckLoadingId(card.id);
    try {
      const data: any = await cardsApi.recheck(card.id, {
        force: true,
        fallbackToAuth,   // ⭐ GEÇİR
      });

      if (data?.reason === 'recheck_cooldown') {
        alert('⚠️ Backend hâlâ cooldown uyguluyor.');
        return;
      }

      applyRecheckToLocalCard(card, data);

      const statusIcon =
        data?.status === 'LIVE' ? '✅'
        : data?.status === 'DEAD' ? '❌'
        : data?.status === 'ERROR' ? '⚠️' : 'ℹ️';

      let msg = `${statusIcon} ${data?.status || '-'}\n`;
      msg += `Sebep: ${data?.reasonShort || data?.reason || '-'}\n`;
      if (data?.reasonLong) msg += `Açıklama: ${data.reasonLong}\n`;
      msg += `Provider: ${data?.provider || '-'}`;
      if (data?.merchantId) msg += ` (merchant: ${data.merchantId})`;
      if (data?.providerCode) msg += ` (kod: ${data.providerCode})`;
      if (data?.fallbackAttempted) {
        msg += `\nFallback: ${data.fallbackUsed ? '✅ kullanıldı' : 'denendi, başarısız'}`;
      }
      if (data?.bin) {
        const binInfo = [
          data.bin.bin, data.bin.brand, data.bin.type,
          data.bin.issuer, data.bin.country,
        ].filter(Boolean).join(' / ');
        if (binInfo) msg += `\nBIN: ${binInfo}`;
      }
      msg += `\nSüre: ${data?.duration || 0}ms`;
      alert(msg);

      loadCards();
    } catch (e: any) {
      alert('Hata: ' + (e?.message || 'bilinmeyen'));
    } finally {
      setRecheckLoadingId(null);
    }
  }

  // ============================================================
  // BULK RECHECK
  // ============================================================
  async function runBulkRecheck(scope: Card[], label: string) {
    if (bulkRecheck?.running) return;

    if (!Array.isArray(scope) || scope.length === 0) {
      alert('Yeniden check edilecek kart yok');
      return;
    }

    if (
      !confirm(
        `${scope.length} kart yeniden check edilsin mi?\n\n` +
          `Kapsam: ${label}\n` +
          `Sayfa: ${page + 1} / ${totalPages}\n` +
          `Fallback: ${fallbackToAuth ? 'AKTİF ($1.2 + void)' : 'KAPALI (sadece $0)'}\n` +
          `Cooldown: ATLANIR\n` +
          `Eşzamanlılık: ${BULK_CONCURRENCY}\n\n` +
          (fallbackToAuth
            ? `⚠️ Fallback aktifse her kart için 2 gerçek istek gider.\n\n`
            : '') +
          `Bu işlem birkaç dakika sürebilir.`
      )
    )
      return;

    const local = { live: 0, dead: 0, errors: 0, cooldown: 0 };
    const initial = {
      running: true,
      done: 0,
      total: scope.length,
      live: 0,
      dead: 0,
      errors: 0,
      cooldown: 0,
      scope: label,
    };
    setBulkRecheck({ ...initial });

    const queue: Card[] = [...scope];

    async function worker() {
      while (queue.length > 0) {
        const card = queue.shift();
        if (!card) break;

        try {
          const data: any = await cardsApi.recheck(card.id, {
            bulkMode: true,
            force: true,
            fallbackToAuth,   // ⭐ GEÇİR
          });

          if (data?.reason === 'recheck_cooldown') {
            local.errors++;
          } else if (data?.status === 'LIVE') {
            local.live++;
            applyRecheckToLocalCard(card, data);
          } else if (data?.status === 'DEAD') {
            local.dead++;
            applyRecheckToLocalCard(card, data);
          } else {
            local.errors++;
          }
        } catch (e: any) {
          if (e?.response?.status === 429) {
            local.cooldown++;
          } else {
            local.errors++;
          }
        }

        setBulkRecheck({
          ...initial,
          done: local.live + local.dead + local.errors + local.cooldown,
          live: local.live,
          dead: local.dead,
          errors: local.errors,
          cooldown: local.cooldown,
        });
      }
    }

    await Promise.all(
      Array.from({ length: Math.min(BULK_CONCURRENCY, scope.length) }, () => worker())
    );

    setBulkRecheck({
      running: false,
      done: scope.length,
      total: scope.length,
      live: local.live,
      dead: local.dead,
      errors: local.errors,
      cooldown: local.cooldown,
      scope: label,
    });

    let summary =
      `✅ Toplu Check Tamamlandı (${label})\n\n` +
      `Toplam: ${scope.length}\n` +
      `✔ LIVE: ${local.live}\n` +
      `✖ DEAD: ${local.dead}\n` +
      `⚠ Hata: ${local.errors}`;
    if (local.cooldown > 0) summary += `\n⏱ Cooldown: ${local.cooldown}`;
    alert(summary);

    await loadCards();
    loadFavorites();
  }

  async function handleRecheckSelected() {
    const scope = (cards || []).filter((c) => selectedIds.has(c.id));
    await runBulkRecheck(scope, `Seçili (${scope.length})`);
  }
  async function handleRecheckAll() {
    await runBulkRecheck([...(cards || [])], `Bu sayfa (${cards.length})`);
  }

  // ============================================================
  // DELETE (DEAD sekmesinde)
  // ============================================================
  async function handleDelete(card: Card) {
    if (!confirm(`${card.pan} silinsin mi?\n\nBu işlem geri alınamaz.`)) return;
    try {
      await cardsApi.delete(card.id);
      setCards((prev) => prev.filter((c) => c.id !== card.id));
      setTotal((t) => Math.max(0, t - 1));
    } catch (e: any) {
      alert('Hata: ' + (e?.message || 'bilinmeyen'));
    }
  }

  // ============================================================
  // BALANCE CHECK
  // ============================================================
  async function handleBalanceCheck(card: Card) {
    if (balanceLoadingId !== null) return;

    const isLive = confirm('OK = Live Check ($0)\nCancel = Auth + Kısmi Refund');
    let amount = 0;
    let refund = 0;

    if (!isLive) {
      const a = prompt('Auth tutarı ($):', '1');
      if (!a) return;
      amount = parseFloat(a);
      if (isNaN(amount) || amount < 1) {
        alert('Geçerli bir tutar girin (min $1)');
        return;
      }
      const r = prompt('Kısmi refund tutarı ($):', '0.30');
      refund = r ? parseFloat(r) || 0 : 0;
    }

    setBalanceLoadingId(card.id);
    try {
      const data: any = await cardsApi.balanceCheckById(card.id, amount, {
        operation: isLive ? 'live_check' : 'preauth',
        refundAmount: refund,
      });

      if (data?.success) {
        updateCardInList(card.id, {
          status: 'LIVE',
          last_provider: data.provider || card.last_provider,
          last_checked_at: new Date().toISOString(),
          dead_reason: null,
          dead_reason_short: null,
          dead_reason_long: null,
          dead_message: null,
          dead_at: null,
        });

        const head = isLive ? '✅ LIVE' : '✅ APPROVED (preauth)';
        let msg = `${head}\nProvider: ${data.provider || '-'}`;
        if (data.merchantId) msg += ` (${data.merchantId})`;
        msg += `\nTutar: $${data.amount}`;
        if (data.authCode) msg += `\nAuth Code: ${data.authCode}`;
        if ((data.refundedAmount || 0) > 0) {
          msg += `\nRefunded: $${data.refundedAmount}`;
          msg += `\nNet: $${data.netAmount}`;
        }
        alert(msg);
      } else {
        alert(
          `❌ ${data?.reasonShort || data?.reason || data?.error?.message || 'Bilinmeyen'}`
        );
      }
      loadCards();
    } catch (e: any) {
      alert('Hata: ' + (e?.message || 'bilinmeyen'));
    } finally {
      setBalanceLoadingId(null);
    }
  }

  // ============================================================
  // RENDER
  // ============================================================
  const bulkPct = bulkRecheck
    ? Math.round((bulkRecheck.done / Math.max(1, bulkRecheck.total)) * 100)
    : 0;

  const safeCards = Array.isArray(cards) ? cards : [];
  const safeFavorites = Array.isArray(favorites) ? favorites : [];
  const safeFilterOptions = filterOptions || EMPTY_FILTER_OPTIONS;

  return (
    <div>
      {/* TABS */}
      <div className="flex gap-1 mb-3 border-b border-border">
        <button
          type="button"
          onClick={() => switchTab('active')}
          className={`px-4 py-2 text-sm font-bold border-b-2 transition ${
            activeTab === 'active'
              ? 'border-accent text-accent'
              : 'border-transparent text-gray-400 hover:text-white'
          }`}
        >
          📋 Aktif Kartlar
        </button>
        <button
          type="button"
          onClick={() => switchTab('dead')}
          className={`px-4 py-2 text-sm font-bold border-b-2 transition ${
            activeTab === 'dead'
              ? 'border-dead text-dead'
              : 'border-transparent text-gray-400 hover:text-white'
          }`}
        >
          ☠️ Ölü Kartlar
        </button>
      </div>

      {/* DEAD SEKME UYARISI */}
      {activeTab === 'dead' && (
        <div className="p-3 mb-3 text-xs border rounded border-dead/40 bg-dead/10 text-dead">
          ⚠️ Bu kartlar banka tarafından reddedildi. Tekrar denemek için
          aşağıdaki <strong>"🔄 Tümünü Check"</strong> butonunu kullanabilirsin.
        </div>
      )}

      {/* STATS */}
      <div className="grid grid-cols-1 gap-3 mb-4 sm:grid-cols-3">
        <StatCard
          label={activeTab === 'dead' ? 'Toplam DEAD' : 'Toplam'}
          value={total}
        />
        <StatCard label="Bu Sayfa" value={safeCards.length} />
        <StatCard
          label="Sayfa"
          value={`${totalPages > 0 ? page + 1 : 0} / ${totalPages}`}
        />
      </div>

      {/* BULK PROGRESS */}
      {bulkRecheck && (bulkRecheck.running || bulkRecheck.done > 0) && (
        <div className="p-3 mb-4 border rounded-md bg-bg-card border-border">
          <div className="flex items-center justify-between mb-2 text-xs">
            <span className="font-bold text-info">
              {bulkRecheck.running
                ? `🔄 Toplu Check Çalışıyor... (${bulkRecheck.scope})`
                : `✅ Toplu Check Bitti (${bulkRecheck.scope})`}
            </span>
            <span className="text-gray-400">
              {bulkRecheck.done} / {bulkRecheck.total}
            </span>
          </div>

          <div className="w-full h-2 mb-2 overflow-hidden rounded bg-[#222]">
            <div
              className="h-full transition-all bg-accent"
              style={{ width: `${bulkPct}%` }}
            />
          </div>

          <div className="flex flex-wrap gap-4 text-[11px]">
            <span className="text-live">✔ LIVE: {bulkRecheck.live}</span>
            <span className="text-dead">✖ DEAD: {bulkRecheck.dead}</span>
            <span className="text-warn">⚠ Hata: {bulkRecheck.errors}</span>
            {bulkRecheck.cooldown > 0 && (
              <span className="text-gray-500">⏱ Cooldown: {bulkRecheck.cooldown}</span>
            )}
          </div>
        </div>
      )}

      {/* FALLBACK CHECKBOX */}
      <label className="flex items-center gap-2 px-3 py-2 mb-3 text-xs border rounded-md cursor-pointer border-warn/40 bg-warn/10">
        <input
          type="checkbox"
          checked={fallbackToAuth}
          onChange={(e) => setFallbackToAuth(e.target.checked)}
          className="w-4 h-4 accent-warn"
        />
        <span className="font-bold text-warn">
          $1.2 + void fallback
        </span>
        <span className="text-gray-500">
          (işaretliyse $0 declined → $1.2 auth + void dene — 2 gerçek istek)
        </span>
      </label>

      {/* FILTERS */}
      <div className="flex flex-wrap gap-2 mb-3">
        <div className="flex flex-1 min-w-[240px] gap-2">
          <input
            type="search"
            inputMode="numeric"
            autoComplete="off"
            placeholder="Kart no. (son 4 veya tam numara)"
            maxLength={128}
            value={cardNumberSearch}
            onChange={(e) => onCardNumberSearchInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') applyCardNumberSearch(); }}
            className="flex-1 min-w-0 px-3 py-2 text-xs border rounded-md outline-none bg-bg-card border-border focus:border-accent"
            aria-label="Kart numarasıyla ara"
          />
          <button
            type="button"
            onClick={applyCardNumberSearch}
            className="px-3 py-2 text-xs font-bold text-white rounded-md bg-accent hover:bg-green-600"
          >
            Ara
          </button>
        </div>

        <input
          type="text"
          placeholder="BIN (6 hane)"
          maxLength={6}
          value={filters.bin}
          onChange={(e) => onBinInput(e.target.value)}
          className="flex-1 min-w-[100px] bg-bg-card border border-border rounded-md px-3 py-2 text-xs focus:border-accent outline-none"
        />

        <select
          value={filters.banka}
          onChange={(e) => onBankaInput(e.target.value)}
          className="flex-1 min-w-[140px] bg-bg-card border border-border rounded-md px-3 py-2 text-xs focus:border-accent outline-none"
          title="Banka"
        >
          <option value="">Tüm bankalar</option>
          {(safeFilterOptions.banks || []).map((bank) => (
            <option key={bank} value={bank}>{bank}</option>
          ))}
        </select>

        <select
          value={filters.country}
          onChange={(e) => onCountryChange(e.target.value)}
          className="px-3 py-2 text-xs border rounded-md outline-none bg-bg-card border-border focus:border-accent"
        >
          <option value="">Tüm ülkeler</option>
          {(safeFilterOptions.countries || []).map((country) => (
            <option key={country} value={country}>{country}</option>
          ))}
        </select>

        <select
          value={filters.cardType}
          onChange={(e) => onCardTypeChange(e.target.value)}
          className="px-3 py-2 text-xs border rounded-md outline-none bg-bg-card border-border focus:border-accent"
          title="Kart Tipi"
        >
          <option value="">Tüm tipler</option>
          {(safeFilterOptions.cardTypes || []).map((type) => (
            <option key={type} value={type}>
              {type === 'DEBIT' ? '🔵 Debit' : type === 'CREDIT' ? '🟢 Credit' : '🟡 Prepaid'}
            </option>
          ))}
        </select>

        {/* STATUS dropdown sadece aktif sekmede gösterilsin */}
        {activeTab === 'active' && (
          <select
            value={filters.status}
            onChange={(e) => onStatusChange(e.target.value)}
            className="px-3 py-2 text-xs border rounded-md outline-none bg-bg-card border-border focus:border-accent"
          >
            <option value="">Tüm durumlar</option>
            {(safeFilterOptions.statuses || []).map((status) => (
              <option key={status} value={status}>
                {status === 'LIVE' ? '✔ LIVE' : status === 'DEAD' ? '✖ DEAD' : status}
              </option>
            ))}
          </select>
        )}

        <button
          onClick={refresh}
          className="px-3 py-2 text-xs font-bold text-white rounded-md bg-accent hover:bg-green-600"
          title="Yenile"
        >
          🔄
        </button>

        <button
          onClick={handleRecheckAll}
          disabled={bulkRecheck?.running || safeCards.length === 0}
          className="bg-[#2196F3] hover:bg-[#1976d2] disabled:bg-gray-600 disabled:opacity-50 text-white px-3 py-2 rounded-md text-xs font-bold"
          title="Bu sayfadaki tüm kartları yeniden check et"
        >
          {bulkRecheck?.running
            ? `🔄 ${bulkRecheck.done}/${bulkRecheck.total}`
            : activeTab === 'dead' ? '🔄 Tüm DEAD Check' : '🔄 Bu Sayfayı Check'}
        </button>

        <button
          onClick={clearAll}
          className="bg-[#555] hover:bg-[#666] text-white px-3 py-2 rounded-md text-xs font-bold"
          title="Temizle"
        >
          🗑️
        </button>
      </div>
      {cardNumberError && (
        <p className="mb-3 text-xs text-dead">{cardNumberError}</p>
      )}

      {/* FAV LIST FILTER */}
      <div className="flex items-center gap-2 mb-3 text-xs text-gray-500">
        <span className="whitespace-nowrap">⭐ Favori:</span>
        <select
          value={selectedFavList}
          onChange={(e) => onFavListChange(e.target.value)}
          className="flex-1 px-3 py-2 text-xs border rounded-md outline-none bg-bg-card border-border focus:border-accent"
        >
          <option value="">— Tümü —</option>
          {(safeFavorites || []).map((f) => (
            <option key={f.id} value={f.id}>
              {f.name} ({f.cardCount ?? 0} kart)
            </option>
          ))}
        </select>
      </div>

      {/* SELECTION TOOLBAR */}
      {!loading && safeCards.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 px-3 py-2 mb-3 text-xs border rounded-md bg-bg-card border-border">
          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input
              ref={selectAllRef}
              type="checkbox"
              checked={allOnPageSelected}
              onChange={toggleSelectAll}
              className="w-4 h-4 accent-accent"
            />
            <span className="font-bold text-gray-300">Tümünü Seç</span>
          </label>

          <span className="text-gray-500">
            {selectedCount} / {safeCards.length} seçili
          </span>

          {selectedCount > 0 && (
            <button
              onClick={clearSelection}
              className="text-gray-400 hover:text-white"
            >
              ✕ Temizle
            </button>
          )}

          <div className="flex-1" />

          <button
            onClick={() => setShowImageArchive(true)}
            className="bg-[#673AB7] hover:bg-[#512DA8] text-white px-3 py-2 rounded-md text-xs font-bold"
            title="Görsel arşivi"
          >
            📦 Görseller
          </button>

          <button
            onClick={handleRecheckSelected}
            disabled={bulkRecheck?.running || selectedCount === 0}
            className="bg-[#9C27B0] hover:bg-[#7B1FA2] disabled:bg-gray-600 disabled:opacity-50 text-white px-3 py-1.5 rounded-md text-xs font-bold"
            title="Sadece seçili kartları check et"
          >
            {bulkRecheck?.running
              ? `🔄 ${bulkRecheck.done}/${bulkRecheck.total}`
              : `🔄 Seçilileri Check (${selectedCount})`}
          </button>

          <button
            onClick={handleRecheckAll}
            disabled={bulkRecheck?.running}
            className="bg-[#2196F3] hover:bg-[#1976d2] disabled:bg-gray-600 disabled:opacity-50 text-white px-3 py-1.5 rounded-md text-xs font-bold"
          >
            🔄 Tümünü Check ({safeCards.length})
          </button>
        </div>
      )}

      {/* CARDS LIST */}
      {loading ? (
        <div className="py-8 text-sm text-center text-gray-500">Yükleniyor...</div>
      ) : safeCards.length === 0 ? (
        <div className="py-8 text-sm text-center text-gray-500">
          {total === 0
            ? (activeTab === 'dead'
                ? 'DEAD kart yok 🎉'
                : 'Kart bulunamadı')
            : 'Bu sayfada kart yok'}
        </div>
      ) : (
        <div className="flex flex-col gap-2 max-h-[70vh] overflow-y-auto pr-1">
          {safeCards.map((card) => {
            const isSelected = selectedIds.has(card.id);
            const isDead = card.status === 'DEAD';
            return (
              <div
                key={card.id}
                className={`flex items-stretch gap-2 rounded-md transition ${
                  isSelected
                    ? 'ring-1 ring-accent/60 bg-accent/5'
                    : isDead ? 'ring-1 ring-dead/40 bg-dead/5' : ''
                }`}
              >
                <label
                  className="flex items-center justify-center w-8 cursor-pointer select-none"
                  onClick={(e) => e.stopPropagation()}
                >
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => toggleSelect(card.id)}
                    className="w-4 h-4 accent-accent"
                  />
                </label>

                <div className="flex-1 min-w-0">
                  <CardItem
                    card={card}
                    onClick={setCurrentCard}
                    recheckLoading={recheckLoadingId === card.id}
                    balanceLoading={balanceLoadingId === card.id}
                    onRecheck={handleRecheck}
                    onBalanceCheck={handleBalanceCheck}
                    onCharge={setChargeCard}
                    onEnroll={(c) => navigate(`/enrollments?liveCardId=${c.id}`)}
                    onGenerateImage={(c) => setImageCard(c)}
                    isEnrolled={enrolledCardIds.has(card.id)}
                  />
                </div>

                <button
                  type="button"
                  onClick={() => setMailOrderCard(card)}
                  onMouseDown={(event) => event.stopPropagation()}
                  className="self-center rounded border border-accent/50 px-2 py-2 text-[11px] font-bold text-accent hover:bg-accent/10"
                  title="Bu kart için HTML ödeme formu önizlemesi aç"
                >
                  Formu oluştur
                </button>

                {/* DEAD sekmede Sil butonu */}
                {isDead && activeTab === 'dead' && (
                  <button
                    type="button"
                    onClick={() => handleDelete(card)}
                    className="px-2 text-xs rounded text-dead hover:text-white hover:bg-dead/30"
                    title="Bu DEAD kartı sil"
                  >
                    🗑️
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* PAGINATION */}
      {totalPages > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-4 mt-4 border-t border-border">
          <div className="text-xs text-gray-500">
            {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)} / {total}
          </div>

          <div className="flex items-center gap-1">
            <button
              onClick={() => goToPage(0)}
              disabled={page === 0}
              className="px-2 py-1 text-xs bg-[#333] hover:bg-[#444] disabled:opacity-30 rounded text-white"
            >
              ⏮
            </button>
            <button
              onClick={() => goToPage(page - 1)}
              disabled={page === 0}
              className="px-3 py-1 text-xs bg-[#333] hover:bg-[#444] disabled:opacity-30 rounded text-white"
            >
              ◀
            </button>

            <div className="flex items-center gap-1 mx-2">
              <input
                type="text"
                value={pageInput}
                onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ''))}
                onKeyDown={(e) => { if (e.key === 'Enter') onPageInputSubmit(); }}
                onBlur={onPageInputSubmit}
                className="w-12 px-2 py-1 text-xs text-center border rounded outline-none bg-bg-input border-border focus:border-accent"
              />
              <span className="text-xs text-gray-500">/ {totalPages}</span>
            </div>

            <button
              onClick={() => goToPage(page + 1)}
              disabled={page >= totalPages - 1}
              className="px-3 py-1 text-xs bg-[#333] hover:bg-[#444] disabled:opacity-30 rounded text-white"
            >
              ▶
            </button>
            <button
              onClick={() => goToPage(totalPages - 1)}
              disabled={page >= totalPages - 1}
              className="px-2 py-1 text-xs bg-[#333] hover:bg-[#444] disabled:opacity-30 rounded text-white"
            >
              ⏭
            </button>
          </div>

          <div className="flex items-center gap-1 text-xs">
            <span className="text-gray-500">Git:</span>
            {[1, 5, 10, 20, 50].map((step) => (
              <button
                key={step}
                onClick={() => goToPage(Math.min(step - 1, totalPages - 1))}
                className="px-2 py-1 bg-[#222] hover:bg-[#333] rounded text-gray-400 hover:text-white"
              >
                {step}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* DETAIL MODAL */}
      {detailLoadError && (
        <div className="p-3 mb-3 text-xs border rounded bg-dead/10 border-dead text-dead">
          {detailLoadError}
        </div>
      )}
      {currentCard && (
        <CardDetailModal
          card={currentCard}
          favorites={safeFavorites}
          onClose={() => {
            setCurrentCard(null);
            if (searchParams.has('cardId')) {
              const nextParams = new URLSearchParams(searchParams);
              nextParams.delete('cardId');
              setSearchParams(nextParams, { replace: true });
            }
          }}
          onFavUpdate={loadCards}
          onCardUpdated={(patch) => updateCardInList(currentCard.id, patch)}
        />
      )}

      {mailOrderCard && (
        <MailOrderFormModal
          card={mailOrderCard}
          onClose={() => setMailOrderCard(null)}
        />
      )}

      {/* IMAGE MODAL */}
      {imageCard && (
        <CardImageModal
          cardId={imageCard.id}
          onClose={() => setImageCard(null)}
        />
      )}

      {/* IMAGE ARCHIVE MODAL */}
      {showImageArchive && (
        <CardImageArchiveModal onClose={() => setShowImageArchive(false)} />
      )}

      {/* CHARGE MODAL */}
      {chargeCard && (
        <ChargeModal
          card={chargeCard}
          onClose={() => setChargeCard(null)}
          onSuccess={loadCards}
        />
      )}
    </div>
  );
}
