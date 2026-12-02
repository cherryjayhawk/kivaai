import { organizationFetch } from '@/lib/organization-api';
import { createClient } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';
import Link from 'next/link';
import { PhoneIcon } from 'lucide-react';

export default async function AbandonedCartsPage({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  const supabase = await createClient();
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) redirect('/login');
  const token = session.access_token;
  
  const search = await searchParams;
  const page = parseInt(search?.page as string || '1', 10);
  const limit = parseInt(search?.limit as string || '10', 10);
  
  const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';

  let carts = [];
  let total = 0;
  let failed = false;
  
  try {
    const res = await organizationFetch(`${apiUrl}/v1/dashboard/carts/abandoned?page=${page}&limit=${limit}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store'
    });
    
    if (!res.ok) throw new Error(`Abandoned carts API returned ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data?.carts) || !Number.isFinite(data?.pagination?.total)) {
      throw new Error('Abandoned carts response is incomplete');
    }
    carts = data.carts;
    total = data.pagination.total;
  } catch (err) {
    console.error('Failed to fetch abandoned carts', err);
    failed = true;
  }

  const formatIDR = (val: number) => new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', minimumFractionDigits: 0 }).format(val);
  const formatRelativeTime = (dateStr: string) => {
    const date = new Date(dateStr);
    const now = new Date();
    const diffInMs = now.getTime() - date.getTime();
    const diffInMins = Math.floor(diffInMs / 60000);
    const diffInHours = Math.floor(diffInMins / 60);
    const diffInDays = Math.floor(diffInHours / 24);
    
    if (diffInDays > 0) return `${diffInDays} hari yang lalu`;
    if (diffInHours > 0) return `${diffInHours} jam yang lalu`;
    if (diffInMins > 0) return `${diffInMins} menit yang lalu`;
    return 'Baru saja';
  };

  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-bold text-gray-900 dark:text-white">Keranjang Ditinggalkan</h1>
      
      <div className="rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 overflow-hidden">
        {failed && (
          <div role="alert" className="m-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
            <p className="font-semibold">Data keranjang belum dapat dimuat.</p>
            <p className="mt-1">Daftar kosong tidak berarti tidak ada keranjang. Periksa koneksi layanan lalu coba lagi.</p>
            <Link href="/dashboard/payments/abandoned" className="mt-2 inline-block font-medium underline underline-offset-4">Coba muat ulang</Link>
          </div>
        )}
        <table className="w-full text-left text-sm">
          <thead className="bg-gray-50 dark:bg-gray-800/50">
            <tr>
              <th className="px-4 py-3 font-medium text-gray-500 dark:text-gray-400">ID Sesi</th>
              <th className="px-4 py-3 font-medium text-gray-500 dark:text-gray-400">Kontak</th>
              <th className="px-4 py-3 font-medium text-gray-500 dark:text-gray-400 text-right">Jml Item</th>
              <th className="px-4 py-3 font-medium text-gray-500 dark:text-gray-400 text-right">Total</th>
              <th className="px-4 py-3 font-medium text-gray-500 dark:text-gray-400">Status</th>
              <th className="px-4 py-3 font-medium text-gray-500 dark:text-gray-400">Pembaruan Terakhir</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200 dark:divide-gray-800">
            {carts.length > 0 ? (
              carts.map((cart: any) => (
                <tr key={cart.id} className="hover:bg-gray-50 dark:hover:bg-gray-800/50">
                  <td className="px-4 py-3 font-mono text-xs text-gray-500">{cart.session_id?.substring(0, 8)}...</td>
                  <td className="px-4 py-3">
                    {cart.contact ? (
                      <div className="flex flex-col">
                        <span className="font-medium">{cart.contact.name || 'Tanpa Nama'}</span>
                        {cart.contact.phone && (
                          <span className="mt-1 inline-flex max-w-fit items-center rounded bg-accent px-1.5 py-0.5 text-xs text-accent-foreground">
                            <PhoneIcon className="w-3 h-3 mr-1" />
                            {cart.contact.phone}
                          </span>
                        )}
                      </div>
                    ) : (
                      <span className="text-gray-400 italic">Anonim</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">{cart.items?.length || 0}</td>
                  <td className="px-4 py-3 text-right font-medium">{formatIDR(cart.items?.reduce((acc: number, item: any) => acc + (item.price * item.quantity), 0) || 0)}</td>
                  <td className="px-4 py-3">
                    <span className={`inline-flex px-2 py-1 text-xs rounded-full ${
                      cart.status === 'active' ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' :
                      'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-400'
                    }`}>
                      {cart.status === 'active' ? 'Aktif' : 'Kedaluwarsa'}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-gray-500 text-xs">{formatRelativeTime(cart.updated_at)}</td>
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-gray-500">
                  {failed ? 'Data belum tersedia' : 'Tidak ada keranjang yang ditinggalkan'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
        
        {/* Pagination Controls */}
        <div className="p-4 border-t border-gray-200 dark:border-gray-800 flex justify-between items-center">
          <span className="text-sm text-gray-500">
            {failed ? 'Jumlah keranjang belum tersedia' : `Halaman ${page} (Menampilkan ${carts.length} dari ${total})`}
          </span>
          <div className="flex space-x-2">
            <Link 
              href={`/dashboard/payments/abandoned?page=${Math.max(1, page - 1)}&limit=${limit}`}
              aria-disabled={failed || page <= 1}
              className={`px-3 py-1.5 border border-gray-300 dark:border-gray-700 rounded-md text-sm ${failed || page <= 1 ? 'opacity-50 pointer-events-none' : 'hover:bg-gray-50 dark:hover:bg-gray-800'}`}
            >
              Sebelumnya
            </Link>
            <Link 
              href={`/dashboard/payments/abandoned?page=${page + 1}&limit=${limit}`}
              aria-disabled={failed || carts.length < limit}
              className={`px-3 py-1.5 border border-gray-300 dark:border-gray-700 rounded-md text-sm ${failed || carts.length < limit ? 'opacity-50 pointer-events-none' : 'hover:bg-gray-50 dark:hover:bg-gray-800'}`}
            >
              Berikutnya
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
