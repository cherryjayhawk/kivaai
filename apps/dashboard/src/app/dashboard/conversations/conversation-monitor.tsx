'use client';

import { organizationFetch } from '@/lib/organization-api-client';
import { useEffect, useRef, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
import { exportTranscript } from './actions';
import { ReplyComposer } from '@/components/organizations/reply-composer';
import { gooeyToast } from '@/components/ui/goey-toaster';
import { allowed, useOrganization } from '@/components/organizations/organization-context';

const CONVERSATION_PAGE_SIZE = 25;
const MESSAGE_PAGE_SIZE = 50;
const supportCaseTypeLabel: Record<string, string> = {
  general: 'Bantuan umum',
  complaint: 'Komplain',
  return_refund: 'Retur / refund',
  order_issue: 'Masalah pesanan',
  privacy_request: 'Permintaan privasi',
};

function mergeConversations(current: any[], incoming: any[]) {
  const byId = new Map(current.map((conversation) => [conversation.id, conversation]));
  for (const conversation of incoming) byId.set(conversation.id, conversation);
  return [...byId.values()].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

function mergeMessages(current: any[], incoming: any[]) {
  const byId = new Map(current.map((message) => [message.id, message]));
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => {
    const timeOrder = Date.parse(a.created_at) - Date.parse(b.created_at);
    return timeOrder || String(a.id).localeCompare(String(b.id));
  });
}

export function ConversationMonitor({ tenantId, search }: { tenantId: string, search?: string }) {
  const [conversations, setConversations] = useState<any[]>([]);
  const [activeSession, setActiveSession] = useState<string | null>(null);
  const [messages, setMessages] = useState<any[]>([]);
  const [filter, setFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [conversationLoadError, setConversationLoadError] = useState<string | null>(null);
  const [messageLoadError, setMessageLoadError] = useState<string | null>(null);
  const [loadingMoreConversations, setLoadingMoreConversations] = useState(false);
  const [conversationPage, setConversationPage] = useState(1);
  const [hasMoreConversations, setHasMoreConversations] = useState(true);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [searchInput, setSearchInput] = useState(search || '');
  const [unreadSupportCount, setUnreadSupportCount] = useState<number | null>(null);
  const [activeSupportCase, setActiveSupportCase] = useState<any | null>(null);
  const [caseResolutionNote, setCaseResolutionNote] = useState('');
  const [updatingCase, setUpdatingCase] = useState(false);
  const conversationListRef = useRef<HTMLDivElement>(null);
  const messageListRef = useRef<HTMLDivElement>(null);
  const loadingMoreConversationsRef = useRef(false);
  const loadingOlderMessagesRef = useRef(false);
  const activeSessionRef = useRef(activeSession);
  activeSessionRef.current = activeSession;
  const organization = useOrganization();
  const canHandleCases = allowed(organization, 'conversations.reply');

  const supabase = createClient();
  const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const params = new URLSearchParams(searchParams?.toString() || '');
    const query = searchInput.trim();
    if (query) {
      params.set('search', query);
    } else {
      params.delete('search');
    }
    const queryString = params.toString();
    router.push(queryString ? `${pathname}?${queryString}` : pathname);
  };

  useEffect(() => {
    setSearchInput(search || '');
  }, [search]);

  // Fetch initial conversations
  const fetchConversations = async ({ page = 1, append = false, preserveLoaded = false }: { page?: number; append?: boolean; preserveLoaded?: boolean } = {}) => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;
      
      const params = new URLSearchParams({ status: filter, page: String(page), limit: String(CONVERSATION_PAGE_SIZE) });
      if (search) {
        params.set('search', search);
      }
      const url = `${apiUrl}/v1/dashboard/conversations?${params.toString()}`;
      
      const res = await organizationFetch(url, {
        headers: { Authorization: `Bearer ${token}` }
      });
      
      if (!res.ok) throw new Error(`Conversations API returned ${res.status}`);
      const data = await res.json();
      if (!Array.isArray(data?.conversations) || !Number.isFinite(data?.pagination?.totalPages) || !Number.isFinite(data?.supportSummary?.unread)) {
        throw new Error('Conversations response is incomplete');
      }
      const received = data.conversations;
      if (append || preserveLoaded) {
        setConversations((current) => mergeConversations(current, received));
      } else {
        setConversations(received);
      }
      if (append) setConversationPage(page);
      if (!preserveLoaded || append) {
        setHasMoreConversations(page < data.pagination.totalPages);
      } else {
        setHasMoreConversations(conversationPage < data.pagination.totalPages);
      }
      setUnreadSupportCount(data.supportSummary.unread);
      setConversationLoadError(null);
    } catch (err) {
      console.error('Failed to fetch conversations:', err);
      setConversationLoadError('Daftar percakapan belum dapat diperbarui. Angka antrean dan data sebelumnya dipertahankan.');
    } finally {
      setLoading(false);
    }
  };

  // Fetch messages for active session
  const fetchMessages = async (sessionId: string, options: { before?: { created_at: string; id: string }; reset?: boolean } = {}): Promise<boolean> => {
    const list = messageListRef.current;
    const shouldFollowLatest = options.reset || !list || list.scrollHeight - list.scrollTop - list.clientHeight < 100;
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;
      
      const params = new URLSearchParams({ limit: String(MESSAGE_PAGE_SIZE) });
      if (options.before) {
        params.set('before', options.before.created_at);
        params.set('beforeId', options.before.id);
      }
      const res = await organizationFetch(`${apiUrl}/v1/dashboard/conversations/${encodeURIComponent(sessionId)}/messages?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      
      if (!res.ok) throw new Error(`Messages API returned ${res.status}`);
      const data = await res.json();
      if (!Array.isArray(data?.messages)) throw new Error('Messages response is incomplete');
      if (activeSessionRef.current !== sessionId) return false;
      const received = data.messages;
      if (options.before) {
        setMessages((current) => mergeMessages(received, current));
      } else if (options.reset) {
        setMessages(received);
      } else {
        setMessages((current) => mergeMessages(current, received));
      }
      if (options.before || options.reset) {
        setHasMoreMessages(Boolean(data.pagination?.hasMore));
      }
      setActiveSupportCase(data.session?.support_case || null);
      if (options.reset) setCaseResolutionNote(data.session?.support_case?.resolution_note || '');
      setMessageLoadError(null);
      if (!options.before && shouldFollowLatest) {
        requestAnimationFrame(() => {
          const currentList = messageListRef.current;
          if (currentList) currentList.scrollTop = currentList.scrollHeight;
        });
      }
      return true;
    } catch (err) {
      console.error('Failed to fetch messages:', err);
      if (activeSessionRef.current === sessionId) {
        setMessageLoadError('Pesan belum dapat dimuat atau diperbarui. Riwayat yang sudah tampil tetap dipertahankan.');
      }
    }
    return false;
  };

  const loadMoreConversations = async () => {
    if (loadingMoreConversationsRef.current || !hasMoreConversations || loading) return;
    loadingMoreConversationsRef.current = true;
    setLoadingMoreConversations(true);
    try {
      await fetchConversations({ page: conversationPage + 1, append: true });
    } finally {
      loadingMoreConversationsRef.current = false;
      setLoadingMoreConversations(false);
    }
  };

  const loadOlderMessages = async () => {
    if (!activeSession || loadingOlderMessagesRef.current || !hasMoreMessages || messages.length === 0) return;
    const oldest = messages[0];
    const list = messageListRef.current;
    if (!oldest?.id || !oldest?.created_at || !list) return;

    loadingOlderMessagesRef.current = true;
    setLoadingOlderMessages(true);
    const previousHeight = list.scrollHeight;
    const previousTop = list.scrollTop;
    try {
      const loaded = await fetchMessages(activeSession, { before: { created_at: oldest.created_at, id: oldest.id } });
      if (!loaded || activeSessionRef.current !== activeSession) return;
      requestAnimationFrame(() => {
        const currentList = messageListRef.current;
        if (currentList && activeSessionRef.current === activeSession) {
          currentList.scrollTop = previousTop + currentList.scrollHeight - previousHeight;
        }
      });
    } finally {
      if (activeSessionRef.current === activeSession) {
        loadingOlderMessagesRef.current = false;
        setLoadingOlderMessages(false);
      }
    }
  };

  const updateSupportCase = async (update: { status?: 'in_progress' | 'resolved'; identityVerified?: boolean; resolutionNote?: string }) => {
    if (!activeSession) return;
    setUpdatingCase(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await organizationFetch(`${apiUrl}/v1/dashboard/conversations/${encodeURIComponent(activeSession)}/support-case`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${session?.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(update),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gagal memperbarui kasus CS.');
      setActiveSupportCase(data.supportCase);
      setCaseResolutionNote(data.supportCase?.resolution_note || caseResolutionNote);
      await fetchConversations({ page: 1, preserveLoaded: true });
      gooeyToast.success(update.identityVerified !== undefined
        ? update.identityVerified ? 'Verifikasi identitas dicatat' : 'Verifikasi identitas dibatalkan'
        : update.status === 'resolved' ? 'Kasus CS diselesaikan' : 'Kasus CS mulai ditangani');
    } catch (err) {
      gooeyToast.error(err instanceof Error ? err.message : 'Gagal memperbarui kasus CS.');
    } finally {
      setUpdatingCase(false);
    }
  };

  useEffect(() => {
    setLoading(true);
    setConversations([]);
    setActiveSession(null);
    setMessages([]);
    setConversationPage(1);
    setHasMoreConversations(true);
    if (conversationListRef.current) conversationListRef.current.scrollTop = 0;
    void fetchConversations({ page: 1 });
  }, [filter, search]);

  useEffect(() => {
    if (activeSession) {
      setMessages([]);
      setMessageLoadError(null);
      setHasMoreMessages(false);
      setActiveSupportCase(null);
      loadingOlderMessagesRef.current = false;
      void fetchMessages(activeSession, { reset: true });
    } else {
      setMessages([]);
      setHasMoreMessages(false);
      setActiveSupportCase(null);
    }
  }, [activeSession]);

  // Poll through the permission-checked API; never expose a direct DB channel.
  useEffect(() => {
    if (!tenantId) return;

    let stopped=false; let timer:ReturnType<typeof setTimeout>;
    const tick=async()=>{await fetchConversations({ page: 1, preserveLoaded: true });if(activeSession)await fetchMessages(activeSession);if(!stopped)timer=setTimeout(tick,3000);};
    timer=setTimeout(tick,3000);
    return ()=>{stopped=true;clearTimeout(timer);};
  }, [tenantId, activeSession, filter, search, conversationPage]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-hidden">
      {conversationLoadError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
          <span>{conversationLoadError}</span>
          <button onClick={() => void fetchConversations({ page: 1, preserveLoaded: true })} className="font-medium underline underline-offset-4">Coba lagi</button>
        </div>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-lg border border-border bg-card">
      {/* Sidebar / List */}
      <div className="flex min-h-0 min-w-0 w-1/3 flex-col border-r border-border">
        <div className="flex flex-col gap-3 border-b border-border p-4">
          <form onSubmit={handleSearch} className="flex gap-2">
            <input 
              type="text" 
              placeholder="Cari nama atau pesan..." 
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              className="min-w-0 flex-1 rounded-md border border-input bg-background px-3 py-1.5 text-sm text-foreground placeholder:text-muted-foreground"
            />
            <button type="submit" className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground hover:bg-[#e00b41]">Cari</button>
          </form>
          <div className="flex flex-wrap gap-2">
          {['all', 'active', 'handoff', 'closed'].map(status => (
            <button
              key={status}
              onClick={() => { setFilter(status); setLoading(true); }}
              className={`px-3 py-1 rounded-full text-xs font-medium capitalize ${
                filter === status 
                  ? 'bg-accent text-accent-foreground' 
                  : 'bg-secondary text-secondary-foreground'
              }`}
            >
              <span>{status === 'active' ? 'Aktif' : status === 'handoff' ? 'Perlu CS' : status === 'closed' ? 'CS selesai' : 'Semua'}</span>
              {status === 'handoff' && unreadSupportCount === null && <span className="ml-1 rounded-full bg-gray-500 px-1.5 text-[10px] text-white" aria-label="Jumlah tiket belum tersedia">…</span>}
              {status === 'handoff' && unreadSupportCount !== null && unreadSupportCount > 0 && <span className="ml-1 rounded-full bg-red-600 px-1.5 text-[10px] text-white">{unreadSupportCount}</span>}
            </button>
          ))}
        </div>
        </div>
        
        <div
          ref={conversationListRef}
          onScroll={(event) => {
            const list = event.currentTarget;
            if (list.scrollHeight - list.scrollTop - list.clientHeight < 140) void loadMoreConversations();
          }}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2"
        >
          {loading ? (
                <p className="mt-4 text-center text-sm text-muted-foreground">Memuat...</p>
          ) : conversations.length === 0 ? (
            <p className="mt-4 text-center text-sm text-muted-foreground">{conversationLoadError ? 'Percakapan belum dapat dimuat' : 'Tidak ada percakapan'}</p>
          ) : (
            conversations.map(conv => (
              <div 
                key={conv.id}
                onClick={() => setActiveSession(conv.id)}
                className={`p-3 mb-2 rounded-lg cursor-pointer border ${
                  activeSession === conv.id 
                    ? 'border-primary/40 bg-accent/60' 
                    : 'border-transparent hover:bg-muted'
                }`}
              >
                <div className="flex justify-between items-start mb-1">
                  <h4 className="truncate text-sm font-semibold text-foreground">
                    {conv.contact?.name || conv.fingerprint || 'Anonim'}
                  </h4>
                  <span className="text-xs text-muted-foreground">
                    {conv.last_message_at ? new Date(conv.last_message_at).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'}) : ''}
                  </span>
                </div>
                <p className="truncate text-xs text-muted-foreground">
                  {conv.latest_message || 'Belum ada pesan'}
                </p>
                {conv.support_case && <div className="mt-2 flex items-center gap-2">
                  <span className="rounded-full bg-accent px-2 py-0.5 text-[10px] text-accent-foreground">
                    {supportCaseTypeLabel[conv.support_case.case_type] || supportCaseTypeLabel.general}
                  </span>
                  <span className={`rounded-full px-2 py-0.5 text-[10px] ${conv.support_case.status === 'resolved' || conv.support_case.status === 'closed' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'}`}>
                    {conv.support_case.status === 'new' ? 'Baru' : conv.support_case.status === 'in_progress' ? 'Ditangani' : conv.support_case.status === 'waiting_customer' ? 'Menunggu pembeli' : conv.support_case.status === 'waiting_merchant' ? 'Perlu balasan' : 'Selesai'}
                  </span>
                  {!conv.support_case.read_at && conv.support_case.status !== 'resolved' && conv.support_case.status !== 'closed' && <span className="h-2 w-2 rounded-full bg-red-600" aria-label="Belum dibaca" />}
                </div>}
              </div>
            ))
          )}
          {loadingMoreConversations && <p className="py-3 text-center text-xs text-gray-500">Memuat percakapan lainnya...</p>}
        </div>
      </div>

      {/* Main Content / Chat History */}
      <div className="flex min-h-0 min-w-0 w-2/3 flex-col bg-muted">
        {activeSession ? (
          <>
          <div className="flex items-center justify-between border-b border-border bg-card p-4">
            <div>
              <h3 className="text-sm font-semibold text-foreground">Detail Percakapan</h3>
              {activeSupportCase && <p className="mt-1 max-w-3xl text-xs text-amber-700 dark:text-amber-300">
                {supportCaseTypeLabel[activeSupportCase.case_type] || supportCaseTypeLabel.general} · {activeSupportCase.status === 'new' ? 'Baru' : activeSupportCase.status === 'in_progress' ? 'Sedang ditangani' : activeSupportCase.status === 'waiting_customer' ? 'Menunggu pembeli' : activeSupportCase.status === 'waiting_merchant' ? 'Menunggu merchant' : 'Selesai'}{activeSupportCase.order_reference ? ` · Pesanan ${activeSupportCase.order_reference}` : ''} · {activeSupportCase.reason}
              </p>}
            </div>
            <div className="flex items-center gap-2">
            {canHandleCases && activeSupportCase && activeSupportCase.status !== 'resolved' && activeSupportCase.status !== 'closed' && <>
              {activeSupportCase.status !== 'in_progress' && <button disabled={updatingCase} onClick={() => void updateSupportCase({ status: 'in_progress' })} className="rounded-md border border-gray-300 px-3 py-1.5 text-sm disabled:opacity-50">Mulai menangani</button>}
            </>}
            <button
              onClick={async () => {
                try {
                  const csv = await exportTranscript(activeSession);
                  const blob = new Blob([csv], { type: 'text/csv' });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = `transcript-${activeSession}.csv`;
                  document.body.appendChild(a);
                  a.click();
                  a.remove();
                  gooeyToast.success('Transkrip berhasil diunduh');
                } catch (err) {
                  gooeyToast.error('Gagal mengunduh transkrip');
                }
              }}
              className="rounded-md border border-border bg-card px-3 py-1.5 text-sm text-foreground hover:bg-muted"
            >
              Export
            </button>
            </div>
          </div>
          {activeSupportCase?.case_type === 'privacy_request' && activeSupportCase.status !== 'resolved' && activeSupportCase.status !== 'closed' && (
            <div className="border-b border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
              <p className="font-semibold">Permintaan data pribadi</p>
              <p className="mt-1">Verifikasi pemohon melalui email atau nomor yang sudah tercatat sebelum mengekspor, mengubah, atau menghapus data. Jangan menghapus bukti transaksi yang wajib disimpan.</p>
              {canHandleCases && activeSupportCase.status !== 'new' && (
                <label className="mt-2 flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={Boolean(activeSupportCase.identity_verified_at)}
                    disabled={updatingCase}
                    onChange={(event) => void updateSupportCase({ identityVerified: event.currentTarget.checked })}
                  />
                  Saya sudah memverifikasi identitas pemohon melalui kontak yang tercatat
                </label>
              )}
            </div>
          )}
          <div
            ref={messageListRef}
            onScroll={(event) => {
              if (event.currentTarget.scrollTop < 100) void loadOlderMessages();
            }}
            aria-busy={loadingOlderMessages}
            className="relative min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4"
          >
            {messageLoadError && (
              <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
                {messageLoadError}{' '}
                <button onClick={() => void fetchMessages(activeSession, { reset: true })} className="font-semibold underline underline-offset-2">Coba lagi</button>
              </div>
            )}
            {loadingOlderMessages && <div className="pointer-events-none absolute left-1/2 top-2 z-10 -translate-x-1/2 rounded-full border border-gray-200 bg-white/95 px-3 py-1 text-xs text-gray-500 shadow-sm dark:border-gray-700 dark:bg-gray-800/95">Memuat pesan sebelumnya...</div>}
            {messages.length === 0 ? (
              <p className="text-center text-sm text-gray-500 mt-10">{messageLoadError ? 'Pesan belum tersedia' : 'Memuat pesan atau tidak ada pesan...'}</p>
            ) : (
              messages.map(msg => (
                msg.role === 'system' ? (
                  <div key={msg.id} className="flex justify-center">
                    <div className="max-w-[86%] rounded-full bg-gray-100 px-3 py-1.5 text-center text-xs leading-5 text-gray-600 dark:bg-gray-800 dark:text-gray-300">
                      {msg.content}
                    </div>
                  </div>
                ) : (
                  <div key={msg.id} className={`flex ${msg.role === 'user' ? 'justify-start' : 'justify-end'}`}>
                    <div className={`max-w-[70%] rounded-lg p-3 ${
                      msg.role === 'user'
                        ? 'bg-white dark:bg-gray-800 text-gray-900 dark:text-white border border-gray-200 dark:border-gray-700'
                        : 'bg-primary text-primary-foreground'
                    }`}>
                      <p className="text-sm whitespace-pre-wrap">{msg.content}</p>
                      <p className={`mt-1 text-right text-[10px] ${msg.role === 'user' ? 'text-muted-foreground' : 'text-white/80'}`}>
                        {new Date(msg.created_at).toLocaleTimeString()}
                      </p>
                    </div>
                  </div>
                )
              ))
            )}
          </div>
          {activeSupportCase?.status === 'resolved' || activeSupportCase?.status === 'closed' ? (
            <div className="border-t bg-white p-4 text-sm text-gray-600 dark:bg-gray-800 dark:text-gray-300">
              Kasus ini sudah selesai. Jika pembeli mengirim pesan lagi, kasus akan masuk kembali ke antrean CS.
              {activeSupportCase.resolution_note && <p className="mt-2 text-xs"><span className="font-semibold">Catatan penyelesaian internal:</span> {activeSupportCase.resolution_note}</p>}
            </div>
          ) : activeSupportCase?.status === 'new' ? (
            <div className="border-t bg-white p-4 text-sm text-gray-600 dark:bg-gray-800 dark:text-gray-300">
              Kiva tetap membantu pembeli sampai Anda menekan “Mulai menangani”. Setelah itu, balasan pembeli masuk ke antrean CS.
            </div>
          ) : !activeSupportCase ? (
            <div className="border-t bg-white p-4 text-sm text-gray-600 dark:bg-gray-800 dark:text-gray-300">
              Belum ada kasus CS untuk percakapan ini. Balasan AI tetap aktif sampai pembeli meminta bantuan CS dan Anda menekan “Mulai menangani”.
            </div>
          ) : (
            <div className="border-t bg-white p-4 dark:bg-gray-800">
              <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-end">
                <label className="min-w-0 flex-1 text-xs font-medium text-gray-700 dark:text-gray-200">
                  Catatan penyelesaian internal
                  <textarea
                    value={caseResolutionNote}
                    onChange={(event) => setCaseResolutionNote(event.target.value)}
                    maxLength={2000}
                    rows={2}
                    placeholder="Ringkas tindakan atau hasil penanganan untuk arsip merchant"
                    className="mt-1 w-full resize-y rounded-md border border-gray-300 bg-white px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-900"
                  />
                </label>
                {canHandleCases && activeSupportCase.status !== 'resolved' && activeSupportCase.status !== 'closed' && (
                  <button
                    disabled={updatingCase || !caseResolutionNote.trim() || (activeSupportCase.case_type === 'privacy_request' && !activeSupportCase.identity_verified_at)}
                    onClick={() => void updateSupportCase({ status: 'resolved', resolutionNote: caseResolutionNote })}
                    className="rounded-md bg-emerald-600 px-3 py-2 text-sm text-white disabled:opacity-50"
                  >
                    Selesaikan kasus
                  </button>
                )}
              </div>
              <ReplyComposer sessionId={activeSession} onSent={()=>void fetchMessages(activeSession)}/>
            </div>
          )}
          </>
        ) : (
          <div className="flex-1 flex items-center justify-center">
            <p className="text-gray-500 dark:text-gray-400">Pilih percakapan untuk melihat detail</p>
          </div>
        )}
      </div>
      </div>
    </div>
  );
}
