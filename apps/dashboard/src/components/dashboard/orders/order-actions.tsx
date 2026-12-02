'use client';

import { organizationFetch } from '@/lib/organization-api-client';
import { useOrganization, allowed } from '@/components/organizations/organization-context';
import { Button } from '@/components/ui/button';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { gooeyToast } from '@/components/ui/goey-toaster';

interface OrderActionsProps {
  orderId: string;
  status: string;
  shipment?: { status?: string; booking_error?: string } | null;
}

export function OrderActions({ orderId, status, shipment }: OrderActionsProps) {
  const router = useRouter();
  const org = useOrganization();
  const [isLoading, setIsLoading] = useState(false);

  const createShipment = async () => {
    setIsLoading(true);
    try {
      const { createClient } = await import('@/lib/supabase/client');
      const supabase = createClient();
      const { data: { session } } = await supabase.auth.getSession();
      const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';
      const response = await organizationFetch(`${API_URL}/v1/dashboard/orders/${orderId}/shipment`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${session?.access_token}` },
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'Kurir belum menerima pengiriman.');
      gooeyToast.success(result.shipment?.status === 'booking' ? 'Booking pengiriman sedang diproses.' : 'Pengiriman berhasil dibuat.');
      router.refresh();
    } catch (error) {
      gooeyToast.error(error instanceof Error ? error.message : 'Gagal membuat pengiriman.');
    } finally {
      setIsLoading(false);
    }
  };

  if (!allowed(org, 'orders.update') || status !== 'paid') return null;
  if (shipment && shipment.status !== 'failed') return null;

  return (
    <div className="flex gap-2">
      <Button onPress={() => void createShipment()} isDisabled={isLoading}>
        {isLoading ? 'Memproses…' : shipment?.status === 'failed' ? 'Coba Buat Pengiriman Lagi' : 'Buat Pengiriman'}
      </Button>
    </div>
  );
}
