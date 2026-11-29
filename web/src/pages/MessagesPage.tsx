import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HubConnectionBuilder, LogLevel, type HubConnection } from '@microsoft/signalr';
import { api } from '../api';
import { useAuthStore } from '../stores/authStore';

type Conversation = {
  user_id: number;
  username: string;
  last_message?: string;
  last_message_at?: string;
  last_sender_role?: string;
  unread_count?: number;
};
type Message = { id: number; user_id: number; sender_id: number; sender_role: string; sender_username?: string; body: string; created_at: string };
type CreditRequestNotice = { id: number; user_id: number; username: string; requested_amount: number | string; message?: string | null; created_at: string; payment_status?: string | null; currency?: string | null };

export default function MessagesPage() {
  const user = useAuthStore((state) => state.user);
  const isAdmin = user?.role === 'admin';
  const userId = Number(user?.id);
  const [connection, setConnection] = useState<HubConnection | null>(null);
  const [connected, setConnected] = useState(false);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [creditRequests, setCreditRequests] = useState<CreditRequestNotice[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState('');
  const [conversationQuery, setConversationQuery] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [error, setError] = useState('');

  const refreshConversations = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const { data } = await api.get('/messages/conversations');
      const items: Conversation[] = data.conversations || [];
      setConversations(items);
      setSelectedId((current) => current ?? items[0]?.user_id ?? null);
    } catch (e: any) { setError(e.response?.data?.error || 'Konuşmalar alınamadı'); }
  }, [isAdmin]);

  const refreshMessages = useCallback(async (threadUserId: number) => {
    try {
      const { data } = await api.get('/messages', { params: { userId: threadUserId } });
      setMessages(data.messages || []);
    } catch (e: any) { setError(e.response?.data?.error || 'Mesajlar alınamadı'); }
  }, []);

  const refreshCreditRequests = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const { data } = await api.get('/admin/credit-requests');
      setCreditRequests(data.requests || []);
    } catch (e: any) { setError(e.response?.data?.error || 'Bakiye talepleri alınamadı'); }
  }, [isAdmin]);

  useEffect(() => { void refreshConversations(); }, [refreshConversations]);
  useEffect(() => {
    if (!isAdmin) return;
    const timer = window.setInterval(() => { void refreshConversations(); }, 15000);
    return () => window.clearInterval(timer);
  }, [isAdmin, refreshConversations]);
  useEffect(() => {
    if (!isAdmin) return;
    void refreshCreditRequests();
    const timer = window.setInterval(() => { void refreshCreditRequests(); }, 15000);
    return () => window.clearInterval(timer);
  }, [isAdmin, refreshCreditRequests]);

  useEffect(() => {
    if (!isAdmin && Number.isSafeInteger(userId) && userId > 0) setSelectedId(userId);
  }, [isAdmin, userId]);

  useEffect(() => {
    if (selectedId) {
      void refreshMessages(selectedId);
      if (isAdmin) void refreshConversations();
    } else setMessages([]);
  }, [selectedId, isAdmin, refreshMessages, refreshConversations]);

  useEffect(() => {
    let disposed = false;
    const configuredHubUrl = import.meta.env.VITE_SIGNALR_URL?.replace(/\/+$/, '');
    const hubUrl = configuredHubUrl
      ? (configuredHubUrl.endsWith('/hubs/messages') ? configuredHubUrl : `${configuredHubUrl}/hubs/messages`)
      : `${window.location.origin}/hubs/messages`;
    const hub = new HubConnectionBuilder().withUrl(hubUrl, {
      accessTokenFactory: async () => {
        if (useAuthStore.getState().token === 'cookie-session') {
          const { data } = await api.post('/auth/signalr-token');
          return data.token;
        }
        return useAuthStore.getState().token || '';
      },
    }).withAutomaticReconnect().configureLogging(LogLevel.Warning).build();
    hub.on('ReceiveMessage', (incoming: Message) => {
      if (disposed) return;
      const threadId = Number(incoming.user_id);
      if (threadId === selectedIdRef.current) void refreshMessages(threadId);
      if (isAdmin) void refreshConversations();
    });
    hub.onreconnecting(() => setConnected(false));
    hub.onreconnected(() => setConnected(true));
    hub.start().then(() => { if (!disposed) { setConnection(hub); setConnected(true); } })
      .catch(() => { if (!disposed) { setError('Mesaj bağlantısı kurulamadı. SignalR servisini kontrol edin.'); setConnected(false); } });
    return () => { disposed = true; setConnection(null); setConnected(false); void hub.stop(); };
  }, [isAdmin, refreshConversations, refreshMessages]);

  const selected = useMemo(() => conversations.find((item) => item.user_id === selectedId), [conversations, selectedId]);
  const visibleConversations = useMemo(() => {
    const query = conversationQuery.trim().toLocaleLowerCase('tr-TR');
    return conversations.filter((item) => {
      if (unreadOnly && Number(item.unread_count) < 1) return false;
      if (!query) return true;
      return `${item.username} ${item.last_message || ''}`.toLocaleLowerCase('tr-TR').includes(query);
    });
  }, [conversationQuery, conversations, unreadOnly]);
  const totalUnread = conversations.reduce((count, item) => count + Number(item.unread_count || 0), 0);

  async function send(event: React.FormEvent) {
    event.preventDefault();
    if (!connection || !selectedId || !draft.trim()) return;
    setError('');
    try {
      await connection.invoke('SendMessage', isAdmin ? selectedId : null, draft.trim());
      setDraft('');
    } catch (e: any) { setError(e.message || 'Mesaj gönderilemedi'); }
  }

  return <div className="mx-auto max-w-7xl space-y-4">
    <header className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/[0.03] p-4">
      <div>
        <h1 className="text-2xl font-bold">{isAdmin ? 'Destek Gelen Kutusu' : 'Destek Ekibiyle Mesajlaşma'}</h1>
        <p className="mt-1 text-sm text-gray-400">{isAdmin ? 'Kullanıcı konuşmalarını tek panelden yönetin ve yanıtlayın.' : 'Destek ekibine özel mesaj gönderin; yanıt geldiğinde mesaj ikonunda bildirim görünür.'}</p>
      </div>
      <div className="flex items-center gap-2">
        {isAdmin && <span className="rounded-full bg-accent/10 px-3 py-1 text-xs text-accent">{conversations.length} kullanıcı · {totalUnread} okunmamış</span>}
        <span className={`rounded-full px-3 py-1 text-xs ${connected ? 'bg-green-500/15 text-green-300' : 'bg-amber-500/15 text-amber-300'}`}>{connected ? 'Gerçek zamanlı bağlı' : 'Bağlantı kuruluyor…'}</span>
      </div>
    </header>
    {error && <div role="alert" className="rounded border border-red-400/30 bg-red-500/10 p-3 text-sm">{error}</div>}
    {isAdmin && creditRequests.length > 0 && <section className="rounded-xl border border-amber-400/40 bg-amber-500/10 p-4">
      <div className="mb-3 flex items-center justify-between gap-3"><div><h2 className="font-bold text-amber-200">Yeni bakiye talebi bildirimleri</h2><p className="text-xs text-amber-100/70">{creditRequests.length} bekleyen talep · otomatik yenilenir</p></div><span className="rounded-full bg-amber-300 px-2.5 py-1 text-xs font-bold text-black">{creditRequests.length}</span></div>
      <div className="space-y-2">{creditRequests.slice(0, 5).map((request) => <button key={request.id} onClick={() => setSelectedId(request.user_id)} className="flex w-full flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300/20 bg-black/20 p-3 text-left hover:bg-black/30">
        <span><strong className="text-sm text-white">{request.username}</strong><span className="ml-2 text-xs text-amber-100">{Number(request.requested_amount).toFixed(2)} {request.currency || 'USD'}</span><span className="ml-2 text-[10px] text-gray-400">{new Date(request.created_at).toLocaleString('tr-TR')}</span><span className="mt-1 block whitespace-pre-wrap break-words text-sm text-gray-200">{request.message || 'Mesaj eklenmemiş.'}</span></span>
        <span className="text-xs font-semibold text-amber-200">Konuşmayı aç →</span>
      </button>)}</div>
    </section>}

    <div className={`grid min-h-[68vh] overflow-hidden rounded-xl border border-white/10 ${isAdmin ? 'md:grid-cols-[320px_1fr]' : 'md:grid-cols-1'}`}>
      {isAdmin && <aside className="flex min-h-[68vh] flex-col border-b border-white/10 bg-white/[0.02] md:border-b-0 md:border-r">
        <div className="space-y-3 border-b border-white/10 p-4">
          <div className="flex items-center justify-between"><h2 className="text-sm font-bold">Kullanıcılar</h2><button type="button" onClick={() => void refreshConversations()} className="text-xs text-accent hover:text-white">Yenile</button></div>
          <input value={conversationQuery} onChange={(event) => setConversationQuery(event.target.value)} placeholder="Kullanıcı veya mesaj ara" className="w-full rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-sm" />
          <label className="flex items-center gap-2 text-xs text-gray-400"><input type="checkbox" checked={unreadOnly} onChange={(event) => setUnreadOnly(event.target.checked)} />Yalnızca okunmamışlar ({totalUnread})</label>
        </div>
        <div className="flex-1 space-y-1 overflow-y-auto p-2">{visibleConversations.map((item) => <button key={item.user_id} onClick={() => setSelectedId(item.user_id)} className={`w-full rounded-lg p-3 text-left ${selectedId === item.user_id ? 'bg-accent/15 ring-1 ring-accent/30' : 'hover:bg-white/5'}`}>
          <div className="flex justify-between gap-2 text-sm"><strong>{item.username}</strong>{Number(item.unread_count) > 0 && <span className="rounded-full bg-red-500 px-2 text-xs font-bold text-white">{item.unread_count}</span>}</div>
          <div className="mt-1 truncate text-xs text-gray-400">{item.last_message || 'Konuşma'}</div>
          <div className="mt-1 text-[10px] text-gray-600">{item.last_message_at ? new Date(item.last_message_at).toLocaleString('tr-TR') : ''}</div>
        </button>)}
          {!visibleConversations.length && <p className="p-3 text-xs text-gray-500">{unreadOnly ? 'Okunmamış konuşma yok.' : 'Aramayla eşleşen konuşma yok.'}</p>}
        </div>
      </aside>}

      <section className="flex min-h-[68vh] min-w-0 flex-col">
        <div className="flex items-center justify-between border-b border-white/10 p-4 text-sm font-semibold">
          <span>{isAdmin ? selected?.username || 'Soldan kullanıcı seçin' : 'Destek ekibi'}</span>
          {!isAdmin && <span className="text-xs font-normal text-gray-500">Yanıtlar bu konuşmada kalır</span>}
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto p-4">{messages.map((message) => {
          const mine = Number(message.sender_id) === Number(user?.id);
          return <div key={message.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}><div className={`max-w-[85%] rounded-xl px-3 py-2 ${mine ? 'bg-accent/20' : 'bg-white/[0.06]'}`}>
            <div className="mb-1 text-[10px] text-gray-500">{message.sender_username || (message.sender_role === 'admin' ? 'Destek ekibi' : 'Kullanıcı')} · {new Date(message.created_at).toLocaleString('tr-TR')}</div>
            <p className="whitespace-pre-wrap break-words text-sm">{message.body}</p>
          </div></div>;
        })}{!messages.length && <p className="py-8 text-center text-sm text-gray-500">{isAdmin && !selectedId ? 'Görüntülemek için bir kullanıcı seçin.' : 'Henüz mesaj yok. Mesajınızı yazarak konuşmayı başlatın.'}</p>}</div>
        <form onSubmit={send} className="flex gap-2 border-t border-white/10 p-3">
          <input maxLength={2000} value={draft} onChange={(event) => setDraft(event.target.value)} disabled={!connected || (isAdmin && !selectedId)} placeholder={isAdmin && !selectedId ? 'Önce kullanıcı seçin…' : 'Mesajınızı yazın…'} className="min-w-0 flex-1 rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-sm disabled:opacity-50" />
          <button disabled={!connected || !selectedId || !draft.trim()} className="rounded-lg bg-accent px-4 py-2 text-sm font-bold text-black disabled:opacity-50">Gönder</button>
        </form>
      </section>
    </div>
  </div>;
}
