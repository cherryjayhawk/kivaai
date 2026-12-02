import { organizationFetch } from '@/lib/organization-api';
import { createClient } from '@/lib/supabase/server';
import { notFound } from 'next/navigation';
import { OrderActions } from '@/components/dashboard/orders/order-actions';
import Link from 'next/link';
import { shipmentStatusLabel } from '@/lib/shipment-status';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';

const formatIDR = (amount: number) => {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    minimumFractionDigits: 0,
  }).format(amount);
};

export default async function OrderDetailPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const { id } = params;
  
  const supabase = await createClient();
  const { data: { session } } = await supabase.auth.getSession();

  let order = null;

  try {
    const res = await organizationFetch(`${API_URL}/v1/dashboard/orders/${id}`, {
      headers: { Authorization: `Bearer ${session?.access_token}` },
      cache: 'no-store',
    });
    
    if (res.ok) {
      const data = await res.json();
      order = data.order || data;
    } else if (res.status === 404) {
      notFound();
    }
  } catch (e) {
    console.error('[Dashboard] Fetch order failed:', e);
  }

  if (!order) {
    return (
      <div className="p-8 text-center text-gray-500">
        Gagal memuat pesanan.
      </div>
    );
  }

  const statusColors: Record<string, string> = {
    pending: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-500',
    paid: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-400',
    shipped: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/30 dark:text-indigo-500',
    delivered: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-500',
    cancelled: 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-500',
  };

  const statusLabels: Record<string, string> = {
    pending: 'Menunggu Pembayaran',
    paid: 'Sudah Dibayar',
    shipped: 'Dikirim',
    delivered: 'Selesai',
    cancelled: 'Dibatalkan',
  };

  const badgeColor = statusColors[order.status] || 'bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-300';
  const statusLabel = statusLabels[order.status] || order.status;
  const trackingUrl = typeof order.shipment?.tracking_url === 'string' && order.shipment.tracking_url.startsWith('https://')
    ? order.shipment.tracking_url
    : null;
  const buyer = order.contact || order.metadata?.contact;

  return (
    <div className="max-w-4xl">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <Link href="/dashboard/payments/orders" className="text-sm text-gray-500 hover:text-gray-900 dark:hover:text-white">
            &larr; Kembali ke Pesanan
          </Link>
          <h1 className="mt-2 text-2xl font-bold text-gray-900 dark:text-white">
            Detail Pesanan
          </h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">ID: {order.id}</p>
        </div>
        
        <OrderActions orderId={order.id} status={order.status} shipment={order.shipment} />
      </div>

      <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
        {/* Main Content */}
        <div className="md:col-span-2 space-y-6">
          {/* Order Info */}
          <div className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900">
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Informasi Pesanan</h2>
            <div className="mt-4 grid grid-cols-2 gap-4">
              <div>
                <p className="text-sm text-gray-500 dark:text-gray-400">Tanggal</p>
                <p className="font-medium text-gray-900 dark:text-white">
                  {new Date(order.created_at).toLocaleDateString('id-ID', { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                </p>
              </div>
              <div>
                <p className="text-sm text-gray-500 dark:text-gray-400">Status</p>
                <span className={`mt-1 inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${badgeColor}`}>
                  {statusLabel}
                </span>
              </div>
              <div>
                <p className="text-sm text-gray-500 dark:text-gray-400">Total Harga</p>
                <p className="font-medium text-gray-900 dark:text-white">{formatIDR(order.amount)}</p>
              </div>
              <div>
                <p className="text-sm text-gray-500 dark:text-gray-400">Metode Pembayaran</p>
                <p className="font-medium text-gray-900 dark:text-white uppercase">{order.payment_type || '-'}</p>
              </div>
            </div>
          </div>

          {/* Items Table */}
          <div className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900">
            <h2 className="mb-4 text-lg font-semibold text-gray-900 dark:text-white">Daftar Item</h2>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-800">
                <thead>
                  <tr>
                    <th className="py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">Produk</th>
                    <th className="py-3 text-center text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">Harga</th>
                    <th className="py-3 text-center text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">Qty</th>
                    <th className="py-3 text-right text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">Subtotal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200 dark:divide-gray-800">
                  {order.items_snapshot?.map((item: { name: string; price: number; quantity: number }, i: number) => (
                    <tr key={i}>
                      <td className="py-4 text-sm text-gray-900 dark:text-white font-medium">{item.name}</td>
                      <td className="py-4 text-sm text-gray-500 dark:text-gray-400 text-center">{formatIDR(item.price)}</td>
                      <td className="py-4 text-sm text-gray-500 dark:text-gray-400 text-center">{item.quantity}</td>
                      <td className="py-4 text-sm text-gray-900 dark:text-white text-right font-medium">{formatIDR(item.price * item.quantity)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={3} className="pt-4 text-right text-sm font-medium text-gray-500 dark:text-gray-400">Total</td>
                    <td className="pt-4 text-right text-base font-bold text-gray-900 dark:text-white">{formatIDR(order.amount)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </div>

        {/* Sidebar Content */}
        <div className="space-y-6">
          {/* Contact Info */}
          {order.contact_id || buyer ? (
            <div className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Informasi Pelanggan</h2>
              <div className="mt-4 space-y-3">
                {buyer?.name && (
                  <div>
                    <p className="text-xs text-gray-500 dark:text-gray-400">Nama</p>
                    <p className="text-sm font-medium text-gray-900 dark:text-white">{buyer.name}</p>
                  </div>
                )}
                {buyer?.phone && (
                  <div>
                    <p className="text-xs text-gray-500 dark:text-gray-400">No. WhatsApp</p>
                    <p className="text-sm font-medium text-gray-900 dark:text-white">{buyer.phone}</p>
                  </div>
                )}
                {buyer?.email && (
                  <div>
                    <p className="text-xs text-gray-500 dark:text-gray-400">Email</p>
                    <p className="text-sm font-medium text-gray-900 dark:text-white">{buyer.email}</p>
                  </div>
                )}
                {(!buyer?.name && !buyer?.phone && !buyer?.email) && (
                  <p className="text-sm text-gray-500">ID Kontak: {order.contact_id}</p>
                )}
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Informasi Pelanggan</h2>
              <p className="mt-2 text-sm text-gray-500">Tamu (Anonim)</p>
            </div>
          )}

          {/* Payment Details */}
          {order.payment_details && (
            <div className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Detail Pembayaran</h2>
              <div className="mt-4 space-y-3">
                {Object.entries(order.payment_details).map(([key, value]) => {
                  if (typeof value === 'object') return null;
                  return (
                    <div key={key}>
                      <p className="text-xs text-gray-500 dark:text-gray-400 capitalize">{key.replace(/_/g, ' ')}</p>
                      <p className="text-sm font-medium text-gray-900 dark:text-white truncate">
                        {String(value)}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          
          {/* Shipping Address */}
          {order.shipping_address && (
            <div className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Alamat Pengiriman</h2>
              <div className="mt-4 space-y-1">
                <p className="text-sm font-medium text-gray-900 dark:text-white">{order.shipping_address.name}</p>
                <p className="text-sm text-gray-600 dark:text-gray-400">{order.shipping_address.addressLine || order.shipping_address.street}</p>
                <p className="text-sm text-gray-600 dark:text-gray-400">{[order.shipping_address.subdistrict, order.shipping_address.district, order.shipping_address.city, order.shipping_address.province].filter(Boolean).join(', ')}</p>
                <p className="text-sm text-gray-600 dark:text-gray-400">{order.shipping_address.postalCode || order.shipping_address.postal_code}</p>
                {order.shipping_address.deliveryNote && <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">Catatan kurir: {order.shipping_address.deliveryNote}</p>}
              </div>
            </div>
          )}

          {order.shipping_snapshot && (
            <div className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Pengiriman</h2>
                {order.shipment?.status && <span className="rounded-full bg-gray-100 px-2.5 py-1 text-xs font-medium text-gray-700 dark:bg-gray-800 dark:text-gray-300">{order.shipment.statusLabel || shipmentStatusLabel(order.shipment.status, order.shipment.provider_status)}</span>}
              </div>
              <div className="mt-4 space-y-3 text-sm">
                <div><p className="text-xs text-gray-500 dark:text-gray-400">Kurir dan layanan</p><p className="font-medium text-gray-900 dark:text-white">{order.shipping_snapshot.courierName} · {order.shipping_snapshot.serviceName}</p></div>
                <div><p className="text-xs text-gray-500 dark:text-gray-400">Ongkir disetujui pembeli</p><p className="font-medium text-gray-900 dark:text-white">{formatIDR(order.shipping_snapshot.price || order.shipping_amount || 0)}</p></div>
                {order.shipment?.actual_amount != null && (
                  <div>
                    <p className="text-xs text-gray-500 dark:text-gray-400">Biaya aktual Biteship</p>
                    <p className="font-medium text-gray-900 dark:text-white">{formatIDR(Number(order.shipment.actual_amount))}</p>
                    {Number(order.shipment.actual_amount) !== Number(order.shipping_amount) && <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">Ada selisih biaya {formatIDR(Number(order.shipment.actual_amount) - Number(order.shipping_amount))}. Total pembeli tetap seperti yang sudah dibayar.</p>}
                  </div>
                )}
                {order.shipment?.waybill_id && <div><p className="text-xs text-gray-500 dark:text-gray-400">Nomor resi</p><p className="font-medium text-gray-900 dark:text-white">{order.shipment.waybill_id}</p></div>}
                {trackingUrl && <a className="inline-flex text-primary hover:underline" href={trackingUrl} target="_blank" rel="noreferrer">Lacak paket</a>}
                {order.shipment?.booking_error && <p className="text-sm text-red-600 dark:text-red-400">{order.shipment.booking_error}</p>}
                {!order.shipment && <p className="text-xs text-gray-500 dark:text-gray-400">Buat booking setelah pesanan selesai dipacking.</p>}
                {order.shipment && (
                  <div className="border-t border-gray-100 pt-4 dark:border-gray-800">
                    <h3 className="text-sm font-semibold text-gray-900 dark:text-white">Riwayat pengiriman</h3>
                    {order.shipment.events?.length ? (
                      <ol className="mt-4 space-y-4">
                        {order.shipment.events.map((event: { providerStatus: string; statusLabel: string; receivedAt: string }, index: number) => (
                          <li key={`${event.receivedAt}-${index}`} className="relative flex gap-3">
                            <span className="mt-1.5 size-2 shrink-0 rounded-full bg-primary" aria-hidden="true" />
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-gray-900 dark:text-white">{event.statusLabel || shipmentStatusLabel(undefined, event.providerStatus)}</p>
                              <time className="text-xs text-gray-500 dark:text-gray-400" dateTime={event.receivedAt}>
                                {new Date(event.receivedAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' })}
                              </time>
                            </div>
                          </li>
                        ))}
                      </ol>
                    ) : (
                      <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">Belum ada pembaruan status dari kurir.</p>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
