'use client'

import { organizationFetch } from '@/lib/organization-api-client';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { gooeyToast } from '@/components/ui/goey-toaster';
import { createClient } from '@/lib/supabase/client';

export function SecurityPanel({ initialData, webhookLogs, webhookLogsFailed = false }: { initialData: any, webhookLogs: any[], webhookLogsFailed?: boolean }) {
  const [apiKey, setApiKey] = useState(initialData?.api_key_public || '');
  const [isRotating, setIsRotating] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [showFullKey, setShowFullKey] = useState(false);

  const maskedKey = apiKey ? `${apiKey.slice(0, 10)}...${apiKey.slice(-4)}` : 'Data belum tersedia';

  const handleCopy = async () => {
    if (!apiKey) return;
    await navigator.clipboard.writeText(apiKey);
    gooeyToast.success('API key disalin ke clipboard!');
  };

  const handleRotate = async () => {
    setIsRotating(true);
    try {
      const supabase = createClient();
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;
      
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';

      const res = await organizationFetch(`${apiUrl}/v1/dashboard/settings/rotate-key`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });

      if (!res.ok) throw new Error('Gagal merotasi key');
      const data = await res.json();
      
      setApiKey(data.api_key_public);
      gooeyToast.warning('API key baru dibuat. Perbarui widget Anda.');
      setShowConfirm(false);
    } catch (err) {
      gooeyToast.error('Gagal merotasi key');
    } finally {
      setIsRotating(false);
    }
  };

  return (
    <div className="space-y-8">
      <div>
        <h2 className="text-lg font-medium mb-4">API Key</h2>
        <p className="text-sm text-muted-foreground mb-3">
          Gunakan key ini di widget embed snippet: <code className="text-xs bg-muted px-1 py-0.5 rounded">data-api-key</code>
        </p>
        <div className="flex items-center gap-4 bg-muted p-4 rounded-md">
          <code className="text-sm flex-1 select-all">{showFullKey ? apiKey : maskedKey}</code>
          <Button variant="outline" size="sm" onClick={() => setShowFullKey(v => !v)} isDisabled={!apiKey}>
            {showFullKey ? 'Sembunyikan' : 'Tampilkan'}
          </Button>
          <Button variant="outline" size="sm" onClick={handleCopy} isDisabled={!apiKey}>Salin</Button>
          {!apiKey ? null : !showConfirm ? (
            <Button variant="destructive" size="sm" onClick={() => setShowConfirm(true)}>Rotasi Key</Button>
          ) : (
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setShowConfirm(false)}>Batal</Button>
              <Button variant="destructive" size="sm" onClick={handleRotate} isDisabled={isRotating}>
                {isRotating ? 'Memproses...' : 'Ya, Rotasi'}
              </Button>
            </div>
          )}
        </div>
        <p className="text-sm text-muted-foreground mt-2">
          Merotasi API key akan membatalkan key sebelumnya. Pastikan untuk memperbarui widget Anda setelah merotasi.
        </p>
      </div>

      <div>
        <h2 className="text-lg font-medium mb-4">Log Webhook</h2>
        <div className="border rounded-md overflow-hidden">
          <table className="w-full text-sm text-left">
            <thead className="bg-muted text-muted-foreground">
              <tr>
                <th className="px-4 py-3 font-medium">Tipe</th>
                <th className="px-4 py-3 font-medium">Kuantitas</th>
                <th className="px-4 py-3 font-medium">Tanggal</th>
                <th className="px-4 py-3 font-medium">Detail</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {webhookLogsFailed ? (
                <tr>
                  <td colSpan={4} className="px-4 py-8 text-center text-amber-700 dark:text-amber-300">Log webhook belum dapat dimuat. Coba muat ulang halaman.</td>
                </tr>
              ) : webhookLogs?.length > 0 ? webhookLogs.map((log: any, i: number) => (
                <tr key={i} className="hover:bg-muted/50">
                  <td className="px-4 py-3">{log.resource_type || log.type}</td>
                  <td className="px-4 py-3">{log.quantity}</td>
                  <td className="px-4 py-3">{new Date(log.created_at).toLocaleDateString('id-ID')}</td>
                  <td className="px-4 py-3">
                    <pre className="text-xs">{JSON.stringify(log.metadata || log.details, null, 2)}</pre>
                  </td>
                </tr>
              )) : (
                <tr>
                  <td colSpan={4} className="px-4 py-8 text-center text-muted-foreground">Belum ada log webhook</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
