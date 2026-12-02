import { organizationFetch } from '@/lib/organization-api';
import { createClient } from '@/lib/supabase/server';
import { SecurityPanel } from '@/components/dashboard/settings/security-panel';
import { redirect } from 'next/navigation';
import Link from 'next/link';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { LinkButton } from '@/components/ui/button';
import { CircleAlert } from 'lucide-react';

export default async function SecuritySettingsPage() {
  const supabase = await createClient();
  const { data: { session } } = await supabase.auth.getSession();
  const token = session?.access_token;
  
  if (!token) redirect('/login');

  const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';
  let initialData = null;
  let webhookLogs = [];
  let settingsFailed = false;
  let webhookLogsFailed = false;
  
  try {
    const res = await organizationFetch(`${apiUrl}/v1/dashboard/settings`, {
      headers: {
        'Authorization': `Bearer ${token}`
      },
      cache: 'no-store'
    });
    if (!res.ok) throw new Error(`Settings API returned ${res.status}`);
    const data = await res.json();
    const tenant = data.tenant ?? data;
    if (!tenant || typeof tenant.api_key_public !== 'string' || !tenant.api_key_public) {
      throw new Error('Settings response is incomplete');
    }
    initialData = tenant;
  } catch (err) {
    console.error('Error fetching security settings:', err);
    settingsFailed = true;
  }

  try {
    const logsRes = await organizationFetch(`${apiUrl}/v1/dashboard/settings/webhook-logs`, {
      headers: {
        'Authorization': `Bearer ${token}`
      },
      cache: 'no-store'
    });
    if (!logsRes.ok) throw new Error(`Webhook logs API returned ${logsRes.status}`);
    const logsData = await logsRes.json();
    if (!Array.isArray(logsData?.logs)) throw new Error('Webhook logs response is incomplete');
    webhookLogs = logsData.logs;
  } catch (err) {
    console.error('Error fetching webhook logs:', err);
    webhookLogsFailed = true;
  }

  return (
    <div className="max-w-4xl">
      <h1 className="text-2xl font-bold mb-6">Pengaturan Keamanan</h1>
      <section className="mb-6 rounded-xl border border-border bg-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Kesiapan privasi pelanggan</h2>
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground">Pembeli perlu mengetahui siapa merchant yang menerima datanya dan bagaimana mengajukan permintaan privasi.</p>
          </div>
          <Link href="/dashboard/settings" className="text-sm font-medium text-primary underline underline-offset-4">Atur informasi merchant</Link>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <div className="rounded-lg border border-border p-3">
            <p className="text-sm font-medium">Kebijakan privasi</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {initialData?.privacy_policy_url ? <a href={initialData.privacy_policy_url} target="_blank" rel="noopener noreferrer" className="text-primary underline">Tautan merchant tersedia</a> : 'Belum diatur. Widget belum bisa menautkan kebijakan privasi merchant.'}
            </p>
          </div>
          <div className="rounded-lg border border-border p-3">
            <p className="text-sm font-medium">Kontak layanan pelanggan</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {[initialData?.customer_support_email, initialData?.customer_support_phone].filter(Boolean).join(' · ') || 'Belum diatur. Tambahkan kontak untuk koreksi atau permintaan penghapusan data.'}
            </p>
          </div>
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950/30">
            <p className="text-sm font-medium">Retensi dan penghapusan data</p>
            <p className="mt-1 text-sm text-muted-foreground">Belum otomatis. Tetapkan masa retensi dan prosedur penghapusan yang menjaga bukti transaksi sebelum produksi.</p>
          </div>
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950/30">
            <p className="text-sm font-medium">Ekspor atau koreksi data</p>
            <p className="mt-1 text-sm text-muted-foreground">Permintaan dicatat sebagai tiket privasi. Verifikasi identitas pembeli lewat kontak yang tercatat sebelum ekspor atau perubahan data.</p>
          </div>
        </div>
      </section>
      {settingsFailed || !initialData ? (
        <Alert>
          <CircleAlert />
          <AlertTitle>Pengaturan keamanan belum dapat dimuat</AlertTitle>
          <AlertDescription>
            API key dan kontrol keamanan disembunyikan sampai data berhasil diambil.
          </AlertDescription>
          <LinkButton href="/dashboard/settings/security" variant="outline" size="sm">
            Coba muat ulang
          </LinkButton>
        </Alert>
      ) : (
        <SecurityPanel initialData={initialData} webhookLogs={webhookLogs} webhookLogsFailed={webhookLogsFailed} />
      )}
    </div>
  );
}
