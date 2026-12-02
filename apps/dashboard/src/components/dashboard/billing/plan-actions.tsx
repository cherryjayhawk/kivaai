'use client';

import { useOrganization, allowed } from '@/components/organizations/organization-context';
import { organizationFetch } from '@/lib/organization-api-client';
import { useState } from 'react';
import { gooeyToast } from '@/components/ui/goey-toaster';
import { createClient } from '@/lib/supabase/client';

interface Plan {
  id: string;
  name: string;
  price: number;
  messages: number;
  agentActions: number;
  products: number;
  documents: number;
  features: string[];
}

interface PlanActionsProps {
  currentPlan: string;
  availablePlans: Plan[];
}

export function PlanActions({ currentPlan: rawPlan, availablePlans }: PlanActionsProps) {
  const organization=useOrganization();
  const currentPlan = typeof rawPlan === 'string' ? rawPlan : 'free';
  const [loadingPlan, setLoadingPlan] = useState<string | null>(null);
  const supabase = createClient();

  const formatIDR = (price: number) => {
    return new Intl.NumberFormat('id-ID', {
      style: 'currency',
      currency: 'IDR',
      minimumFractionDigits: 0,
    }).format(price);
  };

  const getHeaders = async () => {
    const { data: { session } } = await supabase.auth.getSession();
    return {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${session?.access_token || ''}`,
    };
  };

  const handleUpgrade = async (planId: string) => {
    setLoadingPlan(planId);
    try {
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';
      const headers = await getHeaders();
      const res = await organizationFetch(`${apiUrl}/v1/dashboard/billing/checkout`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ plan: planId }),
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.message || 'Gagal memulai proses pembayaran');
      }

      if (data.redirectUrl) {
        window.location.href = data.redirectUrl;
      } else if (data.snapToken) {
        gooeyToast.success('Token pembayaran Midtrans berhasil dibuat.');
      } else {
         gooeyToast.success('Berhasil mengubah paket.');
      }
    } catch (error: any) {
      gooeyToast.error(error.message || 'Terjadi kesalahan saat memproses permintaan.');
    } finally {
      setLoadingPlan(null);
    }
  };

  const handleCancel = async () => {
    if (!window.confirm('Apakah Anda yakin ingin membatalkan langganan ini?')) return;
    setLoadingPlan('cancel');
    try {
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';
      const headers = await getHeaders();
      const res = await organizationFetch(`${apiUrl}/v1/dashboard/billing/cancel`, {
        method: 'POST',
        headers,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || 'Gagal membatalkan paket');
      gooeyToast.success('Paket berhasil dibatalkan.');
      window.location.reload();
    } catch (error: any) {
      gooeyToast.error(error.message || 'Terjadi kesalahan.');
    } finally {
      setLoadingPlan(null);
    }
  };

  const handleReactivate = async () => {
    setLoadingPlan('reactivate');
    try {
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';
      const headers = await getHeaders();
      const res = await organizationFetch(`${apiUrl}/v1/dashboard/billing/reactivate`, {
        method: 'POST',
        headers,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || 'Gagal mengaktifkan kembali paket');
      gooeyToast.success('Paket berhasil diaktifkan kembali.');
      window.location.reload();
    } catch (error: any) {
      gooeyToast.error(error.message || 'Terjadi kesalahan.');
    } finally {
      setLoadingPlan(null);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
      {availablePlans.map((plan) => {
        const isCurrent = currentPlan.toLowerCase() === plan.id.toLowerCase();
        
        return (
          <div
            key={plan.id}
            className={`flex flex-col rounded-2xl border bg-card p-6 shadow-sm ${
              isCurrent ? 'border-primary ring-1 ring-primary' : 'border-border'
            }`}
          >
            <div className="mb-4">
              <h3 className="text-lg font-bold text-gray-900 dark:text-white">{plan.name}</h3>
              <div className="mt-2 text-2xl font-bold text-gray-900 dark:text-white">
                {formatIDR(plan.price)}
                <span className="text-sm font-normal text-gray-500">/bulan</span>
              </div>
            </div>

            <ul className="mb-6 flex-1 space-y-3 text-sm text-gray-600 dark:text-gray-400">
              <li className="flex items-center">
                <span className="mr-2">✓</span>
                {plan.messages} Pesan
              </li>
              <li className="flex items-center">
                <span className="mr-2">✓</span>
                {plan.agentActions} Tindakan Agen
              </li>
              <li className="flex items-center">
                <span className="mr-2">✓</span>
                {plan.products} Produk
              </li>
              <li className="flex items-center">
                <span className="mr-2">✓</span>
                {plan.documents} Dokumen
              </li>
              {plan.features.map((feature, idx) => (
                <li key={idx} className="flex items-center">
                  <span className="mr-2">✓</span>
                  {feature}
                </li>
              ))}
            </ul>

            <button
              onClick={() => handleUpgrade(plan.id)}
              disabled={isCurrent || loadingPlan !== null || !allowed(organization,'billing.manage')}
              className={`w-full rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
                isCurrent
                  ? 'bg-accent text-accent-foreground'
                  : 'bg-primary text-primary-foreground hover:bg-[#e00b41]'
              } disabled:opacity-50`}
            >
              {loadingPlan === plan.id ? 'Memproses...' : isCurrent ? 'Paket Saat Ini' : 'Pilih Paket'}
            </button>
          </div>
        );
      })}
    </div>
  );
}
