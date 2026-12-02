import { organizationFetch } from '@/lib/organization-api';
import { createClient } from '@/lib/supabase/server';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import ContactEditor from './contact-editor';
import { ContactDataExportButton } from './contact-data-export-button';

export default async function ContactDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params;
  
  const supabase = await createClient();
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) redirect('/login');
  
  const token = session.access_token;
  const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';
  
  const res = await organizationFetch(`${apiUrl}/v1/dashboard/contacts/${id}`, {
    headers: {
      Authorization: `Bearer ${token}`
    }
  });
  
  if (!res.ok) {
    return <div className="p-6 text-red-500">Gagal memuat kontak.</div>;
  }
  
  const { contact, messages = [] } = await res.json();

  return (
    <div className="p-6">
      <div className="mb-6">
        <Link href="/dashboard/contacts" className="text-primary hover:underline">
          &larr; Kembali ke Daftar Kontak
        </Link>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {/* Info Kontak */}
        <div className="md:col-span-1">
          <div className="bg-white dark:bg-gray-800 rounded-lg shadow p-6">
            <h2 className="text-xl font-bold mb-4 text-gray-900 dark:text-white">Detail Kontak</h2>
            
            <div className="space-y-4">
              <div>
                <label className="text-sm text-gray-500 dark:text-gray-400">Nama</label>
                <p className="font-medium text-gray-900 dark:text-white">{contact.name || '-'}</p>
              </div>
              <div>
                <label className="text-sm text-gray-500 dark:text-gray-400">Email</label>
                <p className="font-medium text-gray-900 dark:text-white">{contact.email || '-'}</p>
              </div>
              <div>
                <label className="text-sm text-gray-500 dark:text-gray-400">Telepon</label>
                <p className="font-medium text-gray-900 dark:text-white">{contact.phone || '-'}</p>
              </div>
              <div>
                <label className="text-sm text-gray-500 dark:text-gray-400">Alamat pengiriman</label>
                {contact.address_line ? (
                  <p className="font-medium text-gray-900 dark:text-white">
                    {[
                      contact.address_line,
                      contact.subdistrict,
                      contact.district,
                      [contact.city, contact.province, contact.postal_code].filter(Boolean).join(', '),
                    ].filter(Boolean).join(', ')}
                  </p>
                ) : (
                  <p className="font-medium text-gray-900 dark:text-white">Belum diisi</p>
                )}
                {contact.delivery_note && (
                  <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">Catatan kurir: {contact.delivery_note}</p>
                )}
              </div>
              
              <div className="pt-4 border-t border-gray-200 dark:border-gray-700">
                <ContactEditor 
                  contactId={contact.id} 
                  initialStatus={contact.status} 
                  initialTags={contact.tags || []} 
                />
              </div>

              <div className="pt-4 border-t border-gray-200 dark:border-gray-700">
                <h3 className="mb-2 text-sm font-semibold text-gray-900 dark:text-white">Permintaan data pelanggan</h3>
                <ContactDataExportButton contactId={contact.id} accessToken={token} />
              </div>
              
              <div className="pt-4 border-t border-gray-200 dark:border-gray-700">
                <div>
                  <label className="text-sm text-gray-500 dark:text-gray-400">Pertama Dilihat</label>
                  <p className="font-medium text-gray-900 dark:text-white">
                    {contact.first_seen ? new Date(contact.first_seen).toLocaleString() : '-'}
                  </p>
                </div>
                <div className="mt-2">
                  <label className="text-sm text-gray-500 dark:text-gray-400">Terakhir Dilihat</label>
                  <p className="font-medium text-gray-900 dark:text-white">
                    {contact.last_seen ? new Date(contact.last_seen).toLocaleString() : '-'}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Timeline Percakapan */}
        <div className="md:col-span-2">
          <div className="bg-white dark:bg-gray-800 rounded-lg shadow p-6">
            <h2 className="text-xl font-bold mb-4 text-gray-900 dark:text-white">Linimasa Percakapan</h2>
            <div className="space-y-4">
              {messages.length === 0 ? (
                <p className="text-gray-500 dark:text-gray-400">Belum ada percakapan.</p>
              ) : (
                messages.map((msg: any) => (
                  <div key={msg.id} className={`rounded-lg p-3 ${msg.direction === 'inbound' ? 'mr-12 bg-secondary text-secondary-foreground' : 'ml-12 bg-accent text-accent-foreground'}`}>
                    <div className="flex justify-between items-start mb-1">
                      <span className="text-xs font-semibold text-gray-600 dark:text-gray-300">
                        {msg.direction === 'inbound' ? 'Pengguna' : 'Bot / Agen'}
                      </span>
                      <span className="text-xs text-gray-500 dark:text-gray-400">
                        {new Date(msg.created_at).toLocaleString()}
                      </span>
                    </div>
                    <p className="text-sm text-gray-800 dark:text-gray-200">{msg.content}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
