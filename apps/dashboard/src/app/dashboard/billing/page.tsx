import { organizationFetch } from '@/lib/organization-api';
import { createClient } from '@/lib/supabase/server';
import { PlanActions } from '@/components/dashboard/billing/plan-actions';
import { redirect } from 'next/navigation';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { LinkButton } from '@/components/ui/button';
import { CircleAlert } from 'lucide-react';

// 4 columns: Free, Starter, Pro, Enterprise
const AVAILABLE_PLANS = [
  {
    id: 'free',
    name: 'Free',
    price: 0,
    messages: 100,
    agentActions: 50,
    products: 20,
    documents: 5,
    features: ['Dukungan Komunitas'],
  },
  {
    id: 'starter',
    name: 'Starter',
    price: 299000,
    messages: 1000,
    agentActions: 500,
    products: 100,
    documents: 25,
    features: ['Dukungan Email'],
  },
  {
    id: 'pro',
    name: 'Pro',
    price: 899000,
    messages: 5000,
    agentActions: 2500,
    products: 500,
    documents: 100,
    features: ['Dukungan Prioritas', 'Custom Domain'],
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    price: 2499000,
    messages: 25000,
    agentActions: 10000,
    products: 2000,
    documents: 500,
    features: ['Dukungan 24/7', 'Account Manager Dedicated'],
  },
];

const getJakartaDateOrdinal = (date: Date) => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);

  return Date.UTC(value('year'), value('month') - 1, value('day'));
};

const getRemainingDays = (periodEnd: Date) =>
  Math.ceil(
    (getJakartaDateOrdinal(periodEnd) - getJakartaDateOrdinal(new Date())) /
      (24 * 60 * 60 * 1000),
  );

const isValidDate = (date: Date | null): date is Date =>
  date !== null && Number.isFinite(date.getTime());

export default async function BillingPage() {
  const supabase = await createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) redirect('/login');

  const token = session.access_token;
  const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';
  
  let billingData: {
    plan?: string | { id?: string; name?: string; priceIdr?: number };
    messages?: { used?: number; quota?: number };
    agentActions?: { used?: number; quota?: number };
    messages_used?: number;
    message_quota?: number;
    agent_actions_used?: number;
    agent_action_quota?: number;
    subscription?: {
      status?: string;
      cancel_at_period_end?: boolean;
      current_period_end?: string | null;
    } | null;
    subscription_status?: string;
    cancel_at_period_end?: boolean;
    usageDegraded?: boolean;
  } | null = null;

  let billingFailed = false;
  try {
    const res = await organizationFetch(`${apiUrl}/v1/dashboard/billing`, {
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      cache: 'no-store'
    });
    if (!res.ok) throw new Error(`Billing API returned ${res.status}`);
    const data = await res.json();
    const hasPlan = typeof data?.plan === 'string' || typeof data?.plan?.id === 'string';
    const hasMessages = Number.isFinite(data?.messages?.used) && Number.isFinite(data?.messages?.quota);
    const hasAgentActions = Number.isFinite(data?.agentActions?.used) && Number.isFinite(data?.agentActions?.quota);
    if (!hasPlan || !hasMessages || !hasAgentActions) throw new Error('Billing response is incomplete');
    billingData = data;
  } catch (e) {
    console.error('Failed to fetch billing data', e);
    billingFailed = true;
  }

  const rawPlan = billingData?.plan;
  const usageDegraded = billingData?.usageDegraded === true;
  const planId = typeof rawPlan === 'string' ? rawPlan : rawPlan?.id || null;
  const planDetails = AVAILABLE_PLANS.find(p => p.id === planId) || null;
  const planName = typeof rawPlan === 'object' && rawPlan?.name
    ? rawPlan.name
    : planDetails?.name || (billingFailed ? 'Data belum tersedia' : 'Paket tidak dikenal');
  const messagesUsed = usageDegraded ? null : billingData?.messages?.used ?? billingData?.messages_used ?? null;
  const messageQuota = billingData?.messages?.quota ?? billingData?.message_quota ?? null;
  const messagePercentage = messagesUsed !== null && messageQuota !== null
    ? Math.min((messagesUsed / Math.max(messageQuota, 1)) * 100, 100)
    : null;

  const agentActionsUsed = usageDegraded ? null : billingData?.agentActions?.used ?? billingData?.agent_actions_used ?? null;
  const agentActionQuota = billingData?.agentActions?.quota ?? billingData?.agent_action_quota ?? null;
  const actionPercentage = agentActionsUsed !== null && agentActionQuota !== null
    ? Math.min((agentActionsUsed / Math.max(agentActionQuota, 1)) * 100, 100)
    : null;
  const subscriptionStatus = billingData?.subscription?.status ?? billingData?.subscription_status;
  const cancelAtPeriodEnd = billingData?.subscription?.cancel_at_period_end ?? billingData?.cancel_at_period_end;
  const currentPeriodEnd = billingData?.subscription?.current_period_end;
  const periodEndDate = currentPeriodEnd ? new Date(currentPeriodEnd) : null;
  const hasValidPeriodEnd = isValidDate(periodEndDate);
  const formattedPeriodEnd = hasValidPeriodEnd
    ? new Intl.DateTimeFormat('id-ID', {
        dateStyle: 'long',
        timeZone: 'Asia/Jakarta',
    }).format(periodEndDate)
    : null;
  const remainingDays = hasValidPeriodEnd ? getRemainingDays(periodEndDate) : null;
  const remainingDaysLabel = remainingDays === null
    ? null
    : remainingDays === 0
      ? 'Berakhir hari ini'
      : remainingDays > 0
        ? `${remainingDays} hari lagi`
        : `Berakhir ${Math.abs(remainingDays)} hari yang lalu`;
  
  const getColorClass = (percentage: number) => {
    if (percentage >= 95) return 'bg-red-500';
    if (percentage >= 80) return 'bg-orange-500';
    if (percentage >= 60) return 'bg-yellow-500';
    return 'bg-green-500';
  };
  
  return (
    <div className="mx-auto max-w-6xl space-y-8">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Billing & Langganan</h1>
        <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
          Kelola paket berlangganan dan pantau penggunaan kuota Anda.
        </p>
      </div>

      {billingFailed && (
        <Alert>
          <CircleAlert />
          <AlertTitle>Informasi paket belum dapat dimuat</AlertTitle>
          <AlertDescription>
            Paket, status langganan, dan penggunaan kuota tidak tersedia saat ini. Angka tidak ditampilkan sebagai nol.
          </AlertDescription>
          <LinkButton href="/dashboard/billing" variant="outline" size="sm">
            Coba muat ulang
          </LinkButton>
        </Alert>
      )}
      {!billingFailed && usageDegraded && (
        <Alert>
          <CircleAlert />
          <AlertTitle>Penggunaan kuota belum dapat diverifikasi</AlertTitle>
          <AlertDescription>
            Layanan pencatat penggunaan sedang terganggu. Nilai terakhir yang tersimpan bisa tertinggal, jadi angka dan persentase penggunaan disembunyikan sementara.
          </AlertDescription>
          <LinkButton href="/dashboard/billing" variant="outline" size="sm">
            Coba muat ulang
          </LinkButton>
        </Alert>
      )}

      {/* Current Plan Card */}
      <div className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900">
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Paket Saat Ini: {planName}</h2>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
              {formattedPeriodEnd ? (
                <>
                  Paket aktif sampai{' '}
                  <span className="font-semibold text-gray-900 dark:text-white">{formattedPeriodEnd}</span>
                  {remainingDaysLabel && (
                    <span className="ml-2 font-medium text-primary">{remainingDaysLabel}</span>
                  )}
                </>
              ) : billingFailed ? (
                'Tanggal akhir paket belum dapat diperiksa.'
              ) : planId === 'free' ? (
                'Paket gratis tidak memiliki tanggal kedaluwarsa.'
              ) : (
                'Tanggal akhir paket belum tersedia.'
              )}
            </p>
          </div>
          {subscriptionStatus && (
            <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ${
              subscriptionStatus === 'active' ? 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400' : 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400'
            }`}>
              {subscriptionStatus}
            </span>
          )}
        </div>
        
        {cancelAtPeriodEnd && (
          <div className="mt-4 rounded-md bg-yellow-50 p-4 dark:bg-yellow-900/30">
            <div className="flex">
              <div className="ml-3">
                <h3 className="text-sm font-medium text-yellow-800 dark:text-yellow-200">
                  Perhatian: Pembatalan Berlangganan
                </h3>
                <div className="mt-2 text-sm text-yellow-700 dark:text-yellow-300">
                  <p>
                    Paket langganan Anda akan berakhir{formattedPeriodEnd ? ` pada ${formattedPeriodEnd}` : ' pada akhir periode penagihan ini'} dan tidak akan diperpanjang secara otomatis.
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Usage Bars */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900">
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-sm font-medium text-gray-900 dark:text-white">Penggunaan Pesan</h3>
            <span className="text-sm text-gray-600 dark:text-gray-400">
              {messagesUsed !== null && messageQuota !== null && messagePercentage !== null
                ? `${messagesUsed} / ${messageQuota} (${Math.round(messagePercentage)}%)`
                : '—'}
            </span>
          </div>
          {messagePercentage !== null ? (
            <div className="w-full bg-gray-200 rounded-full h-2.5 dark:bg-gray-700">
              <div className={`h-2.5 rounded-full ${getColorClass(messagePercentage)}`} style={{ width: `${messagePercentage}%` }}></div>
            </div>
          ) : <p className="text-xs text-gray-500">Penggunaan belum tersedia.</p>}
          {messagePercentage !== null && messagePercentage >= 80 && (
             <p className="mt-2 text-xs text-orange-600 dark:text-orange-400">Kuota pesan hampir habis.</p>
          )}
        </div>
        
        <div className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900">
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-sm font-medium text-gray-900 dark:text-white">Tindakan Agen</h3>
            <span className="text-sm text-gray-600 dark:text-gray-400">
              {agentActionsUsed !== null && agentActionQuota !== null && actionPercentage !== null
                ? `${agentActionsUsed} / ${agentActionQuota} (${Math.round(actionPercentage)}%)`
                : '—'}
            </span>
          </div>
          {actionPercentage !== null ? (
            <div className="w-full bg-gray-200 rounded-full h-2.5 dark:bg-gray-700">
              <div className={`h-2.5 rounded-full ${getColorClass(actionPercentage)}`} style={{ width: `${actionPercentage}%` }}></div>
            </div>
          ) : <p className="text-xs text-gray-500">Penggunaan belum tersedia.</p>}
          {actionPercentage !== null && actionPercentage >= 80 && (
             <p className="mt-2 text-xs text-orange-600 dark:text-orange-400">Kuota tindakan agen hampir habis.</p>
          )}
        </div>
      </div>
      
      {/* Plan Comparison Grid */}
      <div className="pt-6">
        <h2 className="mb-6 text-xl font-bold text-gray-900 dark:text-white">Pilih Paket</h2>
        {billingFailed || !planId ? (
          <p className="text-sm text-gray-600 dark:text-gray-400">
            Pilihan paket belum dapat ditampilkan sampai informasi langganan berhasil dimuat.
          </p>
        ) : (
          <PlanActions currentPlan={planId} availablePlans={AVAILABLE_PLANS} />
        )}
      </div>
    </div>
  );
}
