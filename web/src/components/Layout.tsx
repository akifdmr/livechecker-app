import { useEffect, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { api, authApi } from '../api';
import { useAuthStore } from '../stores/authStore';

const userLinks = [
  { to: '/dashboard', label: 'Dashboard' },
  { to: '/profile', label: 'Hesabım' },
  { to: '/credits', label: 'Kredi yükle' },
  { to: '/ledger', label: 'Kredi defterim' },
  { to: '/messages', label: 'Mesajlar' },
  { to: '/cards', label: 'Kartlar' },
  { to: '/bin', label: 'BIN Ara' },
  { to: '/check', label: 'Kontrol' },
  { to: '/import', label: 'İçe Aktar' },
  { to: '/processor-dumps', label: 'Processor Dump' },
  { to: '/favs', label: 'Favoriler' },
  { to: '/processors', label: 'Processors' },
];

const checkerLinks = [
  { to: '/profile', label: 'Hesabım' },
  { to: '/credits', label: 'Kredi yükle' },
  { to: '/messages', label: 'Mesajlar' },
  { to: '/subscriptions', label: 'Abonelik check' },
  { to: '/bin', label: 'BIN Check' },
  { to: '/bin-history', label: 'Kontrol geçmişim' },
];

const adminLinks = [
  {
    label: '⚙️ Admin',
    isDropdown: true,
    children: [
      { to: '/admin', label: '📊 Sistem İstatistikleri' },
      { to: '/admin/users', label: '👥 Kullanıcılar' },
      { to: '/admin/charge-providers', label: '🎛️ Charge Provider Yönetimi' },  // ⭐ EKLE
      { to: '/admin/payments', label: '💳 Ödeme ayarları & krediler' },
      { to: '/provider-selection', label: '🎛️ Varsayılan POS Provider' },
      { to: '/roles', label: '🛡️ Roller & Aksiyonlar' },
      { to: '/bank-accounts', label: '🏦 Banka Hesapları' },
      { to: '/load-cards', label: '💳 Dolum Kartları' },
      { to: '/loads', label: '💰 Dolumlar' },
      { to: '/collections', label: '📥 Tahsilatlar' },
    ],
  },
];

type ProviderNavChild = { to: string; label: string; permission?: string; adminOnly?: boolean };

const providerLinks: Array<{ label: string; isDropdown: boolean; children: ProviderNavChild[] }> = [
  {
    label: '💳 Provider İşlemleri',
    isDropdown: true,
    children: [
      { to: '/pos', label: '💳 Multi-Provider POS', permission: 'payments.sale' },
      { to: '/enrollments', label: '🔗 Enrollments & Başvurular', permission: 'enrollments.view' },
      { to: '/provisions', label: '🔒 Provizyonlar', permission: 'payments.view' },
      { to: '/transactions', label: '📋 İşlem Geçmişi', adminOnly: true },
      { to: '/analytics/routing', label: '📊 BIN Analiz', adminOnly: true },
      { to: '/processor-routing', label: '⚙️ Processor Routing', adminOnly: true },
      { to: '/providers/summary', label: '📈 Provider Özet', adminOnly: true },
      { to: '/providers/transactions', label: '🔧 Void/Capture/Refund', adminOnly: true },
    ],
  },
];

export default function Layout() {
  const navigate = useNavigate();
  const { user, token, isAdmin, hasPermission, logout, updateUser } = useAuthStore();
  const [unreadMessages, setUnreadMessages] = useState(0);
  const [actionBans, setActionBans] = useState<{ action_key: string; reason?: string | null }[]>([]);
  const baseUserLinks = user?.role === 'admin'
    ? userLinks.filter((link) => !['/credits', '/ledger'].includes(link.to))
    : Number(user?.credits || 0) <= 0
      ? userLinks.filter((link) => ['/dashboard', '/profile', '/credits', '/ledger', '/messages'].includes(link.to))
      : user?.role === 'checker' ? checkerLinks : userLinks;
  useEffect(() => {
    if (!token) return;
    let active = true;
    const refreshSession = async () => {
      try {
        const currentUser = await authApi.me();
        if (active) updateUser(currentUser);
      } catch { /* API interceptor handles a revoked or expired session. */ }
    };
    refreshSession();
    const timer = window.setInterval(refreshSession, 60_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [token, updateUser]);

  useEffect(() => {
    if (!token) { setUnreadMessages(0); return; }
    let active = true;
    const refreshUnread = async () => {
      try {
        const { data } = await api.get('/messages/unread-count');
        if (active) setUnreadMessages(Number(data.unreadCount) || 0);
      } catch { /* Message badge is best-effort while the API reconnects. */ }
    };
    refreshUnread();
    const timer = window.setInterval(refreshUnread, 15000);
    return () => { active = false; window.clearInterval(timer); };
  }, [token]);

  useEffect(() => {
    if (!token || user?.role === 'admin') { setActionBans([]); return; }
    let active = true;
    const refreshBans = async () => {
      try {
        const { data } = await api.get('/auth/action-bans');
        if (active) setActionBans(data.bans || []);
      } catch { /* retain the last action restrictions during reconnects */ }
    };
    void refreshBans();
    const timer = window.setInterval(refreshBans, 5000);
    window.addEventListener('focus', refreshBans);
    return () => { active = false; window.clearInterval(timer); window.removeEventListener('focus', refreshBans); };
  }, [token, user?.role]);

  function handleLogout() {
    if (token === 'cookie-session') void authApi.logout().catch(() => {});
    logout();
    navigate('/login', { replace: true });
  }

  const linkClass = ({ isActive }: { isActive: boolean }) =>
    `block rounded-lg px-3 py-2 text-sm transition-colors ${
      isActive
        ? 'bg-accent/15 text-accent'
        : 'text-gray-400 hover:bg-white/5 hover:text-white'
    }`;

  const visibleUserLinks = hasPermission('payments.sale')
    ? [...baseUserLinks, { to: '/stripe-checkout', label: 'Stripe Checkout' }]
    : baseUserLinks;
  const finalUserLinks = visibleUserLinks.map((link) => link.to === '/messages' && isAdmin()
    ? { ...link, to: '/admin/messages' }
    : link);
  const visibleProviderLinks = providerLinks.map((group) => ({
    ...group,
    children: group.children.filter((child) => isAdmin()
      || (!child.adminOnly && (!child.permission || hasPermission(child.permission)))),
  })).filter((group) => group.children.length > 0);
  const canSeeProviderArea = isAdmin()
    || hasPermission('payments.view')
    || hasPermission('payments.sale')
    || hasPermission('enrollments.view');

  return (
    <div className="min-h-screen bg-[#090b10] text-white md:flex">
      <aside className="border-b border-white/10 bg-[#0d1017] p-4 md:min-h-screen md:w-64 md:border-b-0 md:border-r">
        <div className="flex items-center justify-between mb-5 md:block">
          <NavLink to="/dashboard" className="text-lg font-bold tracking-wide text-white">
            LiveChecker
          </NavLink>
          <span className="text-xs text-gray-500 md:mt-1 md:block">
            {user?.username || 'Hesap'}{user?.role !== 'admin' && ` · ${Number(user?.credits || 0).toFixed(2)} kredi`}
          </span>
        </div>

        <nav className="grid grid-cols-2 gap-1 sm:grid-cols-3 md:block md:space-y-1">
          {finalUserLinks.map((link) => (
            <NavLink key={link.to} to={link.to} className={linkClass}>
              {link.to === '/messages' || link.to === '/admin/messages' ? (
                <span className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2"><svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4 fill-none stroke-current" strokeWidth="1.8"><path strokeLinecap="round" strokeLinejoin="round" d="M7 8h10M7 12h6m-8 8 3.2-3H18a3 3 0 0 0 3-3V6a3 3 0 0 0-3-3H6a3 3 0 0 0-3 3v10a3 3 0 0 0 2 2.8V20Z" /></svg>{link.label}</span>
                  {unreadMessages > 0 && <span aria-label={`${unreadMessages} okunmamış mesaj`} className="min-w-5 rounded-full bg-red-500 px-1.5 py-0.5 text-center text-[10px] font-bold text-white">{unreadMessages > 99 ? '99+' : unreadMessages}</span>}
                </span>
              ) : link.label}
            </NavLink>
          ))}
        </nav>

        {canSeeProviderArea && (
          <>
            <p className="mb-2 mt-5 px-3 text-[10px] font-bold uppercase tracking-widest text-gray-600">
              Finans
            </p>
            <nav className="grid grid-cols-2 gap-1 sm:grid-cols-3 md:block md:space-y-1">
              {visibleProviderLinks.map((link) => (
                <div key={link.label}>
                  <p className="px-3 py-2 text-sm font-semibold text-gray-300">
                    {link.label}
                  </p>
                  {link.children.map((child) => (
                    <NavLink key={child.to} to={child.to} className={linkClass}>
                      {child.label}
                    </NavLink>
                  ))}
                </div>
              ))}
            </nav>

            <p className="mb-2 mt-5 px-3 text-[10px] font-bold uppercase tracking-widest text-gray-600">
              Yönetim
            </p>
            <nav className="grid grid-cols-2 gap-1 sm:grid-cols-3 md:block md:space-y-1">
              {isAdmin() && adminLinks.map((link) => (
                <div key={link.label}>
                  <p className="px-3 py-2 text-sm font-semibold text-gray-300">
                    {link.label}
                  </p>
                  {link.children.map((child) => (
                    <NavLink key={child.to} to={child.to} className={linkClass}>
                      {child.label}
                    </NavLink>
                  ))}
                </div>
              ))}
            </nav>
          </>
        )}

        <button
          type="button"
          onClick={handleLogout}
          className="px-3 py-2 mt-5 text-sm text-gray-400 transition-colors rounded-lg hover:bg-red-500/10 hover:text-red-300"
        >
          Çıkış yap
        </button>
      </aside>

      <main className="flex-1 min-w-0 p-4 sm:p-6 lg:p-8">
        {actionBans.length > 0 && <section role="status" className="mb-4 rounded-lg border border-amber-400/30 bg-amber-500/10 p-3">
          <div className="text-sm font-semibold text-amber-200">Hesabınızda işlem kısıtları var</div>
          <div className="mt-1 flex flex-wrap gap-2">{actionBans.map((ban) => <span key={ban.action_key} className="rounded bg-black/20 px-2 py-1 text-xs text-amber-100">{ban.action_key}{ban.reason ? ` · ${ban.reason}` : ''}</span>)}</div>
        </section>}
        <Outlet />
      </main>
    </div>
  );
}
